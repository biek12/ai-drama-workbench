const field = (key, label, type, options) => ({ key, label, type, options })
const status = (options) => field('state', '状态', 'status', options)
const dateRange = (from, before, label) => [field(from, label + '起', 'date'), field(before, label + '止', 'dateEnd')]
const column = (key, title, width = 150) => ({ key, title, dataIndex: key, width })
const events = {
    create_plan: '创建套餐',
    edit_plan: '修改套餐',
    publish_plan: '发布套餐',
    replace_plan: '发布套餐新版',
    retire_plan: '停用套餐',
    create_batch: '生成批次',
    export_batch: '导出卡密',
    freeze_batch: '冻结批次',
    restore_batch: '恢复批次',
    batch_gift: '运营赠金',
    batch_compensation: '异常补偿',
    activate_card: '激活卡密',
    bind_device: '绑定设备',
    switch_card: '切换卡密',
    freeze_card: '冻结卡密',
    restore_card: '恢复卡密',
    revoke_card: '撤销卡密',
    read_card_secret: '读取完整卡密',
    restore_card_secret: '补录原始卡密',
    request_unbind: '申请解绑',
    approve_unbind: '通过解绑',
    reject_unbind: '拒绝解绑',
    export_ledger: '导出额度流水',
}

export const labels = {
    available: '开放激活',
    frozen: '已冻结',
    closed: '已关闭',
    active: '有效',
    unused: '待激活',
    expired: '已到期',
    activation_expired: '激活截止',
    revoked: '已撤销',
    bound: '已绑定',
    unbound: '已解绑',
    pending: '待审核',
    approved: '已通过',
    rejected: '已拒绝',
    draft: '草稿',
    scheduled: '待生效',
    published: '生效',
    retired: '已停用',
    activation_grant: '激活赠送',
    redemption: '充值兑换',
    reserve: '作业预占',
    settle: '作业结算',
    release: '释放预占',
    refund: '退回额度',
    true: '尚未结算或释放',
    erase_ms: '去字幕时长',
    ai_point: 'AI 点数',
    cny_micros: '人民币',
    expire: '余额到期',
    ready: '待导出',
    exported: '已导出',
    accessed: '已读取',
    restored: '已补录',
    board_serial: '主板序列号',
    system_uuid: '系统硬件 UUID',
    board_model: '主板型号',
    created: '已创建',
    ...events,
}

export const statusColors = {
    active: 'green',
    available: 'green',
    bound: 'green',
    published: 'green',
    approved: 'green',
    unused: 'blue',
    pending: 'orange',
    scheduled: 'blue',
    frozen: 'orange',
    revoked: 'red',
    rejected: 'red',
}

export const catalog = {
    'license-batches': {
        title: '卡密批次',
        endpoint: '/licenses/batches',
        id: 'batch_id',
        create: '新建批次',
        filters: [field('batch_id', '批次编号'), field('plan_version', '套餐版本'), status(['available', 'frozen', 'closed']), ...dateRange('created_from', 'created_before', '创建日期')],
        columns: [column('batch_id', '批次编号', 310), column('plan_version', '套餐版本', 190), column('state', '状态', 100), column('quantity', '张数', 80), column('activated_count', '已激活', 90), column('activate_by', '激活截止', 175), column('created_by', '操作者', 160)],
    },
    'license-cards': {
        title: '卡密列表',
        endpoint: '/licenses/cards',
        id: 'license_id',
        filters: [field('masked_license', '卡密掩码或末六位'), field('batch_id', '批次编号'), status(['unused', 'active', 'frozen', 'expired', 'activation_expired', 'revoked']), ...dateRange('expires_from', 'expires_before', '到期日期')],
        columns: [column('masked_license', '卡密'), column('state', '授权状态', 100), column('plan_version', '套餐版本'), column('batch_id', '批次编号', 310), column('valid_until', '到期时间', 175), column('binding_count', '已绑定', 90), column('device_limit', '设备上限', 90)],
    },
    'license-devices': {
        title: '设备绑定',
        endpoint: '/devices/bindings',
        id: 'device_id',
        filters: [field('license_id', '授权编号'), field('device_code', '设备码'), field('key_id', '设备公钥标识'), field('device_summary', '设备摘要'), status(['bound', 'unbound']), ...dateRange('verified_from', 'verified_before', '验证日期')],
        columns: [column('device_summary', '设备摘要', 175), column('device_code', '设备码', 275), column('license_id', '授权编号', 310), column('state', '状态', 95), column('last_verified_at', '最近验证', 175)],
    },
    'license-unbinds': {
        title: '解绑申请',
        endpoint: '/devices/unbind-requests',
        id: 'unbind_request_id',
        filters: [field('license_id', '授权编号'), field('device_id', '绑定编号'), status(['pending', 'approved', 'rejected', 'closed']), ...dateRange('created_from', 'created_before', '申请日期')],
        columns: [column('unbind_request_id', '申请编号', 310), column('state', '状态', 95), column('reason', '申请原因', 245), column('created_at', '申请时间', 175), column('reviewed_by', '审核人')],
    },
    'license-plans': {
        title: '授权套餐',
        endpoint: '/billing/plans',
        id: 'plan_version_id',
        create: '新建套餐版本',
        filters: [field('name', '套餐名称')],
        columns: [column('plan_version', '套餐版本', 230), column('state', '状态', 110), column('effective_at', '生效时间', 175), column('duration_days', '有效天数', 105), column('device_limit', '设备上限', 105), column('sale_price_micros', '每卡售价'), column('ai_balance_micros', '初始 AI 余额')],
    },
    'license-ledger': {
        title: '额度账本',
        endpoint: '/billing/ledger/entries',
        id: 'entry_id',
        filters: [field('license_id', '授权编号'), field('unit', '计量单位', 'status', ['cny_micros', 'erase_ms', 'ai_point']), field('kind', '流水类型', 'status', ['activation_grant', 'redemption', 'batch_gift', 'batch_compensation', 'reserve', 'settle', 'release', 'refund', 'expire']), field('pending_only', '预占状态', 'status', ['true']), field('task_id', '任务编号'), ...dateRange('created_from', 'created_before', '流水日期')],
        columns: [column('license_id', '授权编号', 310), column('kind', '类型', 110), column('unit', '额度类型', 110), column('available_delta', '可用变动', 140), column('reserved_delta', '预占变动', 140), column('consumed_delta', '净使用变动', 140), column('created_at', '记账时间', 175)],
    },
    'license-events': {
        title: '授权审计',
        endpoint: '/licenses/events',
        id: 'event_id',
        filters: [field('subject_id', '业务对象编号'), field('actor', '操作者'), field('action', '操作', 'status', Object.keys(events)), ...dateRange('created_from', 'created_before', '操作日期')],
        columns: [column('action', '操作', 120), column('subject_id', '业务对象编号', 310), column('actor', '操作者', 195), column('reason', '事由', 245), column('created_at', '操作时间', 175)],
    },
}

export function dateTime(value) {
    return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—'
}

export function quantity(value, unit) {
    if (value === undefined || value === null) return '—'
    if (unit === 'cny_micros') return '¥ ' + (value / 1000000).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
    const amount = unit === 'erase_ms' ? value / 60000 : value
    return amount.toLocaleString('zh-CN', { maximumFractionDigits: 5 }) + (unit === 'erase_ms' ? ' 分钟' : ' 点')
}

export function rowView(row) {
    if (row.terms) {
        const state = row.state === 'published' && Date.parse(row.effective_at) > Date.now() ? 'scheduled' : row.state
        return { ...row, ...row.terms, state, plan_version: row.terms.name + ' / ' + row.terms.version }
    }
    if (row.batch_id && row.activate_by && row.quantity) {
        return { ...row, state: row.frozen ? 'frozen' : Date.parse(row.activate_by) <= Date.now() ? 'closed' : 'available' }
    }
    if (row.device_id && row.bound_at) return { ...row, state: row.unbound_at ? 'unbound' : 'bound', key_id: row.device_key_id }
    return row
}

export function displayCell(key, row) {
    if (key.endsWith('_at') || ['valid_until', 'activate_by', 'export_until'].includes(key)) return dateTime(row[key])
    if (key.endsWith('_delta')) return quantity(row[key], row.unit)
    if (key.endsWith('_micros')) return quantity(row[key], 'cny_micros')
    if (key === 'erase_ms' || key === 'ai_point') return quantity(row[key], key)
    if (['state', 'unit', 'kind', 'action', 'before', 'after', 'code_source'].includes(key)) return labels[row[key]] || row[key] || '—'
    return row[key] ?? '—'
}

export function requestFilters(settings, query) {
    const filters = {}
    for (const { key, type } of settings.filters) {
        if (!query[key] || typeof query[key] !== 'string') continue
        if (type === 'date' || type === 'dateEnd') {
            const boundary = new Date(query[key] + 'T00:00:00')
            if (Number.isNaN(boundary.valueOf())) continue
            if (type === 'dateEnd') boundary.setDate(boundary.getDate() + 1)
            filters[key] = boundary.toISOString()
        } else {
            filters[key] = query[key]
        }
    }
    return filters
}

