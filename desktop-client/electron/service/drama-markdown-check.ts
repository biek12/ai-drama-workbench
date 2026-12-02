import type { DramaAnalysis } from '../../shared/drama-analysis'

/** Markdown is supplementary. Its headings can corroborate names, but it supplies no cut points or asset IDs. */
export function checkDramaMarkdown(analysis: DramaAnalysis, markdown?: string): NonNullable<DramaAnalysis['markdownCheck']> {
  const scenes: string[] = [], people: string[] = []
  let section: 'people' | 'script' | undefined
  for (const line of markdown?.split(/\r?\n/) ?? []) {
    if (/^#{1,3}\s+.*(?:人设卡片|人物卡片|角色卡片)/u.test(line)) section = 'people'
    else if (/^#{1,3}\s+.*剧本正文/u.test(line)) section = 'script'
    if (section === 'people') {
      const person = /^\s*【([^】]+)】\s*$/u.exec(line)?.[1]?.trim()
      if (person) people.push(person)
    }
    if (section === 'script') {
      const scene = /^\s*(?:#{1,6}\s+|\*\*)?场景\s*\d+(?:\s*[-－]\s*\d+)?\s+[·：:]?\s*(.*?)\s*(?:\*\*)?\s*$/u.exec(line)?.[1]?.trim()
      if (scene) scenes.push(scene)
    }
  }
  const normalized = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '')
  const differences: NonNullable<DramaAnalysis['markdownCheck']>['differences'] = []
  const expected = analysis.scenes.map(({ title }) => title).filter((title): title is string => !!title)
  if (scenes.length && expected.length && (scenes.length !== expected.length || scenes.some((value, index) => normalized(value) !== normalized(expected[index] ?? '')))) {
    differences.push({ kind: 'scene', names: scenes.filter((value, index) => normalized(value) !== normalized(expected[index] ?? '')).slice(0, 20) })
  }
  if (people.length) {
    const names = new Set(analysis.people.flatMap(({ name, aliases }) => [name, ...(aliases ?? [])]).map(normalized))
    const unmatched = [...new Set(people.filter((name) => !names.has(normalized(name))))]
    if (unmatched.length) differences.push({ kind: 'person', names: unmatched.slice(0, 20) })
  }
  const status = markdown === undefined ? 'missing' : differences.length ? 'different' : scenes.length || people.length ? 'matched' : 'unrecognized'
  return { status, sceneCount: scenes.length, characterCount: people.length, differences }
}
