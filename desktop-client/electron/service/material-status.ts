import { productionRequest } from './production-cloud'

export interface MaterialStatus {
  state: string
  unit: string
  settled_amount?: number
  last_error?: string
  next_check_at?: string
  /** Last confirmed upstream status, absent while waiting for dispatch. */
  provider_state?: string
  /** A verified archive will be replayed without submitting to the provider. */
  cached_result?: boolean
}

interface PendingStatus {
  id: string
  resolve: (status: MaterialStatus) => void
  reject: (error: unknown) => void
}

interface StatusBatch {
  entries: PendingStatus[]
  running: boolean
  timer?: ReturnType<typeof setTimeout>
}

/** Each activated license gets one active status request and at most 50 IDs per batch. */
const batches = new Map<string, StatusBatch>()
const batchSize = 50

function schedule(license: string, batch: StatusBatch) {
  if (batch.running || batch.timer) return
  batch.timer = setTimeout(() => {
    batch.timer = undefined
    void flush(license, batch)
  }, 350)
}

async function flush(license: string, batch: StatusBatch) {
  batch.running = true
  const requests = batch.entries.splice(0, batchSize)
  try {
    const statuses = await productionRequest<(MaterialStatus & { job_id: string })[]>(license, 'ai-job-statuses',
      { job_ids: [...new Set(requests.map(({ id }) => id))] })
    const byId = new Map(statuses.map((item) => [item.job_id, item]))
    for (const { id, resolve, reject } of requests) {
      const status = byId.get(id)
      if (status) resolve(status)
      else reject(new Error('找不到当前账号的云端作业'))
    }
  } catch (error) {
    for (const { reject } of requests) reject(error)
  } finally {
    batch.running = false
    if (batch.entries.length) schedule(license, batch)
    else batches.delete(license)
  }
}

export function readBatchedMaterialStatus(license: string, id: string): Promise<MaterialStatus> {
  const batch = batches.get(license) ?? { entries: [], running: false }
  batches.set(license, batch)
  return new Promise((resolve, reject) => {
    batch.entries.push({ id, resolve, reject })
    schedule(license, batch)
  })
}
