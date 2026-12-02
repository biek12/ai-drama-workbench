import type { ReverseAssetReference, ReverseSceneCards, ReverseShotCard } from './storyboard-workflow'

export function reverseTimecode(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000)
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0')).join(':') + '.' + String(milliseconds % 1000).padStart(3, '0')
}

/** Mark known references in their sentence and keep the ID distinct from the display name. */
export function reverseMentionParts(text: string, references: ReverseAssetReference[]) {
  const names = new Map<string, ReverseAssetReference | null>()
  for (const asset of references) for (const name of [asset.name, asset.mention, ...(asset.aliases ?? [])]) {
    if (name.length < 2) continue
    const claimed = names.get(name)
    names.set(name, claimed === undefined || claimed?.id === asset.id ? asset : null)
  }
  const escaped = [...names.keys()].sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const parts: { text: string; asset?: ReverseAssetReference }[] = []
  if (!escaped.length) return [{ text }]
  const pattern = new RegExp('@\\{(' + escaped.join('|') + ')\\}|@?(' + escaped.join('|') + ')', 'gu')
  let end = 0
  for (const match of text.matchAll(pattern)) {
    const name = match[1] ?? match[2]!
    const asset = names.get(name)
    const index = match.index
    const next = index + match[0].length
    // A Latin or numeric name must not match inside another word.
    if (!asset || !/[\p{Script=Han}]/u.test(name) &&
      (/[\p{L}\p{N}_]/u.test(text[index - 1] ?? '') || /[\p{L}\p{N}_]/u.test(text[next] ?? ''))) continue
    if (index > end) parts.push({ text: text.slice(end, index) + (/\p{Script=Han}/u.test(text[index - 1] ?? '') ? ' ' : '') })
    parts.push({ text: '@' + asset.name, asset })
    if (/\p{Script=Han}/u.test(text[next] ?? '')) parts.push({ text: ' ' })
    end = next
  }
  if (end < text.length) parts.push({ text: text.slice(end) })
  return parts
}

export function reverseShotFields(scene: ReverseSceneCards, shot: ReverseShotCard, mention = (asset: ReverseAssetReference) => '@' + asset.name) {
  const atmosphere = [scene.asset && mention(scene.asset), scene.atmosphere].filter(Boolean).join(' · ')
  const action = reverseMentionParts(shot.action, [...shot.people, ...(scene.asset ? [scene.asset] : []), ...shot.props])
  return [
    ['出场人物', shot.people.map((person) => [mention(person), person.appearance].filter(Boolean).join(' · ')).join('\n')],
    ['场景氛围', atmosphere],
    ['动作', action.map(({ text, asset }) => asset ? mention(asset) : text).join('')],
    ['镜头语言', shot.camera.join(' · ')],
    ['视觉', shot.visual.join(' · ')],
    ['声音', shot.sound],
    ['道具', shot.props.map(mention).join('、')],
  ].flatMap(([label, text]) => text ? [`${label}：${text}`] : [])
}
