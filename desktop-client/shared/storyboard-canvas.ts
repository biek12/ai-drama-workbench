export const canvasTemplates = {
  comeback: {
    glyph: '爽', label: '爽文逆袭', color: '#ef7566',
    description: '开场压低处境，用清晰反杀兑现情绪。',
    beats: [
      ['当众受挫', '用全景交代围观人群，再切主角受压的反应。'],
      ['底牌浮现', '用近景展示足以扭转局面的证据，暂留对手的反应。'],
      ['当场翻盘', '用正反打交代亮牌与反应，落在主角重新掌握主动。'],
    ],
  },
  dynasty: {
    glyph: '豪', label: '豪门权谋', color: '#d9aa60',
    description: '利益交锋、身份试探与谈判反转。',
    beats: [
      ['席间试探', '以座次和镜头高低交代权力关系，让表面的寒暄带出试探。'],
      ['私下交易', '在独处空间交换筹码，用手部和文件特写交代关键信息。'],
      ['筹码易手', '回到对峙现场，让率先开口的一方失去谈判主动。'],
    ],
  },
  period: {
    glyph: '古', label: '古风情感', color: '#7cc5ab',
    description: '以东方场景、信物和留白推进感情。',
    beats: [
      ['隔帘相逢', '用门框或薄帘分隔两人，在同一画面里建立距离。'],
      ['信物递出', '以手部近景承接迟疑，再交代信物唤起的记忆。'],
      ['欲言又止', '拉开镜头保留人物之间的空隙，让未说出的台词落在停顿里。'],
    ],
  },
  fantasy: {
    glyph: '玄', label: '玄幻史诗', color: '#8eaff8',
    description: '先确立世界规则，再用奇观推动冲突。',
    beats: [
      ['异象降临', '用远景交代世界尺度，引出一处违背常理的变化。'],
      ['规则显现', '从人物视角展示能力的触发条件及代价。'],
      ['破局一击', '用连贯运镜呈现反制，将视觉高潮落在人物选择上。'],
    ],
  },
  urban: {
    glyph: '都', label: '都市情感', color: '#82beca',
    description: '从日常处境切入，靠真实反应建立共鸣。',
    beats: [
      ['日常被打断', '以工作或生活细节开场，让一条消息打破惯常节奏。'],
      ['误会升级', '交替呈现两人的视角，让同一件事得出不同结论。'],
      ['关系换挡', '把镜头留给作出决定的人，用一个动作交代关系变化。'],
    ],
  },
  mystery: {
    glyph: '悬', label: '悬疑反转', color: '#ae98f1',
    description: '埋下可回看的线索，用信息差构成反转。',
    beats: [
      ['现场异常', '把真实线索放在可见的位置，同时让更醒目的异常吸引注意。'],
      ['解释出现', '用角色视点建立一个看似完整的解释，保留一处矛盾。'],
      ['证据反转', '复现开场的构图，把先前忽略的细节变为推翻解释的证据。'],
    ],
  },
  romance: {
    glyph: '甜', label: '甜宠轻喜', color: '#ed96b4',
    description: '用轻冲突和反应镜头表现默契。',
    beats: [
      ['意外同框', '用两人同时进入画面制造偶遇，引出轻微分歧。'],
      ['玩笑接招', '在对白之间留出反应镜头，用动作兑现笑点。'],
      ['悄悄靠近', '用关系距离的变化收尾，保留一个只有对方看见的小动作。'],
    ],
  },
} as const

export type CanvasTemplateId = keyof typeof canvasTemplates

export interface CanvasShot {
  id: string
  title: string
  description: string
  roles: string[]
  dialogue: string
  subtitle: string
  duration: number
}

interface CanvasFields {
  title: string
  shots: CanvasShot[]
}

export interface CanvasProject extends CanvasFields {
  id: string
  template: CanvasTemplateId | null
  archived: boolean
  revision: number
  updatedAt: string
}

export type CanvasSummary = Omit<CanvasProject, 'shots'> & { shotCount: number }
export type CanvasCreate = { title: string; template: CanvasTemplateId | null }
export type CanvasUpdate = Pick<CanvasProject, 'id' | 'revision'> & (CanvasFields | { archived: boolean })

export interface CanvasOperations {
  'controller/canvas/list': [undefined, CanvasSummary[]]
  'controller/canvas/read': [{ id: string }, CanvasProject | null]
  'controller/canvas/create': [CanvasCreate, CanvasProject]
  'controller/canvas/update': [CanvasUpdate, CanvasProject]
}

export const canvasMaxShots = 120

export function newCanvasShot(id: string, title = '', description = ''): CanvasShot {
  return { id, title, description, roles: [], dialogue: '', subtitle: '', duration: 5 }
}

function field(value: unknown, label: string, max: number, required = false): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new Error(`${label}需填写 ${required ? '1' : '0'} 至 ${max} 个字`)
  }
  return value.trim()
}

export function createCanvas(input: CanvasCreate, newId: () => string): CanvasProject {
  if (!input || (input.template !== null && !Object.hasOwn(canvasTemplates, input.template))) {
    throw new Error('请选择有效的内置模板')
  }
  const title = field(input.title, '项目名称', 80, true)
  const template = input.template
  const shots = template ? canvasTemplates[template].beats.map(([name, description]) => newCanvasShot(newId(), name, description)) : []
  return { id: newId(), title, template, shots, archived: false, revision: 0, updatedAt: new Date().toISOString() }
}

export function updateCanvas(current: CanvasProject | null, input: CanvasUpdate): CanvasProject {
  if (!current) throw new Error('画布项目不存在')
  if (input.revision !== current.revision) throw new Error('画布已更新，请重新打开后再保存')
  const next = { ...current, revision: current.revision + 1, updatedAt: new Date().toISOString() }
  if ('archived' in input) {
    if (typeof input.archived !== 'boolean') throw new Error('画布状态无效')
    return { ...next, archived: input.archived }
  }
  if (current.archived) throw new Error('请先恢复画布，再编辑镜头')
  if (!Array.isArray(input.shots) || input.shots.length > canvasMaxShots) throw new Error('镜头数量无效')
  const ids = new Set<string>()
  const shots = input.shots.map((shot): CanvasShot => {
    const id = field(shot?.id, '镜头编号', 80, true)
    if (ids.has(id)) throw new Error('画布中有重复的镜头编号')
    ids.add(id)
    if (!Number.isInteger(shot.duration) || shot.duration < 1 || shot.duration > 60) {
      throw new Error('镜头时长需为 1 至 60 秒的整数')
    }
    if (!Array.isArray(shot.roles) || shot.roles.length > 20) throw new Error('每个镜头最多关联 20 个角色')
    return {
      id,
      title: field(shot.title, '镜头名称', 80),
      description: field(shot.description, '画面描述', 4000),
      roles: [...new Set(shot.roles.map((role) => field(role, '角色名称', 80, true)))],
      dialogue: field(shot.dialogue, '台词', 4000),
      subtitle: field(shot.subtitle, '字幕', 4000),
      duration: shot.duration,
    }
  })
  return { ...next, title: field(input.title, '项目名称', 80, true), shots }
}

export function summarizeCanvas({ shots, ...project }: CanvasProject): CanvasSummary {
  return { ...project, shotCount: shots.length }
}
