import { defaultPreferences, maxStoryboardConcurrency } from '../../shared/settings'
import { stagesThrough, type StoryboardWorkflow, type WorkflowStage } from '../../shared/storyboard-workflow'

/** 单个阶段可多次进入；适配器用已落盘的作业编号恢复外部任务。 */
export class StoryboardRunner<T extends StoryboardWorkflow & { queueOrder?: number }> {
  private active = new Map<string, T>()
  private waiting = new Map<string, T>()
  /** Remote waits keep their workflow ownership and pause signal but free a local processing slot. */
  private detached = new Map<string, AbortController>()
  private returning = new Map<string, () => void>()
  private concurrency = defaultPreferences.storyboardConcurrency
  private lastQueueOrder = 0

  constructor(
    private save: (value: T) => void,
    private execute: (stage: WorkflowStage, value: T, checkpoint: () => void) => Promise<string | void>,
    private canStart: (value: T) => boolean = () => true,
  ) {}

  checkpoint(value: T) {
    const previous = { revision: value.revision, updatedAt: value.updatedAt }
    value.revision++
    value.updatedAt = new Date().toISOString()
    try { this.save(value) }
    catch (error) {
      Object.assign(value, previous)
      throw error
    }
  }

  pause(value: T): T {
    const current = this.current(value.id) ?? value
    const active = this.active.has(value.id)
    const previous = { state: current.state, queueOrder: current.queueOrder }
    if (active && current.state === 'running') current.state = 'pausing'
    if (!active && ['queued', 'running', 'pausing'].includes(current.state)) {
      current.state = 'paused'
      current.queueOrder = undefined
    }
    try { this.checkpoint(current) }
    catch (error) {
      Object.assign(current, previous)
      throw error
    }
    if (!active) this.waiting.delete(value.id)
    this.detached.get(value.id)?.abort()
    this.returning.get(value.id)?.()
    return current
  }

  start(value: T): T {
    const current = this.current(value.id)
    if (current) return current
    const stages = stagesThrough(value.through, value.autoSourceAssets)
    const scoped = value.stages.filter(({ key }) => stages.includes(key))
    if (scoped.length === stages.length && scoped.every(({ state }) => state === 'done' || state === 'unavailable')) {
      value.state = value.through === 'script' && !value.autoSourceAssets ? 'paused' : scoped.some(({ state }) => state === 'unavailable') ? 'partial' : 'done'
      value.queueOrder = undefined
      value.error = undefined
      this.checkpoint(value)
      return value
    }
    value.state = 'queued'
    value.queueOrder ??= Math.max(Date.now(), this.lastQueueOrder + 1)
    this.lastQueueOrder = Math.max(this.lastQueueOrder, value.queueOrder)
    value.error = undefined
    this.checkpoint(value)
    this.waiting.set(value.id, value)
    this.drain()
    return value
  }

  current(id: string) { return this.active.get(id) ?? this.waiting.get(id) }

  position(id: string): number | undefined {
    if (!this.waiting.has(id)) return
    let position = 0
    for (const [key, value] of this.waiting) {
      if (!this.canStart(value)) continue
      position++
      if (key === id) return position
    }
  }

  setConcurrency(concurrency: number) {
    this.concurrency = Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= maxStoryboardConcurrency
      ? concurrency : defaultPreferences.storyboardConcurrency
    this.drain()
  }

  async waitForRemote<U>(value: T, work: (signal: AbortSignal) => Promise<U>): Promise<U> {
    const controller = new AbortController()
    this.detached.set(value.id, controller)
    this.drain()
    try {
      return await work(controller.signal)
    } finally {
      if (controller.signal.aborted || !this.canStart(value)) this.detached.delete(value.id)
      else {
        await new Promise<void>((resolve) => {
          this.returning.set(value.id, () => {
            this.returning.delete(value.id)
            this.detached.delete(value.id)
            resolve()
          })
          this.drain()
        })
      }
    }
  }

  drain() {
    for (const [id, resume] of this.returning) {
      if (this.active.size - this.detached.size >= this.concurrency) break
      const value = this.active.get(id)
      if (value && this.canStart(value)) resume()
    }
    for (const [id, value] of this.waiting) {
      if (this.active.size - this.detached.size >= this.concurrency) break
      if (!this.canStart(value)) continue
      value.state = 'running'
      try { this.checkpoint(value) }
      catch (error) {
        value.state = 'queued'
        throw error
      }
      this.waiting.delete(id)
      this.active.set(id, value)
      // 先占用位置，再启动处理，避免同一分集重复提交。
      void Promise.resolve().then(() => this.run(value)).finally(() => {
        this.active.delete(id)
        this.drain()
      }).catch((error: unknown) => {
        console.error('Failed to checkpoint storyboard workflow', id, error)
      })
    }
  }

  private async run(value: T) {
    const pausing = () => value.state === 'pausing'
    let activeStage: StoryboardWorkflow['stages'][number] | undefined
    try {
      const stages = stagesThrough(value.through, value.autoSourceAssets).map((key) => value.stages.find((stage) => stage.key === key)!)
      for (const stage of stages) {
        if (stage.state === 'done' || stage.state === 'unavailable') continue
        if (pausing()) break
        activeStage = stage
        stage.state = 'running'
        stage.message = undefined
        this.checkpoint(value)
        const unavailable = await this.execute(stage.key, value, () => this.checkpoint(value))
        // 适配器在轮询或镜头之间停下，当前阶段保留，可继续进入。
        if (pausing()) break
        stage.state = unavailable ? 'unavailable' : 'done'
        stage.message = unavailable || undefined
        this.checkpoint(value)
      }
      value.state = value.state === 'pausing' || value.through === 'script' && !value.autoSourceAssets ? 'paused' : stages.some(({ state }) => state === 'unavailable') ? 'partial' : 'done'
    } catch (cause) {
      if (activeStage) activeStage.state = 'failed'
      value.state = 'failed'
      value.error = cause instanceof Error ? cause.message : '分镜处理失败'
      if (activeStage) activeStage.message = value.error
    } finally {
      value.queueOrder = undefined
      this.checkpoint(value)
    }
  }
}
