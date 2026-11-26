<script setup lang="ts">
import { Image as AImage, Popconfirm as APopconfirm } from 'ant-design-vue'
import { ref } from 'vue'

defineProps<{
  label: string
  hint: string
  source: string | null
  disabled: boolean
}>()

const emit = defineEmits<{
  select: [file: File]
  remove: []
}>()
const input = ref<HTMLInputElement>()

function selected(event: Event): void {
  const field = event.target as HTMLInputElement
  const file = field.files?.[0]
  field.value = ''
  if (file) emit('select', file)
}
</script>

<template>
  <section :aria-label="label" class="report-image">
    <div class="asset-preview">
      <a-image v-if="source" :src="source" :alt="label + '预览'" />
      <span v-else>尚未添加{{ label }}</span>
    </div>
    <div class="asset-details">
      <strong>{{ label }}</strong>
      <span>{{ hint }}</span>
      <a-space wrap>
        <slot />
        <input ref="input" hidden type="file" accept=".png,.jpg,.jpeg,.webp" @change="selected" />
        <a-button :disabled="disabled" @click="input?.click()">上传{{ label }}</a-button>
        <a-popconfirm
          v-if="source" :title="'移除已保存的' + label + '？'"
          ok-text="移除" cancel-text="取消" :disabled="disabled" @confirm="emit('remove')"
        >
          <a-button :disabled="disabled" danger>移除{{ label }}</a-button>
        </a-popconfirm>
      </a-space>
    </div>
  </section>
</template>

<style scoped lang="scss">
.report-image {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-5);
  padding-block: var(--sp-4);
  border-top: 1px solid var(--line);
}
.asset-preview {
  display: grid;
  width: 160px;
  height: 96px;
  place-items: center;
  background: var(--surface-alt);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  color: var(--ink-500);
  font-size: 13px;
}
.asset-preview :deep(.ant-image-img) {
  width: 156px;
  height: 92px;
  object-fit: contain;
}
.asset-details {
  display: grid;
  gap: var(--sp-2);
}
.asset-details > span {
  color: var(--ink-500);
  font-size: 13px;
}
</style>
