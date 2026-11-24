<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { licensingRequest } from '@/apis/modules/licensing'
import { display } from '@/views/operations/catalog'

const router = useRouter()
const route = useRoute()
const data = ref()
const error = ref('')
const loading = ref(false)
const definitions = {
    active_licenses: ['有效授权', '当前已激活且可用的卡密', 'license-cards', {state:'active'}],
    pending_unbind: ['待审解绑', '当前等待审核的设备解绑申请', 'license-unbinds', {state:'pending'}],
    active_tasks: ['进行中任务', '等待、运行及取消中的制作任务', 'production-tasks', {focus:'active'}],
    abnormal_tasks: ['异常任务', '失败、部分成功或有异常阶段的任务', 'production-tasks', {focus:'abnormal'}],
    pending_reconciliation: ['待对账', '尚待处置的额度差异', 'billing-reconciliation', {state:'pending'}],
    reserved_cny_micros: ['AI 余额预占', '尚未结算或释放的人民币金额', 'license-ledger', {unit:'cny_micros',pending_only:'true'}],
    waiting_support: ['待处理工单', '待受理和等待客服回复的工单', 'support-issues', {focus:'waiting'}],
}
const cards = computed(() => (data.value?.metrics || []).filter(item => definitions[item.key]).map(item => {
    const [title, description, name, query] = definitions[item.key]
    const value = item.state !== 'available' ? '未知' : item.key === 'reserved_cny_micros' ? (item.value / 1000000).toFixed(2) : item.value
    const suffix = item.state === 'available' && item.key === 'reserved_cny_micros' ? '元' : undefined
    return { ...item, title, description, value, suffix, target: router.hasRoute(name) ? { name, query:{...query,from:'/overview'} } : null }
}))
async function refresh() {
    loading.value = true
    error.value = ''
    try {
        data.value = await licensingRequest('/overview')
    } catch (failure) {
        error.value = failure.message
    } finally {
        loading.value = false
    }
}
onMounted(() => {
    if (!route.meta.legacyOverview) void refresh()
})
</script>

<template>
    <a-card v-if="route.meta.legacyOverview" title="AI 短剧管理平台">
        <a-alert type="info" show-icon message="经营总览将在管理服务升级后显示" />
    </a-card>
    <section v-else class="overview">
        <header>
            <div>
                <h1>经营总览</h1>
                <span v-if="data">统计快照 {{ display(data.checked_at,'checked_at') }}</span>
            </div>
            <a-button :loading="loading" @click="refresh">刷新数据</a-button>
        </header>
        <a-alert v-if="error" :message="error" type="error" show-icon />
        <a-spin v-else :spinning="loading">
            <div v-if="cards.length" class="metrics">
                <a-card v-for="card in cards" :key="card.key" size="small">
                    <a-statistic :title="card.title" :value="card.value" :suffix="card.suffix" />
                    <p>{{ card.description }}</p>
                    <RouterLink v-if="card.target" :to="card.target">查看明细</RouterLink>
                </a-card>
            </div>
            <a-empty v-else-if="!loading" description="当前角色没有可查看的经营指标" />
        </a-spin>
    </section>
</template>

<style scoped>
.overview {display:grid;gap:20px}
.overview header {display:flex;align-items:center;justify-content:space-between;gap:12px}
.overview h1 {margin:0 0 4px;font-size:24px}
.overview header span,.metrics p {color:var(--ant-color-text-secondary,#595959)}
.metrics {display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
.metrics p {margin:8px 0 12px}
</style>
