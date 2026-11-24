<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { Modal, message } from 'ant-design-vue'
import { useRoute, useRouter } from 'vue-router'
import { licensingRequest } from '@/apis/modules/licensing'
import { useResponsive } from '@/hooks'
import LicenseEditor from './LicenseEditor.vue'
import RecordDetails from './RecordDetails.vue'
import { catalog, displayCell, labels, quantity, requestFilters, rowView, statusColors } from './catalog'

const route = useRoute()
const router = useRouter()
const { isPhone } = useResponsive()
const settings = computed(() => catalog[route.name])
const actions = computed(() => route.meta.actions || [])
const can = (action) => actions.value.includes(action) || actions.value.includes('*')
const form = reactive({})
const rows = ref([])
const total = ref(0)
const wallets = ref([])
const loading = ref(false)
const failure = ref('')
const walletError = ref('')
const detail = ref()
const detailError = ref('')
const detailLoading = ref(false)
const operation = ref()
const exporting = ref(false)
const routeRecordId = computed(() => route.params.recordId)
const recordId = computed(() => {
    const id = routeRecordId.value
    if (id === 'new' || (typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))) return id
})
const returnTarget = computed(() => {
    const from = route.query.from
    if (typeof from !== 'string' || !from.startsWith('/') || from.startsWith('//')) return
    const target = router.resolve(from)
    if (target.name !== route.name && target.name && router.hasRoute(target.name) && target.matched.some(item => item.meta.isMenu)) return target
})
const page = computed(() => Number(route.query.page) || 1)
const limit = computed(() => Number(route.query.limit) || 20)
const columns = computed(() => [...(settings.value?.columns || []), { key: 'detail', title: '操作', width: 78, fixed: 'right' }])
let loadingList = 0
let loadingDetail = 0

function location(id, query = route.query) {
    return { name: route.name, params: { recordId: id || '' }, query }
}

function replaceFilters() {
    const query = Object.fromEntries(settings.value.filters
        .map(({ key }) => [key, typeof form[key] === 'string' ? form[key].trim() : ''])
        .filter(([, value]) => value))
    void router.replace(location('', { ...query, limit: limit.value, from: route.query.from }))
}

function resetFilters() {
    for (const { key } of settings.value.filters) form[key] = undefined
    replaceFilters()
}

function changePage(pagination) {
    void router.replace(location('', { ...route.query, page: pagination.current, limit: pagination.pageSize }))
}

async function loadList() {
    const config = settings.value
    if (!config) return
    const current = ++loadingList
    loading.value = true
    failure.value = ''
    walletError.value = ''
    const search = requestFilters(config, route.query)
    const query = { ...search, page: page.value, limit: limit.value }
    async function loadWallets() {
        if (config.id !== 'entry_id' || !search.license_id) return
        try {
            const result = await licensingRequest('/billing/wallets', { query: { license_id: search.license_id } })
            if (loadingList === current) wallets.value = result
        } catch (error) {
            if (loadingList === current) walletError.value = error.message
        }
    }
    wallets.value = []
    void loadWallets()
    try {
        const result = await licensingRequest(config.endpoint, { query })
        if (loadingList !== current) return
        rows.value = result.items.map(rowView)
        total.value = result.total
    } catch (error) {
        if (loadingList === current) {
            rows.value = []
            total.value = 0
            failure.value = error.message
        }
    } finally {
        if (loadingList === current) loading.value = false
    }
}

async function loadDetail() {
    const current = ++loadingDetail
    const id = recordId.value
    detail.value = undefined
    detailError.value = ''
    detailLoading.value = false
    if (!settings.value || !id || id === 'new') return
    detailLoading.value = true
    try {
        const result = await licensingRequest(settings.value.endpoint + '/' + encodeURIComponent(id))
        if (loadingDetail === current) detail.value = result
    } catch (error) {
        if (loadingDetail === current) detailError.value = error.message
    } finally {
        if (loadingDetail === current) detailLoading.value = false
    }
}

watch([() => route.name, () => route.query], () => {
    if (!settings.value) return
    for (const key of Object.keys(form)) delete form[key]
    for (const { key } of settings.value.filters) form[key] = route.query[key]
    rows.value = []
    void loadList()
}, { immediate: true })
watch([() => route.name, routeRecordId], () => {
    operation.value = undefined
    if (settings.value && routeRecordId.value) {
        if (recordId.value === 'new' && settings.value.create && can('create')) {
            operation.value = { action: 'create', title: settings.value.create }
        } else if (!recordId.value || recordId.value === 'new') {
            void router.replace({ ...location(''), hash: route.hash })
        }
    }
    void loadDetail()
}, { immediate: true })

function openAction(action) {
    const suffixes = { 'request-unbind': '/unbind-requests', 'grant-balance': '/balance-grants' }
    const suffix = route.name === 'license-unbinds' ? '/review' : suffixes[action.action] || '/state'
    operation.value = { ...action, path: settings.value.endpoint + '/' + recordId.value + suffix }
}

function finish(result) {
    operation.value = undefined
    if (result.batch_grant_id) {
        message.success('发放已登记，已到账 ' + result.credited_count + ' 张，待激活 ' + result.pending_count + ' 张')
    } else {
        message.success('操作已完成')
    }
    if (recordId.value === 'new') {
        void router.replace(location(result[settings.value.id]))
    } else if (route.name === 'license-plans' && result.plan_version_id !== recordId.value) {
        void router.replace(location(result.plan_version_id))
    } else if (result.unbind_request_id && route.name === 'license-devices' && router.hasRoute('license-unbinds')) {
        void router.push({ name: 'license-unbinds', params: { recordId: result.unbind_request_id } })
    } else {
        void loadDetail()
    }
    void loadList()
}

function cancelEdit() {
    operation.value = undefined
    if (recordId.value === 'new') void router.replace(location(''))
}

function downloadCsv(filename, csv) {
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function exportBatch() {
    const id = recordId.value
    if (!id || exporting.value) return
    Modal.confirm({
        title: '导出该批次卡密',
        zIndex: 1200,
        content: '下载含完整卡密的 CSV。服务端仅提供一次下载，请妥善保存文件。',
        okText: '确认下载',
        cancelText: '取消',
        async onOk() {
            exporting.value = true
            try {
                const result = await licensingRequest('/licenses/batches/' + id + '/export', { input: {} })
                downloadCsv('activation-codes-' + id + '.csv', ['activation_code', ...result.codes].join('\r\n'))
                message.success('已生成卡密 CSV')
            } catch (error) {
                message.error(error.message)
            } finally {
                exporting.value = false
                if (recordId.value === id) void loadDetail()
            }
        },
    })
}

async function exportLedger() {
    exporting.value = true
    try {
        const query = requestFilters(settings.value, route.query)
        const result = await licensingRequest('/billing/ledger/export', { query, input: {} })
        downloadCsv('quota-ledger.csv', result.csv)
        message.success('已生成额度流水 CSV')
    } catch (error) {
        message.error(error.message)
    } finally {
        exporting.value = false
    }
}
</script>

<template>
    <div v-if="settings" class="licensing-workspace">
        <a-card :title="settings.title">
            <template #extra>
                <a-space>
                    <RouterLink v-if="returnTarget" :to="returnTarget.fullPath">返回来源</RouterLink>
                    <a-button v-if="route.name === 'license-ledger' && can('export')" :loading="exporting" @click="exportLedger">导出流水 CSV</a-button>
                    <a-button @click="loadList" :loading="loading">刷新</a-button>
                    <a-button v-if="settings.create && can('create')" type="primary" @click="router.push(location('new'))">{{ settings.create }}</a-button>
                </a-space>
            </template>
            <a-form :model="form" layout="vertical" class="licensing-filters" @finish="replaceFilters">
                <a-form-item v-for="filter in settings.filters" :key="filter.key" :label="filter.label">
                    <a-select v-if="filter.type === 'status'" v-model:value="form[filter.key]" allow-clear placeholder="全部"
                        :options="filter.options.map((value) => ({ value, label: labels[value] || value }))" />
                    <a-input v-else-if="filter.type === 'date' || filter.type === 'dateEnd'" v-model:value="form[filter.key]" type="date" />
                    <a-input v-else v-model:value="form[filter.key]" allow-clear :maxlength="120" />
                </a-form-item>
                <a-form-item class="filter-actions">
                    <a-space><a-button type="primary" html-type="submit">查询</a-button><a-button @click="resetFilters">重置</a-button></a-space>
                </a-form-item>
            </a-form>
            <a-alert v-if="failure" class="list-alert" type="error" show-icon :message="failure" />
            <a-alert v-if="walletError" class="list-alert" type="warning" show-icon :message="'暂时无法获取余额 · ' + walletError" />
            <div v-if="wallets.length" class="wallet-summary">
                <a-card v-for="wallet in wallets" :key="wallet.wallet_id" size="small" :title="labels[wallet.unit]">
                    <a-descriptions size="small" :column="1">
                        <a-descriptions-item label="可用">{{ quantity(wallet.available, wallet.unit) }}</a-descriptions-item>
                        <a-descriptions-item label="预占">{{ quantity(wallet.reserved, wallet.unit) }}</a-descriptions-item>
                        <a-descriptions-item label="净使用">{{ quantity(wallet.consumed_net, wallet.unit) }}</a-descriptions-item>
                    </a-descriptions>
                </a-card>
            </div>
            <a-table
                size="middle" :columns="columns" :data-source="rows" :row-key="settings.id" :loading="loading"
                :scroll="{ x: columns.reduce((sum, column) => sum + (Number(column.width) || 120), 0) }"
                :pagination="{ current: page, pageSize: limit, total, showSizeChanger: true, showTotal: (count) => '共 ' + count + ' 条' }"
                :locale="{ emptyText: failure ? '读取失败' : '暂无匹配记录' }" @change="changePage">
                <template #bodyCell="{ column, record }">
                    <RouterLink v-if="column.key === 'detail'" :to="location(record[settings.id])">详情</RouterLink>
                    <a-tag v-else-if="column.key === 'state'" :color="statusColors[record.state]">{{ displayCell(column.key, record) }}</a-tag>
                    <span v-else class="licensing-cell">{{ displayCell(column.key, record) }}</span>
                </template>
            </a-table>
        </a-card>
        <a-drawer :open="!!recordId && recordId !== 'new'" :title="settings.title + '详情'" :width="isPhone ? 'calc(100vw - 16px)' : 640" :destroy-on-close="true"
            @close="router.replace(location(''))">
            <a-spin :spinning="detailLoading">
                <RouterLink v-if="returnTarget" :to="returnTarget.fullPath">返回来源</RouterLink>
                <a-alert v-if="detailError" type="error" show-icon :message="detailError" />
                <RecordDetails v-if="detail" :type="route.name" :detail="detail" :actions="actions" @operate="openAction" @export="exportBatch" @refresh="loadDetail" />
            </a-spin>
        </a-drawer>
        <LicenseEditor
            :type="route.name" :endpoint="settings.endpoint" :record="detail"
            :operation="operation" @cancel="cancelEdit" @saved="finish" />
    </div>
</template>

<style scoped>
.licensing-workspace { min-width: 0; }
.licensing-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 0 16px; align-items: end; }
.licensing-filters :deep(.ant-form-item) { margin-bottom: 16px; }
.list-alert { margin-bottom: 16px; }
.licensing-cell { overflow-wrap: anywhere; }
.wallet-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; margin-bottom: 16px; }
@media (max-width: 576px) {
    .licensing-workspace :deep(.ant-card-head) { flex-direction: column; align-items: flex-start; gap: 8px; }
    .licensing-workspace :deep(.ant-card-extra) { width: 100%; padding: 0; }
    .licensing-filters { grid-template-columns: 1fr; }
    .wallet-summary { grid-template-columns: 1fr; }
}
</style>

