import type { DramaLibrary } from '../../../shared/production'

const examples = [
  { name: '重逢之后', count: 24, titles: ['在重逢那天', '来日重逢'] },
  { name: '长街灯火', count: 32, titles: ['长街有灯', '灯火归处'] },
  { name: '晴天来信', count: 18, titles: ['寄给晴天', '一封晴日信'] },
  { name: '渡口往事', count: 28, titles: ['渡口旧事', '过河之前'] },
  { name: '雾起时见你', count: 36, titles: ['雾中相见', '等雾散去'] },
  { name: '半日闲', count: 16, titles: ['半日光阴', '偷得半日闲'] },
]

export const exampleTitles = new Map(examples.map(({ name, titles }) => [name, titles]))

export const demoWorkDirectory = 'D:\\演示素材\\短剧库'

export function exampleDramaLibrary(directory = demoWorkDirectory): DramaLibrary {
  return {
    directory,
    dramas: examples.map(({ name, count }, dramaIndex) => ({
      id: 'demo-drama-' + (dramaIndex + 1),
      name,
      outputTitle: '',
      available: true,
      episodes: Array.from({ length: count }, (_, index) => ({
        name: `第${String(index + 1).padStart(2, '0')}集.mp4`,
        bytes: (6 + (index + dramaIndex * 3) % 10) * 1024 * 1024,
      })),
    })),
  }
}
