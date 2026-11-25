/** 保留真实切点；长镜头拆成可生成的片段，避免把整集强行分成两镜。 */
export function shotIntervals(duration: number, cuts: number[], maximum = 12): [number, number][] {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('视频时长无效')
  const edges = [0]
  for (const cut of [...cuts].sort((a, b) => a - b)) {
    if (Number.isFinite(cut) && cut - edges.at(-1)! >= 0.4 && duration - cut >= 0.4) edges.push(cut)
  }
  edges.push(duration)
  return edges.slice(1).flatMap((end, index) => {
    const begin = edges[index]!
    const count = Math.ceil((end - begin) / maximum)
    return Array.from({ length: count }, (_, part): [number, number] => [
      begin + (end - begin) * part / count, begin + (end - begin) * (part + 1) / count,
    ])
  })
}

const grams = (text: string) => {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return new Set(Array.from({ length: Math.max(0, normalized.length - 1) }, (_, i) => normalized.slice(i, i + 2)))
}
export function indexNovel(passages: { text: string; source: string }[]) {
  const index = new Map<string, number[]>()
  const sizes = passages.map(({ text }, position) => {
    const terms = grams(text)
    for (const term of terms) {
      const matches = index.get(term) ?? []
      matches.push(position)
      index.set(term, matches)
    }
    return terms.size
  })
  return (query: string) => {
    const terms = grams(query)
    if (terms.size < 4) return undefined
    const common = new Map<number, number>()
    for (const term of terms) {
      for (const position of index.get(term) ?? []) common.set(position, (common.get(position) ?? 0) + 1)
    }
    let best = { position: -1, similarity: 0 }
    for (const [position, count] of common) {
      const similarity = Math.round(200 * count / (terms.size + sizes[position]!))
      if (similarity > best.similarity) best = { position, similarity }
    }
    return best.similarity >= 20 ? { ...passages[best.position]!, similarity: best.similarity } : undefined
  }
}
