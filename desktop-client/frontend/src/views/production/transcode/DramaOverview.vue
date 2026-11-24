<script setup lang="ts">
import { FileProtectOutlined, FileTextOutlined, PictureOutlined, FundOutlined } from '@ant-design/icons-vue'
import { computed } from 'vue'
import { materialLabels, type MaterialContext, type MaterialKind, type MaterialRun } from '../../../../../shared/materials'
import type { DramaDetail } from '../../../../../shared/production'

const props = defineProps<{ detail: DramaDetail; context?: MaterialContext; runs: MaterialRun[] }>()
const emit = defineEmits<{ generate: [kind: MaterialKind]; open: [id: string]; reveal: [name: string] }>()
const kinds = [
  { kind: 'synopsis', icon: FileTextOutlined },
  { kind: 'cost', icon: FundOutlined },
  { kind: 'poster', icon: PictureOutlined },
] as const
const materials = computed(() => kinds.map(({ kind, icon }) => {
  const records = props.runs.filter((run) => run.kind === kind)
  const result = records.find((run) => run.state === 'done' && run.files?.length)
  const status = records.find((run) => run.state === 'working') ? 'working' : result ? 'done'
    : kind === 'synopsis' && props.context?.synopsis ? 'source' : records[0]?.state
  return { kind, icon, result, status }
}))
const source = computed(() => props.detail.drama)
const readable = computed(() => source.value.available && !source.value.error
  ? source.value.episodes.filter(({ bytes }) => bytes !== null).length : 0)
const directory = computed(() => props.detail.directory.replace(/[\\/]$/, '') + (props.detail.directory.includes('\\') ? '\\' : '/') + source.value.name)
</script>

<template>
  <section class="overview" aria-label="剧目概况">
    <div class="overview-copy">
      <h2>剧目概况</h2>
      <dl>
        <div><dt>原剧名</dt><dd>{{ source.name }}</dd></div>
        <div><dt>新剧名</dt><dd>{{ source.outputTitle.trim() || '未填写' }}</dd></div>
        <div><dt>源素材</dt><dd>{{ source.available ? source.error || `${readable} / ${source.episodes.length} 集可读取` : '目录不可用' }}</dd></div>
        <div><dt>素材目录</dt><dd :title="directory">{{ directory }}</dd></div>
      </dl>
      <details v-if="context?.synopsis" class="synopsis">
        <summary>剧情简介 <span>{{ context.synopsis.source }}</span></summary>
        <p>{{ context.synopsis.text }}</p>
      </details>
    </div>
    <div class="overview-materials">
      <h2>制作材料</h2>
      <div class="material-grid">
        <article v-for="item in materials" :key="item.kind" class="material">
          <h3><component :is="item.icon" /> {{ item.kind === 'cost' ? '财务成本报表' : materialLabels[item.kind] }}</h3>
          <p v-if="item.status === 'working'">生成中</p>
          <p v-else-if="item.result" class="success">已生成 · {{ item.result.files?.filter((file) => file !== '材料来源.json').length }} 个文件</p>
          <p v-else>{{ item.status === 'source' ? '已有源简介' : item.status === 'failed' ? '上次生成失败' : '待生成' }}</p>
          <a-button v-if="item.result" type="link" size="small" @click="emit('open', item.result.id)">打开成果目录</a-button>
          <a-button v-else type="link" size="small" :disabled="item.status === 'working'" @click="emit('generate', item.kind)">
            {{ item.status === 'failed' ? '重新生成' : '生成' + materialLabels[item.kind] }}
          </a-button>
        </article>
        <article class="material">
          <h3><FileProtectOutlined /> 资质与授权</h3>
          <p v-if="context?.qualifications?.length" class="success">已发现 {{ context.qualifications.length }} 个文件</p>
          <p v-else>{{ context ? '可将资质文件放入素材目录' : '等待读取' }}</p>
          <a-button v-for="name in context?.qualifications" :key="name" type="link" size="small" :title="name"
            @click="emit('reveal', name)">{{ name }}</a-button>
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped>
.overview { display: grid; grid-template-columns: minmax(220px, .85fr) minmax(300px, 1.15fr); gap: var(--sp-6); padding: var(--sp-5); background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); }
h2 { margin: 0 0 var(--sp-3); color: var(--ink-900); font-size: 16px; }
dl { display: grid; gap: var(--sp-2); margin: 0; }
dl > div { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: var(--sp-2); }
dt, .synopsis span { color: var(--ink-500); }
dd { margin: 0; overflow-wrap: anywhere; }
.synopsis { margin-top: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--line); }
.synopsis summary { cursor: pointer; font-weight: 600; }
.synopsis span { font-size: 12px; font-weight: 400; }
.synopsis p { margin: var(--sp-2) 0 0; max-height: 200px; overflow: auto; white-space: pre-wrap; }
.material-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2); }
.material { min-width: 0; padding: var(--sp-2) var(--sp-3); background: var(--surface-alt); border: 1px solid var(--line); border-radius: var(--radius-md); }
.material h3 { margin: 0 0 var(--sp-1); font-size: 13px; font-weight: 650; }
.material h3 :deep(.anticon) { margin-right: var(--sp-1); }
.material p { margin: 0; font-size: 12px; color: var(--ink-500); }
.material .success { color: var(--monitor); }
.material .ant-btn { display: block; max-width: 100%; padding-inline: 0; overflow: hidden; font-size: 12px; text-overflow: ellipsis; }
@media (max-width: 780px) { .overview { grid-template-columns: 1fr; gap: var(--sp-4); } }
</style>
