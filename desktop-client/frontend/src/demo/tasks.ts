export type TaskKind = 'transcode' | 'erase' | 'draft'

export interface DemoTask {
  id: string
  title: string
  kind: TaskKind
  status: '部分成功' | '待处理' | '已完成'
  progress: number
  summary: string
}

export const taskKindLabels: Record<TaskKind, string> = {
  transcode: '批量转码',
  erase: '独立去字幕',
  draft: '剪映草稿',
}

export const taskStatusColors: Record<DemoTask['status'], string> = {
  部分成功: 'warning',
  待处理: 'warning',
  已完成: 'success',
}

export const taskProgressColors: Record<DemoTask['status'], string> = {
  部分成功: 'var(--amber)',
  待处理: 'var(--amber)',
  已完成: 'var(--monitor)',
}

export const demoTasks: readonly DemoTask[] = [
  {
    id: 'DEMO-001',
    title: '重逢之后',
    kind: 'transcode',
    status: '部分成功',
    progress: 100,
    summary: '3 集成片已校验，第 02 集保留原字幕',
  },
  {
    id: 'DEMO-002',
    title: '远山来信',
    kind: 'erase',
    status: '待处理',
    progress: 50,
    summary: '1 / 2 集已校验，第 02 集擦除失败',
  },
  {
    id: 'DEMO-003',
    title: '归途',
    kind: 'draft',
    status: '已完成',
    progress: 100,
    summary: '2 集草稿已生成，待在剪映中打开检查',
  },
]

export function findDemoTask(id: unknown): DemoTask | undefined {
  return demoTasks.find((task) => task.id === id)
}
