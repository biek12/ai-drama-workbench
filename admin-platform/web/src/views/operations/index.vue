<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { Modal, message } from 'ant-design-vue'
import { useRoute, useRouter } from 'vue-router'
import { licensingRequest } from '@/apis/modules/licensing'
import { useResponsive } from '@/hooks'
import Editor from '@/components/Editor/Editor.vue'
import { capabilities, catalog, display, effectiveState, names, options, standardMeterOptions, statusColors, statusKeys, terms } from './catalog'
import ProviderPresetField from './ProviderPresetField.vue'
import ProviderFinance from './ProviderFinance.vue'
import OperationSelect from './OperationSelect.vue'
import TaskConsole from './TaskConsole.vue'
import { azureResourcePlaceholder, findProviderPreset, isVolcProvider, providerCostModels } from './provider-presets'

const route = useRoute()
const router = useRouter()
const { isPhone } = useResponsive()
const wideDetailKeys = new Set(['description', 'body', 'release_notes'])
const settings = computed(() => catalog[route.name])
const filters = reactive({})
const result = ref({ items: [], total: 0 })
const record = ref()
const loading = ref(false)
const failed = ref('')
const operation = ref()
const fields = reactive({})
const pending = ref(false)
const actionError = ref('')
const downloadGrant = ref()
const activeStep = ref(0)
const discoveredModels = ref([])
const discoveryLoading = ref(false)
const discoveryError = ref('')
const discoverySummary = ref('')
const nativeModels = ref([])
const nativeModelsLoading = ref(false)
const nativeModelsError = ref('')
const wizardSteps = computed(() => operation.value?.steps)
const wizardStep = computed(() => wizardSteps.value?.[activeStep.value])
const hasNextStep = computed(() => wizardStep.value && activeStep.value < wizardSteps.value.length - 1)
const nativeProvider = computed(() => findProviderPreset(fields.adapter)?.native === true)
const nativeCapabilityOptions = computed(() => options([...new Set(nativeModels.value.map(model => model.capability))]))
const visibleFields = computed(() => (wizardStep.value?.fields ?? operation.value?.fields ?? []).filter(usesField))
const noticeEditing = computed(() => visibleFields.value.some(field => field.type === 'rich-text'))
const noticeEditorOptions = {
    menubar: false,
    height: 'clamp(340px, 55vh, 680px)',
    plugins: 'lists preview fullscreen',
    toolbar: 'undo redo | blocks | bold italic underline strikethrough | bullist numlist blockquote | removeformat preview fullscreen',
    block_formats: '正文=p;标题=h2;小标题=h3;次级标题=h4;代码块=pre',
    valid_elements: 'p,h2,h3,h4,strong/b,em/i,u,s/strike,ul,ol,li,blockquote,br,hr,code,pre',
    content_style: 'body { font: 16px/1.65 system-ui, sans-serif; margin: 20px 24px; overflow-wrap: anywhere } pre { white-space: pre-wrap }',
}
const nativeModelsAdapter = computed(() => nativeProvider.value && visibleFields.value.some(field => field.type === 'models') ? fields.adapter : undefined)
const officialPrices = computed(() => new Map((record.value?.official_model_prices ?? []).map(option => [modelKey(option), option])))
const selectedOfficialPrice = model => nativeModels.value.find(option => modelKey(option) === modelKey(model) && option.official_pricing)
const providerCostRows = computed(() => {
    const saved = new Map((record.value?.model_costs ?? []).map(cost => [modelKey(cost), cost]))
    return providerCostModels(record.value).map(model => {
        const key = modelKey(model)
        const official = officialPrices.value.get(key)
        const cost = saved.get(key)
        return {
            ...model, ...cost, official,
            cost_summary: official ? officialPriceText(official) : manualPriceText(cost),
            checked_at: official?.official_tariff?.checked_at,
        }
    })
})
const visibleSections = computed(() => (settings.value?.sections ?? []).map(section => {
    if (route.name !== 'ai-providers') return section
    if (section.key === 'models') return { ...section, rows: providerCostModels(record.value) }
    if (section.key === 'model_costs') return { ...section, rows: providerCostRows.value }
    return section
}))
const requiresReason = computed(() => operation.value && !['export', 'create', 'upload-file'].includes(operation.value.action) &&
    (operation.value.requireReason || settings.value?.requireReason !== false))
const retailCapability = computed(() => fields.capability ?? record.value?.capability)
const financeKeys = ['estimated_revenue_micros', 'estimated_cost_micros', 'usage_cost_micros', 'revenue_micros', 'cost_micros', 'margin_micros']
const showProviderFinance = computed(() => route.name === 'ai-providers' && record.value &&
    (isVolcProvider(record.value.adapter) || ['VOLC_ASR','VOLC_VISUAL'].includes(record.value.adapter)))
const rateKeys = ['rate_micros', 'output_rate_micros', 'maximum_cost_micros']
const discoveredOptions = computed(() => discoveredModels.value.map(item => ({
    value: item.id,
    label: item.name && item.name !== item.id ? item.name + ' · ' + item.id : item.id,
})))
const returnTarget = computed(() => {
    const from = route.query.from
    if (typeof from !== 'string' || !from.startsWith('/') || from.startsWith('//')) return
    const target = router.resolve(from)
    if (target.name !== route.name && target.name && router.hasRoute(target.name) && target.matched.some(item => item.meta.isMenu)) return target
})
const page = computed(() => Number(route.query.page) || 1)
const pageSize = computed(() => Number(route.query.limit) || 20)
const recordId = computed(() => route.params.recordId)
const isTaskDetail = computed(() => route.name === 'production-tasks' && Boolean(recordId.value))
const liveTask = computed(() => isTaskDetail.value && ['waiting', 'running', 'canceling', 'reconciling'].includes(record.value?.state))
const refreshingTask = ref(false)
const taskRefreshError = ref('')
const taskRefreshedAt = ref()
const titleFor = key => names[key] ?? (key === 'progress' ? '分集进度' : key)
const related = computed(() => record.value
    ? (settings.value?.related?.(record.value) ?? []).filter(([name]) => router.hasRoute(name))
    : [])
const actions = computed(() => record.value ? (settings.value?.actions?.(record.value) ?? []).filter(item => can(item.permission)) : [])
const columns = computed(() => [...(settings.value?.columns ?? []), 'open'].map(key => ({
    key, dataIndex: key, title: key === 'open' ? '操作' : titleFor(key), width: key === 'open' ? 74 : key.endsWith('_id') ? 205 : 125,
})))
const scrollX = computed(() => columns.value.reduce((sum, column) => sum + (Number(column.width) || 125), 0))
const release = computed(() => route.name === 'system-releases')
const modelOptions = options(capabilities)
let generation = 0
let requestSignature = ''
let requestKey
let uploadReceipt
let discoveryGeneration = 0
let nativeModelsGeneration = 0

function can(permission) {
    const allowed = route.meta.actions || []
    return allowed.includes('*') || allowed.includes(permission)
}

function link(id, query = route.query, name = route.name) {
    return { name, params: { recordId: id || '' }, query }
}

function crossLink(name, id, query) {
    return link(id, { ...query, from: returnTarget.value?.fullPath || route.fullPath }, name)
}

function normalizedDate(value) {
    const date = new Date(value)
    if (!Number.isFinite(date.getTime())) throw new Error('请输入有效日期和时间')
    return date.toISOString()
}

function applyFilters(reset) {
    const query = {}
    for (const { key } of settings.value.filters) {
        const value = reset ? undefined : filters[key]?.trim()
        if (value) query[key] = value
    }
    if (route.query.from) query.from = route.query.from
    void router.replace(link('', query))
}

function changePage(pagination) {
    void router.replace(link('', { ...route.query, page: pagination.current, limit: pagination.pageSize }))
}

async function load({ background = false } = {}) {
    const config = settings.value
    if (!config) return
    const current = ++generation
    if (background) {
        refreshingTask.value = true
        taskRefreshError.value = ''
    } else {
        failed.value = ''
        loading.value = true
    }
    try {
        if (recordId.value) {
            const data = await licensingRequest(config.endpoint + '/' + encodeURIComponent(recordId.value))
            if (generation === current) {
                record.value = data.manifest ? { ...data, ...data.manifest } : data
                if (isTaskDetail.value) taskRefreshedAt.value = new Date()
            }
        } else {
            const query = {
                page: page.value, limit: pageSize.value,
                ...(route.query.sort ? { sort: route.query.sort } : {}),
                ...(route.query.focus ? { focus: route.query.focus } : {}),
            }
            for (const item of config.filters) {
                const value = route.query[item.key]
                if (typeof value === 'string' && value) query[item.key] = item.type === 'date' ? normalizedDate(value) : value
            }
            const data = await licensingRequest(config.endpoint, { query })
            if (generation === current) result.value = data
        }
    } catch (error) {
        if (generation === current) {
            if (background) taskRefreshError.value = error.message
            else failed.value = error.message
        }
    } finally {
        if (generation === current) {
            loading.value = false
            refreshingTask.value = false
        }
    }
}

function refreshTaskConsole() {
    if (isTaskDetail.value && !loading.value && !pending.value && !refreshingTask.value) void load({ background: true })
}

watch(liveTask, (active, _, onCleanup) => {
    if (!active) return
    const timer = window.setInterval(() => {
        if (!document.hidden) refreshTaskConsole()
    }, 4000)
    onCleanup(() => window.clearInterval(timer))
})

watch(() => route.fullPath, () => {
    if (!settings.value) {
        generation++
        return
    }
    operation.value = undefined
    record.value = undefined
    refreshingTask.value = false
    taskRefreshError.value = ''
    taskRefreshedAt.value = undefined
    downloadGrant.value = undefined
    result.value = { items: [], total: 0 }
    for (const { key } of settings.value.filters) filters[key] = typeof route.query[key] === 'string' ? route.query[key] : undefined
    void load()
}, { immediate: true })

function valueFor(row, key) {
    if (key === 'cost_status' && route.name === 'ai-jobs' && row.estimated_cost_micros != null) {
        return row.cost_micros == null ? '待取得真实金额' : '已核实'
    }
    if (key === 'progress') return row.completed_count + ' / ' + row.episode_count
    if (route.name === 'ai-jobs' && row.unit === 'cny_micros' && ['amount', 'settled_amount'].includes(key))
        return display(row[key], 'price_micros')
    if (key === 'state') return effectiveState(row)
    if (key === 'preferred_speech' && !isVolcProvider(row.adapter)) return row.preferred_speech || row.preferred
    if (key === 'preferred' && route.name === 'ai-providers' && !isVolcProvider(row.adapter)) return undefined
    return row[key] ?? row.usage?.[key] ?? row.manifest?.[key]
}

const yuan = micros => micros == null ? undefined : micros / 1000000
const micros = amount => Math.round(amount * 1000000)

function costYuan(value) {
    return '¥' + yuan(value ?? 0).toLocaleString('zh-CN', { maximumFractionDigits: 6 })
}

function manualPriceText(cost) {
    if (!cost) return '待配置'
    if (cost.meter === 'receipt') return '回执上限 ' + costYuan(cost.maximum_cost_micros)
    return tariffText(cost)
}

function officialPriceText(option) {
    return option.official_tariff ? tariffText(option.official_tariff) : '官方费率暂未核实，暂停新任务'
}

function tariffText(cost) {
    if (cost.input_image_rate_micros) {
        return '参考图 ' + costYuan(cost.input_image_rate_micros) + ' / 张 · 输出 ' + costYuan(cost.rate_micros) + ' / 张'
    }
    if (cost.meter === 'tokens') {
        const cached = cost.cached_rate_micros ? ' · 缓存命中 ' + costYuan(cost.cached_rate_micros) : ''
        return '输入 ' + costYuan(cost.rate_micros) + ' · 输出 ' + costYuan(cost.output_rate_micros) + cached + ' / 千 Token'
    }
    const units = { minute: '分钟', hour: '小时' }
    const unit = cost.meter === 'duration' ? (units[cost.rate_unit] ?? '秒') : '次'
    return costYuan(cost.rate_micros) + ' / ' + unit
}
const modelKey = row => JSON.stringify([row.capability, row.model, row.version])
const costFields = meter => meter === 'receipt' ? ['maximum_cost_micros'] : meter === 'tokens' ? rateKeys.slice(0, 2) : ['rate_micros']

function modelCostOptions(capability) {
    if (['ARGOLINK', 'OPEN_DESIGN'].includes(record.value?.adapter)) return options(['duration'])
    const modes = new Set([...standardMeterOptions(capability).map(option => option.value), 'request'])
    if (!findProviderPreset(record.value?.adapter)?.native) modes.add('receipt')
    return options([...modes])
}

function changeRetailCapability(capability) {
    fields.meter = standardMeterOptions(capability)[0].value
}

async function open(item) {
    operation.value = item
    actionError.value = ''
    requestSignature = ''
    requestKey = undefined
    uploadReceipt = undefined
    activeStep.value = 0
    for (const key of Object.keys(fields)) delete fields[key]
    for (const field of item.fields) {
        const value = (item.action === 'edit' ? record.value?.[field.key] : undefined) ?? item.defaults?.[field.key]
        fields[field.key] = field.type === 'models' ? (value ?? []).map(model => ({ ...model })) : value
        if (field.type === 'rich-text') {
            const plain = record.value?.body || ''
            const escaped = plain.replace(/[&<>]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character])
            fields[field.key] = value ?? (plain ? '<p>' + escaped.replace(/\r\n?|\n/g, '<br>') + '</p>' : '')
        }
        if (field.type === 'money') fields[field.key] = yuan(value)
        if (field.type === 'retail-meter') fields.meter ||= standardMeterOptions(retailCapability.value)[0].value
        if (field.type === 'model-costs') {
            const existing = new Map((record.value?.model_costs ?? []).map(cost => [modelKey(cost), cost]))
            fields.model_costs = providerCostModels(record.value).map(model => {
                const cost = existing.get(modelKey(model))
                return { ...model, official: officialPrices.value.get(modelKey(model)), meter: cost?.meter, blocked_reason: cost?.blocked_reason,
                    ...Object.fromEntries(rateKeys.map(key => [key, yuan(cost?.[key])])) }
            })
        }
    }
    if (record.value && item.fields.some(field => field.type === 'models')) {
        fields.adapter = record.value.adapter
        fields.models = providerCostModels(record.value).map(model => ({ ...model }))
    }
}

function resetDiscovery() {
    discoveryGeneration++
    discoveredModels.value = []
    discoveryLoading.value = false
    discoveryError.value = ''
    discoverySummary.value = ''
}

watch(() => [fields.adapter, fields.endpoint, fields.token], resetDiscovery)

async function loadNativeModels() {
    const current = ++nativeModelsGeneration
    nativeModels.value = []
    nativeModelsLoading.value = false
    nativeModelsError.value = ''
    const adapter = nativeModelsAdapter.value
    if (!adapter) return
    nativeModelsLoading.value = true
    try {
        const data = await licensingRequest('/ai/providers/model-options', { query: { adapter } })
        if (current === nativeModelsGeneration) nativeModels.value = data.items
    } catch (error) {
        if (current === nativeModelsGeneration) {
            nativeModelsError.value = error.code === 'NOT_FOUND' ? '当前后台未提供模型目录，请确认后台与管理网页已同步更新。' : error.message
        }
    } finally {
        if (current === nativeModelsGeneration) nativeModelsLoading.value = false
    }
}

watch(nativeModelsAdapter, loadNativeModels)

function choicesFor(capability) {
    return nativeModels.value.filter(model => model.capability === capability)
        .map(model => ({ label: model.label + ' · ' + model.version, value: modelKey(model) }))
}

function pickNativeModel(index, key) {
    const match = nativeModels.value.find(model => modelKey(model) === key)
    if (!match) return
    const { capability, model, version, execution_adapter } = match
    fields.models[index] = { capability, model, version, execution_adapter }
}

function privateAdapter(model) {
    return model.execution_adapter ?? nativeModels.value.find(option => modelKey(option) === modelKey(model))?.execution_adapter
}

async function discoverModels() {
    const item = operation.value
    const current = ++discoveryGeneration
    discoveryLoading.value = true
    discoveryError.value = ''
    discoverySummary.value = ''
    try {
        const input = Object.fromEntries(['adapter', 'endpoint', 'token'].map(key => [key, fields[key]?.trim()]))
        const data = await licensingRequest('/ai/providers/model-discovery', { input })
        if (operation.value !== item || current !== discoveryGeneration) return
        discoveredModels.value = data.items
        discoverySummary.value = data.items.length
            ? (data.partial ? '已读取部分列表，共 ' : '已读取 ') + data.items.length + ' 个模型'
            : '服务商返回的模型列表为空，可手动填写模型标识。'
    } catch (error) {
        if (operation.value === item && current === discoveryGeneration) discoveryError.value = error.message
    } finally {
        if (current === discoveryGeneration) discoveryLoading.value = false
    }
}

function filterDiscoveredModel(input, option) {
    return option.label.toLowerCase().includes(input.toLowerCase())
}

function closeOperation() {
    if (pending.value) return
    operation.value = undefined
    for (const key of Object.keys(fields)) delete fields[key]
    resetDiscovery()
}

function previousStep() {
    activeStep.value--
    actionError.value = ''
}

function downloadCsv(name, csv) {
    const objectURL = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = objectURL
    anchor.download = name
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(objectURL), 1000)
}

function updateProviderEndpoint(endpoint) {
    if (endpoint !== fields.endpoint) {
        fields.endpoint = endpoint
        fields.token = undefined
    }
}

function usesField(field) {
    if (field.customConnection && nativeProvider.value) return false
    if (field.adapters && !field.adapters.includes(fields.adapter)) return false
    return !field.exceptAdapters?.includes(fields.adapter)
}

function operationLabel(field) {
    if (field.key === 'token' && nativeProvider.value) {
        if (fields.adapter === 'ARGOLINK') return 'ArgoLink API Key'
        if (fields.adapter === 'OPEN_DESIGN') return 'OpenDesign Go API Key'
        if (fields.adapter === 'ALIYUN_DRAMA') return 'ADB 多模创作 API Key'
        return isVolcProvider(fields.adapter) || fields.adapter === 'VOLC_ASR' ? '火山引擎统一 API Key Secret' : 'API Key Secret'
    }
    return field.label || titleFor(field.key)
}

function operationExtra(field) {
    if (field.key === 'token' && fields.adapter === 'ARGOLINK') {
        return '在 ArgoLink 控制台创建可调用 MAGI-2 的标准 API Key。'
    }
    if (field.key === 'token' && fields.adapter === 'OPEN_DESIGN') {
        return '填写已开通 MAGI-2 的 OpenDesign Go 工作区 API Key。支持 4 秒或 5 秒的 1080p 视频。'
    }
    if (field.key === 'token' && fields.adapter === 'VOLC_VISUAL') {
        return '填写火山引擎「访问控制 → API 访问密钥」中的 API Key Secret，须具备智能视觉（cv）权限。'
    }
    if (field.key === 'token' && isVolcProvider(fields.adapter)) {
        return '从火山引擎「访问控制 → API 访问密钥」获取。MediaKit、豆包语音、方舟和智能视觉共用此密钥，按所选模型授予对应权限。'
    }
    return field.extra
}

function changeProviderAdapter(value) {
    const wasNative = nativeProvider.value
    if (fields.adapter === value) return
    fields.adapter = value
    if (wasNative || nativeProvider.value) {
        fields.token = fields.app_key = fields.access_key = fields.secret_key = fields.region = undefined
        fields.models = [{}]
    }
    if (value === 'VOLC_VISUAL') {
        fields.concurrency = 1
        fields.timeout_seconds = 300
    } else if (nativeProvider.value && fields.timeout_seconds === 300) {
        if (['ARGOLINK', 'OPEN_DESIGN'].includes(value)) {
            fields.timeout_seconds = 1200
        } else {
            fields.timeout_seconds = isVolcProvider(value) ? 7200 : 10800
        }
    }
}

async function uploadFile(file) {
    const maxFileBytes = 2 * 1024 * 1024 * 1024
    if (!file || !file.size || file.size > maxFileBytes) throw new Error('请选择大于 0 字节且不超过 2 GiB 的文件')
    const { createSHA256 } = await import('hash-wasm')
    const digest = await createSHA256()
    const reader = file.stream().getReader()
    try {
        while (true) {
            const { value, done } = await reader.read()
            if (done) break
            digest.update(value)
        }
    } finally {
        reader.releaseLock()
    }
    const sha256 = digest.digest()
    const input = { name: file.name, size_bytes: file.size, sha256 }
    const signature = JSON.stringify(input)
    if (uploadReceipt?.signature !== signature) uploadReceipt = { signature, createKey: crypto.randomUUID(), completeKey: crypto.randomUUID() }
    const receipt = uploadReceipt
    receipt.file ??= await licensingRequest('/system/files', { input, key: receipt.createKey })
    const path = '/system/files/' + encodeURIComponent(receipt.file.asset_id)
    if (!receipt.transferred) {
        const grant = await licensingRequest(path + '/transfer-grants', { input: {} })
        const target = fileTransferURL(grant.url)
        if (grant.method !== 'PUT') throw new Error('上传授权无效')
        const headers = new Headers(Object.fromEntries(Object.entries(grant.headers ?? {})
            .filter(([key]) => !['content-length', 'host'].includes(key.toLowerCase()))
            .map(([key, values]) => [key, Array.isArray(values) ? values.join(', ') : values])))
        if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/octet-stream')
        const response = await fetch(target, { method: 'PUT', headers, body: file, credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal: AbortSignal.timeout(900000) })
        if (!response.ok) throw new Error('存储上传失败，请确认当前连接的写入权限和跨域配置')
        receipt.transferred = true
    }
    return licensingRequest(path + '/completion', { input: { sha256 }, key: receipt.completeKey })
}

function fileTransferURL(value) {
    const target = new URL(value)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
    const localTransfer = loopback && target.protocol === 'http:' && target.pathname === '/api/v1/file-transfer'
    if ((target.protocol !== 'https:' && !localTransfer) || target.username || target.password || target.hash) {
        throw new Error('服务端返回的文件传输地址无效')
    }
    return target
}

function readOperationFields(definitions) {
    const input = {}
    for (const field of definitions.filter(usesField)) {
        let value = fields[field.key]
        if (typeof value === 'string') value = value.trim()
        if ((value === undefined || value === '' || value === null) && !field.optional) throw new Error('请填写' + operationLabel(field))
        if (field.type === 'models') {
            if (!value.length || value.some(model => !model.capability || !model.model?.trim() || !model.version?.trim())) {
                throw new Error('请至少填写一项完整的能力、模型和版本')
            }
            value = value.map(model => ({ ...model, model: model.model.trim(), version: model.version.trim() }))
            if (new Set(value.map(modelKey)).size !== value.length) throw new Error('同一能力、模型与版本只能添加一次')
            if (nativeProvider.value && value.some(model => !nativeModels.value.some(option => modelKey(option) === modelKey(model)))) {
                throw new Error('请从模型目录中选择对应的能力与模型')
            }
        }
        if (field.type === 'date' && value) value = normalizedDate(value)
        if (field.type === 'money') value = micros(value)
        if (field.type === 'model-costs') {
            value = value.filter(model => model.meter && !model.official).map(({ capability, model, version, meter, ...rates }) => {
                const cost = { capability, model, version, meter }
                for (const key of costFields(meter)) {
                    if (rates[key] == null) throw new Error('请为 ' + model + ' 填写' + titleFor(key))
                    cost[key] = micros(rates[key])
                }
                return cost
            })
        }
        if (value !== undefined) input[field.key] = value
    }
    if (route.name === 'ai-providers' && input.endpoint?.includes(azureResourcePlaceholder)) {
        throw new Error('请将 HTTPS 节点中的 {resource} 替换为 Azure 资源名称')
    }
    return input
}

async function submit() {
    if (pending.value || !operation.value) return
    const item = operation.value
    const config = settings.value
    actionError.value = ''
    try {
        if (hasNextStep.value) {
            readOperationFields(visibleFields.value)
            activeStep.value++
            return
        }
        const input = { action: item.action }
        if (record.value) input.expected_revision = record.value.revision
        if (requiresReason.value) {
            input.reason = fields.reason?.trim()
            if (!input.reason) throw new Error('请填写操作原因')
        }
        if (item.action === 'upload-file') {
            pending.value = true
            const uploaded = await uploadFile(fields.file)
            if (operation.value !== item) return
            operation.value = undefined
            delete fields.file
            uploadReceipt = undefined
            message.success('文件已上传并通过校验')
            await router.replace(link(uploaded.asset_id))
            return
        }
        Object.assign(input, readOperationFields(item.fields))
        if (release.value && item.action === 'create') {
            let signed
            try {
                signed = JSON.parse(input.signed_manifest)
            } catch {
                throw new Error('请粘贴有效的签名清单 JSON')
            }
            if (!signed?.manifest?.version || typeof signed.signature !== 'string') throw new Error('签名清单需包含 manifest 和 signature')
            input.manifest = signed.manifest
            input.signature = signed.signature
            delete input.signed_manifest
        }
        const signature = JSON.stringify(input)
        if (signature !== requestSignature) {
            requestSignature = signature
            requestKey = crypto.randomUUID()
        }
        pending.value = true
        const path = config.endpoint + (recordId.value ? '/' + encodeURIComponent(recordId.value) : '') + item.suffix
        const response = await licensingRequest(path, { input, key: requestKey })
        if (operation.value !== item) return
        if (item.action === 'export') downloadCsv('redemption-' + recordId.value + '.csv', ['redemption_code', ...response.codes].join('\r\n'))
        if (item.action === 'download') {
            const target = fileTransferURL(response.url)
            downloadGrant.value = { ...response, url: target.href }
        }
        const id = response[config.id]
        operation.value = undefined
        for (const key of Object.keys(fields)) delete fields[key]
        resetDiscovery()
        requestSignature = ''
        const check = response.check_state ?? response.health
        if (item.action === 'test' && !['healthy', 'configured'].includes(check)) message.warning('检查未通过，请查看详情中的诊断')
        else message.success('操作已完成')
        if (item.action === 'create' && id) await router.replace(link(id))
        else await load()
    } catch (error) {
        if (operation.value === item) actionError.value = error.message
    } finally {
        pending.value = false
    }
}

function exportAudit() {
    Modal.confirm({
        title: '导出脱敏审计',
        content: '将按当前筛选导出最多 2000 条记录，并登记本次导出。',
        async onOk() {
            try {
                const query = {}
                for (const item of settings.value.filters) {
                    const value = route.query[item.key]
                    if (value) query[item.key] = item.type === 'date' ? normalizedDate(value) : value
                }
                const { csv } = await licensingRequest(settings.value.endpoint + '/export', { query, input: {} })
                downloadCsv('operation-audit.csv', csv)
                message.success('导出成功')
            } catch (error) {
                message.error(error.message)
            }
        },
    })
}
</script>

<template>
    <section v-if="settings" class="operation-view">
        <header class="page-heading">
            <div>
                <RouterLink v-if="recordId" :to="link('')">返回列表</RouterLink>
                <RouterLink v-if="returnTarget" class="source-link" :to="returnTarget.fullPath">返回来源</RouterLink>
                <h1>{{ route.meta.title }}{{ recordId ? '详情' : '' }}</h1>
            </div>
            <a-space wrap>
                <a-button @click="load">刷新</a-button>
                <a-button v-if="!recordId && settings.export && can('export')" @click="exportAudit">导出脱敏 CSV</a-button>
                <a-button v-if="!recordId && settings.create && can('create')" type="primary" @click="open(settings.create)">{{ settings.create.title }}</a-button>
            </a-space>
        </header>

        <a-alert v-if="failed" type="error" show-icon :message="failed" />

        <template v-if="!recordId">
            <a-card size="small">
                <a-form class="filters" layout="vertical" @finish="applyFilters(false)">
                    <a-form-item v-for="item in settings.filters" :key="item.key" :label="item.label || titleFor(item.key)">
                        <OperationSelect v-if="item.type === 'select'" v-model:value="filters[item.key]" allow-clear :options="item.options" />
                        <a-input v-else v-model:value="filters[item.key]" allow-clear :type="item.type === 'date' ? 'datetime-local' : 'text'" />
                    </a-form-item>
                    <a-form-item v-if="settings.filters.length" label="排序">
                        <OperationSelect :value="route.query.sort || 'latest'" :options="[{value:'latest',label:'最新创建'},{value:'oldest',label:'最早创建'}]"
                            @change="value => $router.replace(link('', {...route.query, page:undefined, sort:value}))" />
                    </a-form-item>
                    <a-space class="filter-actions">
                        <a-button html-type="submit" type="primary">查询</a-button>
                        <a-button @click="applyFilters(true)">重置</a-button>
                    </a-space>
                </a-form>
            </a-card>
            <a-alert v-if="route.query.focus && !failed" type="info" show-icon
                :message="({active:'进行中的任务',abnormal:'存在异常的任务',waiting:'待受理或待回复的工单'})[route.query.focus] || '经营总览筛选'" />
            <a-card v-if="result.finance && !failed" size="small" title="当前筛选的 AI 财务汇总">
                <a-space wrap size="large">
                    <a-statistic v-for="key in financeKeys" :key="key" :title="titleFor(key)"
                        :value="display(!result.finance.confirmed && ['cost_micros','margin_micros'].includes(key) ? undefined : result.finance[key],key)" />
                    <a-statistic title="实际成本待核实作业" :value="result.finance.pending" />
                </a-space>
            </a-card>
            <a-card v-if="!failed" size="small">
                <a-table :columns="columns" :data-source="result.items" :row-key="settings.id" :loading="loading"
                    :scroll="{ x: scrollX }"
                    :pagination="{current:page,pageSize,total:result.total,showSizeChanger:true,pageSizeOptions:['10','20','50','100']}"
                    @change="changePage">
                    <template #bodyCell="{ column, record: row }">
                        <RouterLink v-if="column.key === 'open'" :to="link(row[settings.id])">详情</RouterLink>
                        <a-tag v-else-if="statusKeys.has(column.key)" :color="statusColors[valueFor(row,column.key)]">
                            {{ display(valueFor(row,column.key),column.key) }}
                        </a-tag>
                        <span v-else class="table-value" :title="String(display(valueFor(row,column.key),column.key))">{{ display(valueFor(row,column.key),column.key) }}</span>
                    </template>
                    <template #emptyText>当前筛选没有记录</template>
                </a-table>
            </a-card>
        </template>

        <a-spin v-else :spinning="loading">
            <div v-if="record" class="detail-stack">
                <a-card size="small" title="概览">
                    <template #extra>
                        <a-space wrap>
                            <a-button v-for="item in actions" :key="item.action" :danger="item.danger" @click="open(item)">{{ item.title }}</a-button>
                        </a-space>
                    </template>
                    <a-descriptions bordered size="small" :column="{xs:1,sm:1,md:2,xl:3}">
                        <a-descriptions-item v-for="key in settings.details" :key="key" :label="titleFor(key)" :span="wideDetailKeys.has(key) && !isPhone ? 3 : 1">
                            <a-tag v-if="statusKeys.has(key)" :color="statusColors[valueFor(record,key)]">{{ display(valueFor(record,key),key) }}</a-tag>
                            <div v-else-if="route.name === 'system-notices' && key === 'body' && record.body_html" class="notice-content" v-html="record.body_html" />
                            <span v-else class="detail-value">{{ display(valueFor(record,key),key) }}</span>
                        </a-descriptions-item>
                    </a-descriptions>
                    <a-space v-if="related.length" wrap class="related">
                        <RouterLink v-for="[name,label,id,query] in related" :key="name+label" :to="crossLink(name,id,query)">{{ label }}</RouterLink>
                    </a-space>
                    <a-space v-if="downloadGrant" wrap class="related">
                        <a :href="downloadGrant.url" target="_blank" rel="noreferrer noopener">打开临时下载地址</a>
                        <span>有效至 {{ display(downloadGrant.expires_at,'expires_at') }}</span>
                    </a-space>
                </a-card>

                <TaskConsole v-if="isTaskDetail" :task="record" :live="liveTask" :refreshing="refreshingTask"
                    :updated-at="taskRefreshedAt" :error="taskRefreshError" @refresh="refreshTaskConsole" />
                <ProviderFinance v-if="showProviderFinance" :provider-id="record.provider_id" :revision="record.revision" />

                <a-card v-if="record.counts" size="small" title="兑换进度">
                    <a-space wrap size="large">
                        <a-statistic v-for="(count,key) in record.counts" :key="key" :title="terms[key]" :value="count" />
                    </a-space>
                </a-card>

                <a-card v-for="section in visibleSections" :key="section.key" size="small" :title="section.title">
                    <a-table :columns="section.columns.map(key => ({title:titleFor(key),key,dataIndex:key}))"
                        :data-source="section.rows || record[section.key] || []" :row-key="row => row.event_id || row.attempt_id || row.redemption_id || row.message_id || row.episode_id || modelKey(row)"
                        size="small" :scroll="{x:'max-content'}" :pagination="{pageSize:15,hideOnSinglePage:true}">
                        <template #bodyCell="{ column, record: row }">
                            <a-tag v-if="statusKeys.has(column.key)" :color="statusColors[row[column.key]]">{{ display(row[column.key],column.key) }}</a-tag>
                            <a v-else-if="column.key === 'cost_summary' && row.official?.official_tariff"
                                :href="row.official.official_tariff.source_url" target="_blank" rel="noopener noreferrer">{{ row.cost_summary }}</a>
                            <span v-else class="detail-value">{{ display(row[column.key],column.key) }}</span>
                        </template>
                        <template #emptyText>暂无记录</template>
                    </a-table>
                </a-card>
            </div>
        </a-spin>

        <a-modal :open="Boolean(operation)" :title="operation?.title" :width="noticeEditing ? 'min(1120px, calc(100vw - 24px))' : isPhone ? 'calc(100vw - 24px)' : 720"
            :style="noticeEditing ? { top: '3vh' } : undefined" :confirm-loading="pending" :closable="!pending"
            :mask-closable="false" :keyboard="!pending"
            :body-style="noticeEditing ? { maxHeight: '78vh', overflowY: 'auto' } : wizardSteps ? { maxHeight: '66vh', overflowY: 'auto' } : undefined"
            ok-text="确认提交" cancel-text="取消" @ok="submit" @cancel="closeOperation">
            <a-steps v-if="wizardSteps" class="wizard-steps" size="small" :current="activeStep"
                :items="wizardSteps.map(step => ({ title: step.title }))" />
            <a-alert v-if="operation?.note" class="dialog-alert" type="info" show-icon :message="operation.note" />
            <a-alert v-if="wizardStep?.note" class="dialog-alert" type="info" show-icon :message="wizardStep.note" />
            <a-alert v-if="actionError" class="dialog-alert" type="error" show-icon :message="actionError" />
            <a-alert v-if="fields.adapter === 'VOLC_VISUAL' && visibleFields.some(field => field.key === 'concurrency')"
                class="dialog-alert" type="info" show-icon
                message="通用 3.0 文生图、SeedEdit 3.0 图生图和图像特效。免费试用并发为 1。" />
            <a-form layout="vertical" :disabled="pending" :class="{ 'routing-fields': wizardStep?.title === '能力与模型', 'notice-fields': noticeEditing }">
                <a-form-item v-for="item in visibleFields" :key="item.key" :label="operationLabel(item)" :required="!item.optional"
                    :class="{ 'full-width': item.type === 'models' || item.type === 'rich-text', 'notice-summary': noticeEditing && item.key === 'summary' }"
                    :extra="operationExtra(item)">
                    <ProviderPresetField v-if="item.type === 'provider-preset'" :adapter="fields.adapter" v-model:name="fields.name"
                        :endpoint="fields.endpoint" @update:adapter="changeProviderAdapter" @update:endpoint="updateProviderEndpoint" />
                    <a-input-number v-else-if="item.type === 'number'" v-model:value="fields[item.key]" :min="item.min" :precision="0" />
                    <a-input-number v-else-if="item.type === 'money'" v-model:value="fields[item.key]" :min="item.min ?? 0" :max="item.max" :precision="item.precision ?? 6" prefix="¥" />
                    <OperationSelect v-else-if="item.type === 'retail-meter'" v-model:value="fields.meter" :options="standardMeterOptions(retailCapability)" />
                    <OperationSelect v-else-if="item.type === 'select'" v-model:value="fields[item.key]"
                        :options="item.options"
                        @change="value => route.name === 'billing-prices' && item.key === 'capability' && changeRetailCapability(value)" />
                    <Editor v-else-if="item.type === 'rich-text'" v-model="fields[item.key]"
                        :options="noticeEditorOptions" :disabled="pending" />
                    <a-textarea v-else-if="item.type === 'area'" v-model:value="fields[item.key]" :rows="4" />
                    <div v-else-if="item.type === 'model-costs'" class="model-costs">
                        <div v-for="model in fields.model_costs" :key="modelKey(model)" class="model-cost">
                            <div><strong>{{ display(model.capability,'capability') }}</strong> · {{ model.model }} / {{ model.version }}</div>
                            <a-tag v-if="model.blocked_reason" color="orange">{{ display(model.blocked_reason,'blocked_reason') }}</a-tag>
                            <div v-if="model.official" class="official-tariff">
                                <span>{{ officialPriceText(model.official) }}</span>
                                <a v-if="model.official.official_tariff" :href="model.official.official_tariff.source_url" target="_blank" rel="noopener noreferrer">官方价目</a>
                            </div>
                            <div v-else class="cost-inputs">
                                <OperationSelect v-model:value="model.meter" allow-clear aria-label="成本计量方式"
                                    placeholder="未配置成本" :options="modelCostOptions(model.capability)" />
                                <a-input-number v-for="key in model.meter ? costFields(model.meter) : []" :key="key"
                                    v-model:value="model[key]" :min="0" :precision="6" prefix="¥"
                                    :aria-label="titleFor(key)" :placeholder="model.meter === 'tokens' && key === 'rate_micros' ? '输入成本单价' : titleFor(key)" />
                            </div>
                        </div>
                    </div>
                    <template v-else-if="item.type === 'models'">
                        <a-alert v-if="nativeModelsError" class="dialog-alert" type="error" show-icon :message="nativeModelsError">
                            <template #action><a-button size="small" @click="loadNativeModels">重试</a-button></template>
                        </a-alert>
                        <div v-for="(model,index) in fields.models" :key="index" class="model-row">
                            <OperationSelect :value="model.capability" :options="nativeProvider ? nativeCapabilityOptions : modelOptions"
                                :loading="nativeModelsLoading" aria-label="标准能力" placeholder="标准能力"
                                @change="capability => fields.models[index] = { capability }" />
                            <template v-if="nativeProvider">
                                <OperationSelect :value="model.model ? modelKey(model) : undefined" :options="choicesFor(model.capability)"
                                    :loading="nativeModelsLoading" :disabled="!model.capability" aria-label="模型与版本" placeholder="选择模型与版本"
                                    @change="key => pickNativeModel(index, key)" />
                                <div v-if="privateAdapter(model)" class="model-route-adapter">
                                    <span>私有适配器</span>
                                    {{ display(privateAdapter(model),'execution_adapter') }}
                                </div>
                                <div v-else />
                            </template>
                            <template v-else>
                                <a-auto-complete v-if="wizardSteps" v-model:value="model.model" :options="discoveredOptions"
                                    :filter-option="filterDiscoveredModel" placeholder="选择或输入模型" />
                                <a-input v-else v-model:value="model.model" placeholder="模型" />
                                <a-input v-model:value="model.version" placeholder="版本" />
                            </template>
                            <a-button type="text" danger @click="fields.models.splice(index,1)">移除</a-button>
                            <div v-if="selectedOfficialPrice(model)" class="official-tariff model-row-tariff">
                                <span>{{ officialPriceText(selectedOfficialPrice(model)) }}</span>
                                <a v-if="selectedOfficialPrice(model).official_tariff" :href="selectedOfficialPrice(model).official_tariff.source_url"
                                    target="_blank" rel="noopener noreferrer">官方价目</a>
                            </div>
                        </div>
                        <a-space wrap class="model-toolbar">
                            <a-button v-if="fields.models.length < 20" @click="fields.models.push({})">添加模型</a-button>
                            <a-button v-if="wizardSteps && !nativeProvider" type="link" :loading="discoveryLoading" @click="discoverModels">扫描模型</a-button>
                            <span v-if="discoverySummary" role="status">{{ discoverySummary }}</span>
                        </a-space>
                        <a-alert v-if="wizardSteps && discoveryError" type="warning" show-icon :message="discoveryError" />
                    </template>
                    <a-input-password v-else-if="item.type === 'password'" v-model:value="fields[item.key]" :placeholder="item.placeholder" autocomplete="off" />
                    <input v-else-if="item.type === 'file'" type="file" :disabled="pending" @change="fields[item.key] = $event.target.files?.[0]" />
                    <a-switch v-else-if="item.type === 'switch'" v-model:checked="fields[item.key]" />
                    <a-input v-else v-model:value="fields[item.key]" :placeholder="item.placeholder" :type="item.type === 'date' ? 'datetime-local' : 'text'" />
                </a-form-item>
                <a-form-item v-if="requiresReason" class="full-width" label="操作原因" required>
                    <a-textarea v-model:value="fields.reason" :maxlength="500" :rows="3" show-count />
                </a-form-item>
            </a-form>
            <template v-if="wizardSteps" #footer>
                <a-button v-if="activeStep > 0" :disabled="pending" @click="previousStep">上一步</a-button>
                <a-button :disabled="pending" @click="closeOperation">取消</a-button>
                <a-button type="primary" :loading="pending" @click="submit">{{ hasNextStep ? '下一步' : '保存' }}</a-button>
            </template>
        </a-modal>
    </section>
</template>

<style scoped>
.notice-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));column-gap:16px}
.notice-fields .full-width{grid-column:1/-1}
.notice-summary{grid-column:span 2}
.notice-content{line-height:1.65;overflow-wrap:anywhere}
.notice-content :deep(ul){list-style:disc;padding-inline-start:1.5em}
.notice-content :deep(ol){list-style:decimal;padding-inline-start:1.5em}
.notice-content :deep(pre){white-space:pre-wrap}
@media(max-width:680px){
    .notice-fields{grid-template-columns:minmax(0,1fr)}
    .notice-summary{grid-column:auto}
}
.operation-view,.detail-stack{display:grid;gap:16px}
.page-heading{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.page-heading h1{margin:4px 0 0;font-size:23px}
.source-link:not(:first-child){margin-left:16px}
.filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0 14px;align-items:center}
.filters :deep(.ant-form-item){margin-bottom:10px}
.filter-actions{align-self:end;margin-bottom:10px}
.table-value{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.detail-value{white-space:pre-wrap;overflow-wrap:anywhere}
.related{margin-top:16px}
.dialog-alert{margin-bottom:12px}
.wizard-steps{margin-bottom:16px}
.model-toolbar{margin-bottom:8px}
.routing-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));column-gap:12px}
.routing-fields .full-width{grid-column:1/-1}
.routing-fields :deep(.ant-input-number){width:100%}
.model-row{display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:6px;margin-bottom:8px}
@media (max-width: 768px){
    .page-heading h1{font-size:20px}
    .filters{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
    .routing-fields{grid-template-columns:1fr}
    .model-row{grid-template-columns:1fr 1fr}
    .model-row .ant-btn{grid-column:1/-1}
}
@media (max-width: 480px){
    .model-row{grid-template-columns:1fr}
}
.model-route-adapter{align-self:center;overflow-wrap:anywhere}
.model-route-adapter span{display:block;font-size:12px;color:#707070}
.model-costs,.model-cost{display:grid;gap:8px}
.model-cost{padding:10px;border:1px solid var(--ant-color-border, #d9d9d9);border-radius:6px}
.official-tariff{display:flex;gap:6px 12px;flex-wrap:wrap;font-size:12px}
.model-row-tariff{grid-column:1/-1;margin-bottom:4px}
.cost-inputs{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:8px}
.cost-inputs :deep(.ant-input-number){width:100%}
</style>
