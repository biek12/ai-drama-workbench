import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { DramaLibrary, DramaSource, LibraryDrama, ProductionRun, SelectedDrama } from '../../../shared/production'
import { mediaRequest } from '../api/media'
import { errorMessage } from '../api/settings'

export type ProductionAction = 'transcode' | 'erase' | 'draft'

export function canUseDrama(drama: DramaSource): boolean {
  return !drama.error && drama.episodes.length > 0 && drama.episodes.every((episode) => episode.bytes !== null)
}

export function formatMediaSize(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export const useProductionStore = defineStore('production', () => {
  const library = ref<DramaLibrary>()
  const checked = ref(new Set<string>())
  const outputTitles = ref(new Map<string, string>())
  const operation = ref<{ action: ProductionAction; dramas: SelectedDrama[] }>()
  const busy = ref(false)
  const error = ref('')
  const runs = ref<ProductionRun[]>([])
  const runsError = ref('')
  let readingRuns: Promise<void> | undefined
  let session = 0

  function readRuns(fresh = false): Promise<void> {
    if (readingRuns) return fresh ? readingRuns.then(() => readRuns()) : readingRuns
    const current = session
    readingRuns = (async () => {
      try {
        const next = await mediaRequest('controller/production/list')
        if (session !== current) return
        runs.value = next
        runsError.value = ''
      } catch (error) {
        if (session === current) runsError.value = errorMessage(error)
      } finally {
        readingRuns = undefined
      }
    })()
    return readingRuns
  }
  const titleWrites = new Map<string, Promise<boolean>>()
  let request = 0
  const selected = computed(() => library.value?.dramas.filter((drama) => checked.value.has(drama.name)) ?? [])

  async function readLibrary(pick = false): Promise<void> {
    if (busy.value) return
    const revision = ++request
    busy.value = true
    error.value = ''
    try {
      await Promise.all(titleWrites.values())
      const next = await mediaRequest(pick ? 'controller/media/pickWorkDirectory' : 'controller/media/readLibrary')
      if (revision !== request || !next) return
      if (library.value?.directory !== next.directory) {
        checked.value.clear()
        outputTitles.value.clear()
        operation.value = undefined
      } else {
        const available = new Set(next.dramas.filter(canUseDrama).map(({ name }) => name))
        checked.value = new Set([...checked.value].filter((name) => available.has(name)))
      }
      outputTitles.value = new Map(next.dramas.map(({ name, outputTitle }) => [name, outputTitle]))
      library.value = next
      error.value = next.scanError ?? ''
    } catch (cause) {
      if (revision === request) error.value = errorMessage(cause)
    } finally {
      if (revision === request) busy.value = false
    }
  }

  function setOutputTitle(drama: Pick<LibraryDrama, 'id' | 'name'>, outputTitle: string, remember = false): Promise<boolean> {
    outputTitles.value.set(drama.name, outputTitle)
    const revision = request
    const write = (titleWrites.get(drama.id) ?? Promise.resolve()).then(async () => {
      await mediaRequest('controller/media/saveDramaTitle', { id: drama.id, outputTitle, remember })
      return true
    }).catch((cause: unknown) => {
      if (revision === request) error.value = '新剧名保存失败：' + errorMessage(cause)
      return false
    }).finally(() => {
      if (titleWrites.get(drama.id) === write) titleWrites.delete(drama.id)
    })
    titleWrites.set(drama.id, write)
    return write
  }

  async function readDrama(id: string) {
    await titleWrites.get(id)
    return mediaRequest('controller/media/getDrama', { id })
  }

  function setChecked(dramas: DramaSource[], value: boolean): void {
    for (const drama of dramas.filter(canUseDrama)) {
      if (value) checked.value.add(drama.name)
      else checked.value.delete(drama.name)
    }
  }

  function begin(action: ProductionAction, dramas: LibraryDrama[]): boolean {
    const available = dramas.filter(canUseDrama)
    if (busy.value || library.value?.scanError || !available.length) return false
    operation.value = {
      action,
      dramas: available.map((drama) => ({ ...drama, outputTitle: (outputTitles.value.get(drama.name) ?? drama.outputTitle).trim() })),
    }
    return true
  }

  function reset(): void {
    request++
    session++
    library.value = undefined
    checked.value.clear()
    outputTitles.value.clear()
    operation.value = undefined
    busy.value = false
    error.value = ''
    runs.value = []
    runsError.value = ''
  }

  return { library, checked, outputTitles, operation, busy, error, selected, runs, runsError, readRuns,
    readLibrary, readDrama, setOutputTitle, setChecked, begin, reset }
})
