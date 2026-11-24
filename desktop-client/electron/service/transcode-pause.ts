import type { TranscodePauseState } from '../../shared/production'

/** Suspend scheduling between work units so active cloud permits can settle. */
export class TranscodePause {
  private units = 0
  private gate?: Promise<void>
  private release?: () => void

  constructor(private readonly signal: AbortSignal, private readonly publish: (state?: TranscodePauseState) => void) {
    signal.addEventListener('abort', () => this.release?.(), { once: true })
  }

  pause(): void {
    if (this.gate) return
    this.signal.throwIfAborted()
    this.publish(this.units ? 'requested' : 'paused')
    this.gate = new Promise((resolve) => { this.release = resolve })
  }

  resume(): void {
    if (!this.gate) return
    this.publish()
    this.gate = undefined
    this.release?.()
    this.release = undefined
  }

  async checkpoint(): Promise<void> {
    while (this.gate) {
      this.signal.throwIfAborted()
      await this.gate
    }
    this.signal.throwIfAborted()
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    while (this.gate) await this.checkpoint()
    this.signal.throwIfAborted()
    this.units++
    try {
      return await work()
    } finally {
      this.units--
      if (this.gate && !this.units && !this.signal.aborted) this.publish('paused')
    }
  }
}
