import { stagesThrough, type StoryboardWorkflow, type WorkflowStage } from '../../shared/storyboard-workflow'

/** 单个阶段可多次进入；适配器用已落盘的作业编号恢复外部任务。 */
export class StoryboardRunner<T extends StoryboardWorkflow> {
  private active = new Map<string, { value: T; promise: Promise<void> }>()
  constructor(private save: (value: T) => void, private execute: (stage: WorkflowStage, value: T, checkpoint: () => void) => Promise<string | void>) {}

  checkpoint(value: T) {
    value.revision++
    value.updatedAt = new Date().toISOString()
    this.save(value)
  }

  pause(value: T): T {
    const current = this.active.get(value.id)?.value ?? value
    if (current.state === 'running') current.state = 'pausing'
    if (!this.active.has(value.id) && current.state === 'pausing') current.state = 'paused'
    this.checkpoint(current)
    return current
  }

  start(value: T): T {
    const current = this.active.get(value.id)
    if (current) return current.value
    const stages = stagesThrough(value.through)
    const scoped = value.stages.filter(({ key }) => stages.includes(key))
    if (scoped.length === stages.length && scoped.every(({ state }) => state === 'done' || state === 'unavailable')) {
      value.state = value.through === 'script' ? 'paused' : scoped.some(({ state }) => state === 'unavailable') ? 'partial' : 'done'
      value.error = undefined
      this.checkpoint(value)
      return value
    }
    value.state = 'running'
    value.error = undefined
    this.checkpoint(value)
    // 先登记锁，再运行适配器，避免同一分集的并发 IPC 重复提交。
    const promise = Promise.resolve().then(() => this.run(value)).finally(() => this.active.delete(value.id))
    this.active.set(value.id, { value, promise })
    return value
  }

  current(id: string) { return this.active.get(id)?.value }
  async settled(id: string) { await this.active.get(id)?.promise }

  private async run(value: T) {
    const pausing = () => value.state === 'pausing'
    try {
      const stages = stagesThrough(value.through).map((key) => value.stages.find((stage) => stage.key === key)!)
      for (const stage of stages) {
        if (stage.state === 'done' || stage.state === 'unavailable') continue
        if (pausing()) break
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
      value.state = value.state === 'pausing' || value.through === 'script' ? 'paused' : stages.some(({ state }) => state === 'unavailable') ? 'partial' : 'done'
    } catch (cause) {
      const stage = value.stages.find(({ state }) => state === 'running')
      if (stage) stage.state = 'failed'
      value.state = 'failed'
      value.error = cause instanceof Error ? cause.message : '分镜处理失败'
      if (stage) stage.message = value.error
    } finally {
      this.checkpoint(value)
    }
  }
}
