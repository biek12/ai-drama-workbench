<script setup lang="ts" generic="T">
import { Pagination as APagination } from 'ant-design-vue'
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  items: T[]
  label: string
  unit: '部' | '集'
  pageSizes?: readonly number[]
}>()

const page = ref(1)
const pageSize = ref(props.pageSizes?.[0] ?? 8)
const scroll = ref<HTMLDivElement>()
const scrolled = ref(false)
const offset = computed(() => props.pageSizes ? (page.value - 1) * pageSize.value : 0)
const records = computed(() => props.pageSizes ? props.items.slice(offset.value, offset.value + pageSize.value) : props.items)
const options = computed(() => props.pageSizes?.map((value) => ({ value, label: `${value} ${props.unit}/页` })))

function syncScroll() {
  scrolled.value = (scroll.value?.scrollTop ?? 0) > 2
}

watch([() => props.items.length, pageSize], ([total, size]) => {
  page.value = Math.min(page.value, Math.max(1, Math.ceil(total / size)))
})
watch([page, pageSize], () => {
  if (scroll.value) scroll.value.scrollTop = 0
  scrolled.value = false
})
</script>

<template>
  <div class="paginated-table-region">
    <div
      ref="scroll"
      class="paginated-table-scroll"
      :class="{ 'is-scrolled': scrolled }"
      role="region"
      :aria-label="`${label}列表`"
      tabindex="0"
      @scroll.passive="syncScroll"
    >
      <slot :records="records" :offset="offset" />
    </div>
    <nav v-if="pageSizes && items.length" class="paginated-table-footer" :aria-label="`${label}分页`">
      <APagination
        v-model:current="page"
        :page-size="pageSize"
        :total="items.length"
        :show-total="(total) => `共 ${total} ${unit}`"
        :show-size-changer="false"
        show-less-items
        size="small"
      />
      <a-select v-model:value="pageSize" :aria-label="`${label}每页数量`" :options="options" size="small" />
    </nav>
  </div>
</template>

<style scoped lang="scss">
.paginated-table-region {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.paginated-table-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  scroll-padding-block-start: 40px;
  scrollbar-gutter: stable;
}

.paginated-table-footer {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-top: 1px solid var(--line);
}
</style>
