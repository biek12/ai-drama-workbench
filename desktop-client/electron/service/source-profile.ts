import { pipelineGenres, type PipelineGenre, type StoryboardWorkflow, type WorkflowSummary } from '../../shared/storyboard-workflow'

const genreEvidence: [PipelineGenre, RegExp[]][] = [
  ['悬疑', [/命案|失踪|凶案|连环杀人/u, /调查|线索|嫌疑人|真凶/u]],
  ['逆袭', [/逆袭|翻身|打脸|反击/u, /受辱|羞辱|欺辱|低谷|落魄|重生/u]],
  ['古装', [/宫廷|朝堂|皇宫|后宫|侯府|王府/u, /皇帝|皇后|将军|王爷|公主|圣旨/u]],
  ['武侠', [/江湖|武林|门派/u, /剑法|剑客|侠客|比武|武功/u]],
  ['奇幻', [/穿越|转世|修仙|法术|魔法/u, /异世界|妖怪|仙界|灵力|系统任务|穿越时空/u]],
  ['科幻', [/太空|星际|外星|仿生人/u, /飞船|量子|人工智能|实验室/u]],
  ['年代', [/[五六七八九]十年代|(?:19[5-9]|20[01])0年代|知青|下乡/u, /供销社|工分|厂区|改革开放|老厂房/u]],
  ['都市', [/写字楼|公司|商场|现代都市/u, /职场|主管|同事|客户|创办|收购/u]],
  ['甜宠', [/暗恋|闪婚|假结婚|契约婚姻/u, /表白|恋爱|求婚|婚礼/u]],
  ['家庭', [/婆媳|继子|继母|父女|母子|一家人/u, /抚养|离婚|赡养|家产|认亲|家庭矛盾/u]],
  ['喜剧', [/滑稽|啼笑皆非|乌龙/u, /闹剧|误会|喜剧/u]],
]

function genreFromStory(story: string) {
  const matches = genreEvidence.filter(([, patterns]) => patterns.every((pattern) => pattern.test(story)))
  return matches.length === 1 ? matches[0]?.[0] : undefined
}

const lookFields = ['style', 'color', 'lighting'] as const
const lookWords = {
  style: /(?:真人实拍|实景拍摄|手绘动画|二维动画|三维动画|黑白影像|纪录片风格|复古胶片)/gu,
  color: /(?:冷色调|暖色调|低饱和|高饱和|黄褐色调|蓝绿色调|灰蓝色调)/gu,
  lighting: /(?:柔和自然光|自然光|硬光|柔光|低调布光|高调布光|暖光|冷光)/gu,
}

export function episodeSourceProfile(value: StoryboardWorkflow): NonNullable<WorkflowSummary['sourceProfile']> {
  const shots = value.shots
  const analysis = value.dramaAnalysis
  const story = [analysis?.plot, ...(analysis?.scenes.flatMap(({ description, plot }) => [plot, description]) ?? []),
    ...shots.map(({ description }) => description), ...(value.reverseScript?.cues.map(({ text }) => text) ?? [])].filter(Boolean).join('\n')
  const hints = shots.flatMap(({ genreHint }) => genreHint ? [genreHint] : [])
  const genre = genreFromStory(story) ?? pipelineGenres.find((candidate) => {
    const votes = hints.filter((hint) => hint === candidate).length
    return votes >= Math.min(2, shots.length) && votes > hints.length / 2
  })
  const observations = [...(analysis?.scenes.flatMap(({ segments }) => segments.map(({ visual }) => visual)) ?? []),
    ...shots.map(({ sourceLook }) => sourceLook)]
  const descriptions = [...(analysis?.scenes.flatMap(({ segments }) => segments.map(({ description }) => description)) ?? []),
    ...shots.map(({ description }) => description)]
  const look = lookFields.flatMap((field) => {
    const counts = new Map<string, number>()
    for (const observation of observations) {
      const label = observation?.[field]?.trim().slice(0, 48)
      if (!label || /^(?:无|未知|未识别|不明确|其他|none|unknown|n\/a)[。.]?$/iu.test(label)) continue
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    if (!counts.size) {
      for (const description of descriptions) {
        for (const label of new Set(description?.match(lookWords[field]) ?? [])) counts.set(label, (counts.get(label) ?? 0) + 1)
      }
    }
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 1).map(([label]) => label)
  })
  return { genre, look: [...new Set(look)] }
}
