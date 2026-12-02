import { executionAdapterNames, findProviderPreset, isVolcProvider, providerCapabilities } from './provider-presets'

export const names = {
    cost_summary: '生效费率',
    title: '标题', name: '名称', state: '状态', kind: '类型', task_id: '任务编号', episode_id: '分集编号',
    job_id: 'AI 作业', provider_id: '供应商编号', license_id: '授权编号', batch_id: '批次编号', device_id: '执行设备',
    issue_id: '工单编号', case_id: '对账编号', event_id: '事件编号', price_id: '计量版本编号',
    created_at: '创建时间', updated_at: '更新时间', expires_at: '到期时间', effective_at: '生效时间',
    published_at: '发布时间', checked_at: '最近检查', verified_at: '验证时间', stage: '阶段',
    capability: '标准能力', model: '模型', model_version: '模型版本', provider_revision: '供应商配置版本',
    execution_adapter: '私有适配器',
    timeout_seconds: '超时秒数', adapter: '适配器', priority: '路由优先级', concurrency: '并发上限', preferred: '去字幕首选',
    preferred_speech: '语音识别首选', erase_mode: '去字幕档位',
    enabled: '启用状态', health: '连通性', plan_version: '套餐或计量版本', plan_version_id: '权益版本编号',
    unit: '单位', amount: '数量', quantity: '发行数量', erase_ms: '去字幕分钟', ai_point: 'AI 点数',
    number: '序号', duration_ms: '时长（毫秒）', cause: '差异原因', reason: '说明', before: '变更前',
    after: '处理结果', action: '动作', actor: '操作者', request_id: '请求编号', subject_id: '对象编号',
    object_ref: '后台对象编号', settled_amount: '实际结算量',
    meter: '计量方式', rate_micros: '成本单价', output_rate_micros: '输出成本单价', maximum_cost_micros: '单次成本上限',
    price_micros: '人民币单价', ai_balance_micros: '每码到账金额', balance_duration_days: '到账后有效天数',
    revenue_micros: '净扣费金额', cost_micros: '已核实供应商成本', margin_micros: '已核实作业毛利',
    estimated_revenue_micros: '预估扣费上限', estimated_cost_micros: '预估成本上限',
    usage_cost_micros: '按用量预估成本',
    cost_source: '成本依据', cost_status: '成本状态', input_tokens: '输入 Token', output_tokens: '输出 Token',
    blocked_reason: '暂停原因',
    endpoint: 'HTTPS 节点', result_file_id: '产物文件', storage_profile_id: '存储配置编号',
    asset_id: '文件编号', file_id: '安装包文件编号', bucket: '存储桶', region: '区域', path_style: 'Path Style 寻址',
    check_state: '连接校验', purpose: '文件用途', content_type: '文件类型',
    original_entry_id: '原流水', resolution_entry_id: '处置流水', reservation_id: '预占流水',
    resolution: '处置结果', reviewer: '处置人', category: '分类', assignee: '处理人', summary: '摘要', body: '正文', body_html: '正文',
    audience: '受众', min_version: '最小版本', max_version: '最大版本', platform: '平台', arch: '架构',
    channel: '通道', version: '版本', artifact: '安装包文件名', sha256: 'SHA-256', size_bytes: '字节数',
    release_notes: '版本说明', signature: '清单签名', revision: '修订号', config_hash: '配置 SHA-256',
    config_version: '配置版本', completed_count: '已完成集数', episode_count: '分集数', failed_stage: '异常阶段',
    artifact_sha256: '产物 SHA-256', artifact_ref: '产物引用', artifact_bytes: '产物字节数', provider_job_id: '供应商作业号',
    input_file_bytes: '已核验原片字节数',
    input_probe_bytes: '时长核验读取字节数',
    provider_cost_minor: '供应商成本（最小货币单位）', currency: '币种', attempt_id: '尝试编号',
    last_error: '诊断', next_check_at: '下次轮询', deadline_at: '处理期限', exported_at: '导出时间',
    provider_diagnostic: '供应商诊断', provider_http_status: '供应商 HTTP 状态',
    export_until: '导出窗口截止', created_by: '创建人', masked_code: '充值码掩码', redeemed_at: '兑换时间',
    description: '描述', author: '发送方', input_fingerprint: '输入 SHA-256', local_seq: '本机事件序号',
}
export const terms = {
    waiting: '等待执行', running: '运行中', waiting_admin: '待客服回复', waiting_customer: '待用户补充',
    queued: '排队中', canceling: '取消中', canceled: '已取消', failed: '失败', partial: '部分成功',
    succeeded: '已完成', reconciling: '结果待核实', reviewed: '已复核', new: '待受理', in_progress: '处理中',
    closed: '已关闭', active: '有效授权', all: '所有授权用户', pending: '待处置', resolved: '已处置',
    available: '可用', redeemed: '已兑', void: '已作废', expired: '已过期', draft: '草稿',
    published: '已发布', scheduled: '待生效', retired: '已停用', withdrawn: '已撤回', paused: '已暂停分发',
    pending_verification: '待验证', candidate: '候选版本', erase: '视频去字幕', transcode: '转码', title: '标题生成',
    synopsis: '简介生成', asset_polish: '资产设定润色', poster: '海报生成', image_effects: '图像特效', storyboard: '分镜', materials: '制作材料', probe: '素材探测',
    subtitle_detect: '字幕区域检测', speech_to_text: '语音识别', drama_analysis: '剧情解析', vocal_separation: '人声与伴奏分离', image_subtitle_erase: '图片字幕擦除',
    image_generation: '图片生成', video_generation: '视频生成',
    request: '按次', duration: '按时长（秒）', tokens: '按千 Token', receipt: '供应商回执',
    tariff: '实际用量 × 配置费率', invoice: '人工核验账单', not_submitted: '未派单',
    provider_cost_missing: '缺少供应商实际成本', provider_cost_invalid: '供应商成本或币种无效',
    provider_budget_exceeded: '供应商成本超出预算或收入', input_duration_unverified: '无法验证素材时长',
    input_duration_over_budget: '素材时长超过报价上限', loss: '亏损',
    model_cost_changed: '模型成本已变更或暂停',
    export: '导出', verify: '校验', cny_micros: '人民币', ai_point: '旧版 AI 点数', erase_ms: '旧版去字幕毫秒', license: '授权',
    quota: '额度', task: '制作任务', other: '其他', desktop: '桌面用户', support: '客服',
    provider_timeout: '供应商超时', provider_status_unknown: '供应商结果待核实', provider_job_mismatch: '供应商作业号不匹配',
    provider_submission_unknown: '供应商受理状态待核实', standard: '标准版', refined: '精细化版',
    visual_request_rejected: '火山智能绘图拒绝请求', visual_rate_limit: '火山智能绘图并发或频率受限',
    visual_permission_denied: '火山智能绘图授权不足', visual_code_50401: '火山智能绘图授权不足',
    ark_request_rejected: '火山方舟拒绝请求', ark_rate_limit: '火山方舟调用频率受限',
    ark_model_not_open: '火山方舟账号未开通该模型', ModelNotOpen: '火山方舟账号未开通该模型',
    ark_invalid_source: '方舟剧情素材无效', ark_invalid_output: '方舟生成内容无效',
    artifact_validation_failed: '产物校验失败', provider_unreachable: '供应商不可达', user_dispute: '用户争议',
    release: '释放预占', refund: '退回已用额度', dismiss: '关闭争议', provider_verified: '供应商结果已核实',
    unchecked: '未检查', unknown: '数据未知', healthy: '正常', configured: '配置完整', unavailable: '不可用', not_configured: '未配置',
    configuration_missing: '配置缺失', configuration_invalid: '配置错误', provider_http_error: '供应商 HTTP 错误',
    invalid_provider_response: '供应商响应无效', invalid_provider_state: '供应商状态无效',
    output_storage_unavailable: '产物存储不可用', input_storage_unavailable: '素材存储不可用', metering_mismatch: '计量数据与报价不符',
    default: '默认存储', historical: '历史配置', reserved: '等待产物', ready: '可下载',
    source_video: '源视频', source_audio: '源音频', source_text: '源文本', reference_image: '参考图',
    storyboard_frame: '分镜帧', ai_result: 'AI 产物', manual: '管理端上传', storage_unreachable: '无法连接或读取桶状态',
    storage_versioning_required: '需要启用对象版本管理', storage_write_failed: '无法写入校验文件',
    storage_checksum_failed: '校验和或对象版本有误', storage_read_failed: '无法访问校验文件',
    storage_private_required: '匿名访问限制校验失败',
    artifact_transfer_failed: '产物上传授权交接失败',
}
export const statusColors = {
    available: 'green', running: 'processing', queued: 'processing', healthy: 'green', succeeded: 'green', published: 'green',
    pending: 'orange', partial: 'orange', reconciling: 'orange', canceling: 'orange', failed: 'red', unavailable: 'red',
    default: 'green', ready: 'green',
}
export const statusKeys = new Set(['state', 'health', 'cause', 'check_state'])
export const display = (value, key) => {
    if (value == null || value === '') return '—'
    if (key.endsWith('_at') || key === 'export_until') {
        const date = new Date(value)
        return date.getFullYear() > 1 ? date.toLocaleString('zh-CN', { hour12: false }) : '—'
    }
    if (key === 'enabled') return value ? '已启用' : '已停用'
    if (key === 'preferred' || key === 'preferred_speech') return value ? '首选' : '—'
    if (key === 'erase_mode') return terms[value] ?? value
    if (key === 'execution_adapter') return executionAdapterNames[value] ?? value
    if (key === 'adapter' && isVolcProvider(value)) return '火山引擎'
    if (key === 'path_style') return value ? '启用' : '关闭'
    if (key === 'erase_ms') return (Number(value) / 60000).toLocaleString('zh-CN', { maximumFractionDigits: 4 })
    if (key.endsWith('_micros')) return '¥ ' + (Number(value) / 1000000).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
    if (key === 'kind' && value === 'draft') return '剪映草稿'
    return ['state','kind','cause','health','stage','failed_stage','capability','unit','category','resolution','audience','author','last_error','provider_diagnostic','check_state','purpose','meter','cost_source','blocked_reason'].includes(key)
        ? terms[value] ?? value
        : value
}
export function effectiveState(row) {
    const date = row.effective_at || row.published_at
    if (row.state === 'published' && date && new Date(date) > new Date()) return 'scheduled'
    if (row.state === 'available' && row.expires_at && new Date(row.expires_at) <= new Date()) return 'expired'
    return row.state
}

export const options = values => values.map(value => ({ label: terms[value] || value, value }))
const field = (key, type, extra = {}) => ({ key, type, ...extra })
const select = (key, values) => field(key, 'select', { options: options(values) })
const text = key => field(key, 'text')
const area = key => field(key, 'area')
const number = (key, min = 0) => field(key, 'number', { min })
const date = key => field(key, 'date', { optional: true })
const reason = { ...area('reason'), label: '操作原因' }
const states = (...keys) => select('state', keys)
export const capabilities = ['erase', 'speech_to_text', 'title', 'synopsis', 'asset_polish', 'poster', 'image_generation', 'video_generation',
    'storyboard', 'drama_analysis', 'subtitle_detect', 'vocal_separation', 'image_subtitle_erase', 'image_effects']
export function standardMeterOptions(capability) {
    if (['erase', 'video_generation', 'drama_analysis'].includes(capability)) return options(['duration'])
    if (['title', 'synopsis', 'asset_polish'].includes(capability)) return options(['request', 'tokens'])
    if (['speech_to_text', 'vocal_separation', 'subtitle_detect'].includes(capability)) return options(['request', 'duration'])
    return options(['request'])
}
const time = [field('created_from', 'date', { label: '创建起始时间' }), field('created_before', 'date', { label: '创建截止时间' })]
const updated = [field('updated_from', 'date', { label: '更新起始时间' }), field('updated_before', 'date', { label: '更新截止时间' })]
const op = (action, title, permission, suffix, fields = [], note = '', danger = false) => ({ action, title, permission, suffix, fields, note, danger })
const create = (title, fields, defaults = {}, note) => ({ ...op('create', title, 'create', '', fields, note), defaults })
const state = (action, title, fields, note, danger) => op(action, title, 'configure', '/state', fields, note, danger)
const config = (id, endpoint, columns, filters, details, sections = []) => ({ id, endpoint, columns, filters, details, sections })

const providerConnectionFields = [field('adapter', 'provider-preset', { label: '服务商与适配器' }), text('name'), field('endpoint', 'text', {
    customConnection: true,
    placeholder: 'https://adapter.example.com/api',
    extra: '预设填入服务商 API 基址。实际作业连接须使用支持本项目适配器协议的 HTTPS 节点。',
}),
    field('endpoint', 'text', { label: 'ADB 多模创作服务域名', adapters: ['ALIYUN_DRAMA'], placeholder: 'https://您的服务域名' }),
    field('token', 'password', { label: '适配器访问令牌', exceptAdapters: ['ALIYUN_FILETRANS'] }),
    field('region', 'select', { label: '录音文件识别地域', adapters: ['ALIYUN_FILETRANS'], options: [
        { label: '华东 2（上海）', value: 'cn-shanghai' }, { label: '华北 2（北京）', value: 'cn-beijing' }, { label: '华南 1（深圳）', value: 'cn-shenzhen' },
    ] }),
    field('app_key', 'password', { label: '智能语音交互项目 AppKey', adapters: ['ALIYUN_FILETRANS'] }),
    field('access_key', 'password', { label: 'AccessKey ID', adapters: ['ALIYUN_FILETRANS'] }),
    field('secret_key', 'password', { label: 'AccessKey Secret', adapters: ['ALIYUN_FILETRANS'] })]
const modelRoutesField = field('models', 'models', { label: '标准能力与模型' })
const providerRoutingFields = [modelRoutesField,
    number('priority'), number('concurrency', 1), number('timeout_seconds', 30)]
const providerFields = [...providerConnectionFields, ...providerRoutingFields]
const modelCostField = field('model_costs', 'model-costs', { label: '模型成本（人民币）',
    extra: '火山引擎公开单价自动更新。手动费率按次、元/秒或元/千 Token 填写。' })

function providerConnectivityAction(adapter) {
    if (adapter === 'ARGOLINK') {
        return state('test', '测试连通性', [], '向 ArgoLink 查询余额以验证 API Key。此操作不创建视频任务。')
    }
    if (adapter === 'OPEN_DESIGN') {
        return state('test', '测试连通性', [], '读取 OpenDesign Go 工作区的媒体模型并检查 MAGI-2 权限。')
    }
    if (findProviderPreset(adapter)?.native) {
        return state('test', '检查配置', [], '检查本地凭证与参数是否完整。提交真实作业时会验证云服务权限。')
    }
    return state('test', '测试连通性', [], '测试结果和检查时间将保存在供应商详情。')
}

const retailFields = [
    field('meter', 'retail-meter', { label: '标准计量方式' }),
    field('price_micros', 'money', { label: '每计量单位价格（元）', extra: '按实际毫秒或 Token 数结算，时长类最低计 1 秒。' }),
]
const storageKeys = [field('access_key', 'password', {label:'访问密钥 ID'}),field('secret_key', 'password', {label:'私密访问密钥'})]
const storageConnectionFields = [text('name'), text('region'), text('bucket'), field('endpoint','text',{optional:true,placeholder:'留空使用 AWS S3，兼容存储填写 HTTPS 节点'}),
    field('path_style','switch',{optional:true})]
const storageFields = [...storageConnectionFields, ...storageKeys]
const filePurposes = ['manual','source_video','source_audio','source_text','reference_image','storyboard_frame','ai_result']
const noticeFields = [text('title'), text('summary'), field('body_html', 'rich-text'), select('audience', ['all', 'active']),
    { ...text('min_version'), optional: true }, { ...text('max_version'), optional: true }]
const releaseFields = [select('platform', ['win32', 'darwin', 'linux']), select('arch', ['x64', 'arm64', 'ia32']),
    select('channel', ['stable', 'beta']), text('version'), text('min_version'), text('artifact'), text('sha256'),
    number('size_bytes', 1), area('release_notes')]
const available = (...items) => items.filter(Boolean)

export const catalog = {
    'production-tasks': {
        ...config('task_id', '/tasks', ['title', 'kind', 'state', 'progress', 'failed_stage', 'updated_at'],
            [select('kind', ['transcode', 'erase', 'draft', 'materials']), text('license_id'), text('batch_id'),
                states('waiting', 'running', 'canceling', 'reconciling', 'partial', 'succeeded', 'failed', 'canceled'), ...updated],
            ['task_id', 'license_id', 'batch_id', 'device_id', 'title', 'kind', 'state', 'progress', 'config_version', 'config_hash', 'plan_version', 'updated_at'],
            [
                { key: 'episodes', title: '分集阶段与产物', columns: ['number','stage','state','artifact_sha256','artifact_bytes','updated_at'] },
            ]),
        actions: row => available(
            ['waiting','running'].includes(row.state) && op('cancel', '取消任务', 'cancel', '/cancellations', [],
                '尚未发送的 AI 作业会释放预占，已发送的作业等待供应商确认。', true),
            row.episodes?.length && op('review', '记录分集复核', 'review', '/reviews',
                [field('episode_id', 'select', { options: row.episodes.map(value => ({ label: '第 ' + value.number + ' 集', value: value.episode_id })) })],
                '复核说明将追加到任务事件和审计记录。'),
        ),
        related: row => [
            ['license-devices','执行设备',row.device_id],
            ['ai-jobs','关联 AI 作业',null,{task_id:row.task_id}],
            ['license-ledger','任务计费流水',null,{task_id:row.task_id}],
            ['billing-reconciliation','对账记录',null,{task_id:row.task_id}],
            ['support-issues','关联工单',null,{task_id:row.task_id}],
        ],
    },
    'ai-jobs': {
        ...config('job_id', '/ai/jobs', ['job_id','capability','state','model','usage_cost_micros','cost_micros','margin_micros','updated_at'],
            [select('capability',capabilities),states('queued','running','canceling','canceled','succeeded','failed','reconciling'),
                select('cost_status',['pending','loss']),text('provider_id'),text('task_id'),text('episode_id'),text('license_id'),...updated],
            ['job_id','task_id','episode_id','provider_id','capability','state','model','model_version','execution_adapter','provider_revision','price_id','unit','amount',
                'reservation_id','settled_amount','estimated_revenue_micros','estimated_cost_micros','usage_cost_micros','revenue_micros','cost_micros','margin_micros',
                'cost_status','cost_source','input_tokens','output_tokens','duration_ms','input_file_bytes','input_probe_bytes',
                'artifact_ref','artifact_sha256','artifact_bytes','provider_cost_minor','currency','updated_at'],
            [
                {key:'attempts',title:'执行尝试与轮询',columns:['number','attempt_id','state','provider_job_id','created_at','updated_at','last_error','provider_diagnostic','provider_http_status','next_check_at']},
                { key: 'files', title: '剧情解析关联文件', columns: ['asset_id', 'purpose', 'state', 'size_bytes', 'storage_profile_id'] },
            ]),
        actions: row => available(
            row.state === 'running' && row.execution_adapter === 'VOLC_ARK_RESPONSES' && row.attempts?.[0]?.provider_job_id && row.attempts[0].last_error === 'configuration_missing' &&
                op('poll_received','查询已受理结果','review','/reviews',[],'使用当前工作台查询已有方舟回执，不会重新提交模型作业。'),
            row.state === 'reconciling' && op('check','核实原供应商结果','review','/reviews',[],'查询原尝试并保留同一对账记录。'),
            row.estimated_cost_micros != null && ['succeeded','failed','canceled','reconciling'].includes(row.state) &&
                { ...op('confirm_cost','核验供应商账单','review','/reviews',[field('cost_micros','money',{label:'实际成本（元）'})],
                    '凭账单核验实际成本，变更将记入审计。待核实作业可继续核实原供应商结果。'), defaults: {cost_micros:row.cost_micros} },
            row.state === 'succeeded' && row.amount > 0 && op('dispute','登记额度争议','review','/reviews',[],'保留原结算流水，进入对账处置。'),
        ),
        related: row => [
            ['production-tasks','原任务',row.task_id],
            ['ai-providers','供应商配置',row.provider_id],
            ['billing-prices','标准能力计量版本',row.price_id],
            row.result_file_id && ['system-files','产物文件',row.result_file_id],
            row.reservation_id && ['license-ledger','预占流水',row.reservation_id],
            row.case_id && ['billing-reconciliation','对账详情',row.case_id],
        ].filter(Boolean),
    },
    'ai-providers': {
        ...config('provider_id','/ai/providers',['name','adapter','preferred','preferred_speech','enabled','health','priority','concurrency','checked_at'],
            [select('capability',capabilities),text('adapter')],['provider_id','name','adapter','endpoint','region','erase_mode','preferred','preferred_speech','enabled','priority','concurrency','timeout_seconds','health','checked_at','revision'],
            [{key:'models',title:'标准能力与模型',columns:['capability','model','version','execution_adapter']},
                {key:'model_costs',title:'模型成本（人民币）',columns:['capability','model','version','cost_summary','checked_at','blocked_reason']}]),
        requireReason: false,
        create: {
            ...create('新增供应商',providerFields,{priority:100,concurrency:1,timeout_seconds:300,models:[{}]}),
            steps: [
                { title:'连接信息', fields:providerConnectionFields },
                { title:'能力与模型', fields:providerRoutingFields },
            ],
        },
        actions: row => available(
            (isVolcProvider(row.adapter) || ['VOLC_ASR','VOLC_VISUAL'].includes(row.adapter)) &&
                { ...state('set_billing_credentials','配置费用查询',[
                    field('billing_access_key','password',{label:'Access Key ID'}),
                    field('billing_secret_key','password',{label:'Secret Access Key'}),
                ],'使用同一火山账号下具有费用中心只读权限的 Access Key。推理调用继续使用统一 API Key。'), requireReason:true },
            !row.enabled && state('edit','编辑配置',providerFields.map(item => item.type === 'password' ? {...item,optional:true} : item),
                '保留原连接时可留空沿用凭证。变更服务商、地址或地域时须填写新凭证。'),
            !row.enabled &&
                (findProviderPreset(row.adapter)?.native || !row.endpoint || row.health === 'healthy') &&
                state('enable', '启用供应商', [], '后续报价可按优先级选择此供应商。'),
            { ...state('set_model_costs','配置模型成本',[modelCostField],
                '已核实成本且满足预算的模型可参与路由。保存会解除此供应商模型的预算暂停，请先核对预算差异。'), requireReason:true },
            state('set_model_routes','配置能力与模型',[modelRoutesField],
                '一个标准能力可以配置多个模型。模型对应的私有适配器会随作业保存。'),
            row.enabled && !row.preferred && isVolcProvider(row.adapter) && providerCapabilities(row).includes('erase') &&
                state('prefer_erase','设为去字幕首选',[],'新去字幕报价优先使用此配置。'),
            row.enabled && !(row.preferred_speech || !isVolcProvider(row.adapter) && row.preferred) &&
                (isVolcProvider(row.adapter) || ['VOLC_ASR','ALIYUN_FILETRANS'].includes(row.adapter)) &&
                providerCapabilities(row).includes('speech_to_text') &&
                state('prefer_speech','设为语音识别首选',[],'新语音识别报价优先使用此配置。'),
            row.enabled && state('disable','停用供应商',[],'后续报价停止选择此供应商，已受理作业继续处理。',true),
                providerConnectivityAction(row.adapter)
        ),
        related: row => [['ai-jobs','关联 AI 作业',null,{provider_id:row.provider_id}], ['billing-prices','标准能力与价格',null,{}]],
    },
    'billing-redemptions': {
        ...config('batch_id','/billing/redemption-batches',['name','quantity','ai_balance_micros','balance_duration_days','state','expires_at'],
            [states('available','expired','void'),...time],['batch_id','name','quantity','ai_balance_micros','balance_duration_days','state',
                'expires_at','export_until','exported_at','created_by'],
            [{key:'codes',title:'脱敏兑换记录',columns:['masked_code','license_id','redeemed_at']}]),
        create: create('新建充值码批次',[
            text('name'),field('ai_balance_micros','money',{label:'单码到账金额（元）',precision:2,min:0.01,max:1000000}),
            number('balance_duration_days',1),number('quantity',1),{...date('expires_at'),label:'兑换截止时间',optional:false},
        ],{quantity:10,balance_duration_days:30},'余额有效期自兑换到账起算。每枚充值码可入账一次。'),
        actions: row => available(
            row.export_ready && op('export','导出充值码 CSV','export','/export',[],'CSV 含完整充值码。每个批次可导出一次，窗口为生成后 30 分钟。'),
            row.state === 'available' && op('void','作废未兑码','void','/state',[],'剩余可用的 ' + (row.counts?.available ?? 0) + ' 枚充值码将失效。',true),
        ),
    },
    'billing-reconciliation': {
        ...config('case_id','/billing/reconciliation',['case_id','state','cause','task_id','original_entry_id','updated_at'],
            [states('pending','resolved'),text('cause'),text('license_id'),text('task_id'),text('job_id'),text('original_entry_id'),...updated],
            ['case_id','state','cause','job_id','task_id','license_id','original_entry_id','resolution','resolution_entry_id','reviewer','reason','updated_at']),
        actions: row => row.state === 'pending' ? (row.cause === 'user_dispute' ? [
            op('refund','退回已用额度','resolve','/resolve',[],'原流水 ' + row.original_entry_id + ' 的已用额度将全额退回。',true),
            op('dismiss','关闭争议','resolve','/resolve',[],'工单证据和审批理由将留在审计记录。'),
        ] : [op('release','确认释放预占','resolve','/resolve',[],'根据原供应商及任务证据释放本次占用。原流水 ' + (row.original_entry_id || '无'),true)]) : [],
        related: row => [
            ['ai-jobs','供应商尝试',row.job_id],
            ['production-tasks','原任务',row.task_id],
            row.original_entry_id && ['license-ledger','原流水',row.original_entry_id],
            row.resolution_entry_id && ['license-ledger','处置流水',row.resolution_entry_id],
        ].filter(Boolean),
    },
    'billing-prices': {
        ...config('price_id','/billing/prices',['capability','version','meter','price_micros','state','effective_at'],
            [select('capability',capabilities),states('draft','published','retired'),select('unit',['cny_micros','erase_ms','ai_point'])],
            ['price_id','capability','version','meter','unit','price_micros','state','effective_at','revision']),
        create: create('新建标准能力价格',[select('capability',capabilities),...retailFields],{},
            '按已生效的人民币价格，从授权码的 AI 余额预占和结算。'),
        actions: row => available(
            row.state === 'draft' && state('edit','编辑草稿',retailFields),
            row.state === 'draft' && row.price_micros != null && state('publish','发布计量版本',[date('effective_at')],'新报价按已生效版本计算，原报价和流水保留各自的版本。'),
            row.state === 'published' && state('retire','停用计量版本',[],'后续报价将选择可用的生效版本。',true),
        ),
        related: row => [['ai-providers','查看此能力的供应商模型',null,{capability:row.capability}],
            ['ai-jobs','查看此能力的用量与毛利',null,{capability:row.capability}]],
    },
    'support-issues': {
        ...config('issue_id','/support/issues',['issue_id','category','state','assignee','task_id','updated_at'],
            [states('new','in_progress','waiting_customer','waiting_admin','closed'),select('category',['license','quota','task','other']),
                text('task_id'),text('license_id'),text('assignee'),...updated],
            ['issue_id','category','description','state','license_id','task_id','assignee','updated_at'],
            [{key:'messages',title:'消息时间线',columns:['created_at','author','body']}]),
        actions: row => row.state === 'closed' ? [] : [
            op('accept','受理','manage','/state'),
            op('reply','回复用户','manage','/state',[{...area('body'),label:'回复内容'}],'回复将同步给桌面用户。'),
            op('request_info','请求补充','manage','/state',[{...area('body'),label:'请用户提供的信息'}]),
            op('assign','移交处理','manage','/state',[text('assignee')]),
            op('close','关闭工单','manage','/state'),
        ],
        related: row => row.task_id ? [['production-tasks','关联任务',row.task_id]] : [],
    },
    'system-notices': {
        ...config('notice_id','/system/notices',['title','summary','audience','state','published_at'],
            [states('draft','published','withdrawn'),select('audience',['all','active']),...time],
            ['notice_id','title','summary','body','audience','min_version','max_version','state','published_at']),
        create: create('新建公告',noticeFields,{audience:'all'}),
        actions: row => available(
            ['draft','withdrawn'].includes(row.state) && state('edit','编辑公告',noticeFields),
            row.state === 'draft' && state('publish','发布公告',[date('published_at')],'命中受众和版本范围的桌面用户将在发布时间后看到此公告。'),
            row.state === 'published' && state('withdraw','撤回公告',[],'桌面端停止展示此公告。',true),
        ),
    },
    'system-releases': {
        ...config('release_id','/system/releases',['version','platform','arch','channel','state','verified_at','published_at'],
            [select('platform',['win32','darwin','linux']),select('arch',['x64','arm64','ia32']),select('channel',['stable','beta']),
                states('pending_verification','candidate','published','paused'),text('version')],
            ['release_id','file_id','state','verified_at','published_at',...releaseFields.map(item=>item.key),'signature']),
        create: create('录入版本',[{...text('file_id'),optional:true},
            field('signed_manifest','area',{label:'签名清单 JSON'})],{},
            '从文件管理上传安装包后填写文件编号，粘贴发布工具生成的清单和签名。'),
        actions: row => available(
            ['pending_verification','candidate'].includes(row.state) && state('verify','验证签名与安装包',[],'校验可信公钥签名、文件类型、大小和 SHA-256。'),
            ['candidate','paused'].includes(row.state) && state('publish','发布版本',[],
                '分发目标为 ' + [row.platform,row.arch,row.channel,row.version].join(' / ') + '。最低支持版本为 ' + row.min_version + '。'),
            row.state === 'published' && state('pause','暂停分发',[],'桌面更新检查将跳过此版本。',true),
        ),
        related: row => row.file_id ? [['system-files','安装包文件',row.file_id]] : [],
    },
    'system-audit': {
        ...config('event_id','/system/audit',['created_at','action','actor','subject_id','after','request_id'],
            [text('action'),text('actor'),text('subject_id'),text('object_ref'),text('after'),text('request_id'),...time],
            ['event_id','created_at','action','actor','subject_id','object_ref','reason','before','after','request_id']),
        export: true,
        related: row => {
            const targets = [
                [/_release$/, 'system-releases', '客户端版本'],
                [/_notice$/, 'system-notices', '公告'],
                [/_provider$/, 'ai-providers', '供应商'],
                [/^(review_ai|apply_provider_result|confirm_ai_cost)$/, 'ai-jobs', 'AI 作业'],
                [/^(cancel_task|review_episode)$/, 'production-tasks', '制作任务'],
                [/^(create_redemption_batch|void_redemption|export_redemption)$/, 'billing-redemptions', '充值码批次'],
                [/^resolve_reconciliation$/, 'billing-reconciliation', '对账记录'],
                [/_issue$/, 'support-issues', '客服工单'],
                [/_price$/, 'billing-prices', '计量价格'],
                [/_storage$/, 'system-storage', '存储配置'],
                [/^(create|complete|download)_managed_file$/, 'system-files', '文件'],
            ]
            const target = targets.find(([pattern]) => pattern.test(row.action))
            return target ? [[target[1], target[2], row.subject_id]] : []
        },
    },
    'system-files': {
        ...config('asset_id','/system/files',['name','asset_id','purpose','state','size_bytes','task_id','created_at'],
            [select('purpose',filePurposes),states('pending','reserved','ready','canceled'),text('task_id'),text('storage_profile_id'),...time],
            ['asset_id','name','purpose','state','content_type','size_bytes','sha256','storage_profile_id','task_id','created_by','created_at']),
        create: {...create('上传文件',[field('file','file',{label:'本地文件'})],{},'文件存入当前默认的私有存储。上传授权和文件校验由文件服务处理。'),action:'upload-file'},
        actions: row => row.state === 'ready' ? [op('download','签发下载短链','download','/download',[],'下载链接有效期为 5 分钟。本次用途将写入操作审计。')] : [],
        related: row => [
            row.task_id && ['production-tasks','关联任务',row.task_id],
            row.storage_profile_id && ['system-storage','所属存储配置',row.storage_profile_id],
        ].filter(Boolean),
    },
    'system-storage': {
        ...config('storage_profile_id','/system/file-storage',['name','bucket','region','state','check_state','checked_at'],
            [text('name'),states('draft','default','historical')],['storage_profile_id','name','bucket','region','endpoint','path_style','state','check_state','checked_at','revision']),
        requireReason: false,
        create: {
            ...create('新建私有存储',storageFields,{path_style:false}),
            steps: [
                { title:'存储信息', fields:storageConnectionFields },
                { title:'访问凭证', fields:storageKeys, note:'凭证加密保存。保存后可测试连接并设为默认存储。' },
            ],
        },
        actions: row => available(
            row.state === 'draft' && state('edit','编辑草稿',storageFields.map(item=>item.type==='password'?{...item,optional:true}:item),
                '地址、桶或区域发生变化时请重新填写访问凭证。'),
            state('test','测试私有存储',[],'核验版本管理、读写校验和及匿名访问限制。'),
            row.check_state === 'healthy' && row.state !== 'default' && state('activate','设为默认存储',[],'新上传和新作业使用该配置。历史文件仍从原存储读取。'),
            row.state === 'default' && state('pause','暂停新文件入库',[],'暂停分配新文件，已有文件及已受理作业继续使用所属配置。',true),
            row.state !== 'draft' && state('rotate','轮换存储凭证',storageKeys,'新凭证验证通过后立即用于同一存储桶中的文件。'),
        ),
    },
}
