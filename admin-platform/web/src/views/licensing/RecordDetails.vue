<script setup>
import { computed, ref } from 'vue'
import { message } from 'ant-design-vue'
import { useRoute, useRouter } from 'vue-router'
import { licensingRequest } from '@/apis/modules/licensing'
import { dateTime, displayCell, quantity, rowView } from './catalog'

const props = defineProps({
    type: { type: String, required: true },
    detail: { type: Object, required: true },
    actions: { type: Array, required: true },
})
const emit = defineEmits(['operate', 'export', 'refresh'])
const router = useRouter()
const route = useRoute()
const ledgerLinks = { task_id: 'production-tasks', job_id: 'ai-jobs', case_id: 'billing-reconciliation', original_entry_id: 'license-ledger' }
const can = (permission) => props.actions.includes(permission) || props.actions.includes('*')
const record = computed(() => rowView(props.detail.request || props.detail.license || { ...props.detail, ...props.detail.hardware }))
const license = computed(() => props.detail.license)
const device = computed(() => props.detail.device)
const copying = ref(false)
const restoring = ref(false)
const restoreOpen = ref(false)
const originalCode = ref('')
const restoreError = ref('')
const auditId = computed(() => record.value.batch_id && props.type === 'license-batches' ? record.value.batch_id :
    record.value.plan_version_id && props.type === 'license-plans' ? record.value.plan_version_id : license.value?.license_id)

const fields = computed(() => {
    const lists = {
        'license-batches': [['batch_id', '批次编号'], ['plan_version', '套餐版本'], ['state', '状态'], ['quantity', '发码张数'],
            ['activated_count', '已激活'], ['activate_by', '激活截止'], ['duration_days', '授权天数'], ['device_limit', '每卡设备上限'],
            ['sale_price_micros', '每卡售价'], ['ai_balance_micros', '每卡初始 AI 余额'], ['created_at', '生成时间'], ['created_by', '生成者']],
        'license-cards': [['license_id', '授权编号'], ['masked_license', '卡密'], ['plan_version', '套餐版本'], ['state', '授权状态'],
            ['batch_id', '所属批次'], ['activate_by', '激活截止'], ['activated_at', '首激时间'], ['valid_until', '授权到期'], ['device_limit', '设备上限']],
        'license-devices': [['device_code', '设备码'], ['code_source', '设备码来源'], ['device_id', '绑定编号'], ['device_key_id', '公钥标识'],
            ['device_summary', '设备摘要'], ['license_id', '关联授权'], ['state', '状态'], ['bound_at', '绑定时间'],
            ['last_verified_at', '最近验证'], ['last_ip', '最近验证 IP'], ['ip_region', 'IP 地区'], ['unbound_at', '解绑时间']],
        'license-unbinds': [['unbind_request_id', '申请编号'], ['state', '审核状态'], ['reason', '申请原因'], ['created_at', '申请时间'],
            ['outcome', '审批意见'], ['reviewed_by', '审核人'], ['updated_at', '更新时间']],
        'license-plans': [['plan_version_id', '套餐版本编号'], ['plan_version', '套餐版本'], ['state', '状态'], ['effective_at', '生效时间'],
            ['duration_days', '授权天数'], ['device_limit', '设备上限'], ['sale_price_micros', '每卡售价'], ['ai_balance_micros', '每卡初始 AI 余额']],
        'license-ledger': [['entry_id', '流水编号'], ['license_id', '授权编号'], ['wallet_id', '钱包编号'], ['kind', '记账类型'],
            ['unit', '额度类型'], ['available_delta', '可用变动'], ['reserved_delta', '预占变动'], ['consumed_delta', '净使用变动'],
            ['source_id', '原业务编号'], ['plan_version', '套餐与计量版本'], ['task_id', '关联任务'], ['subtask_id', '关联分集'],
            ['job_id', 'AI 作业'], ['original_entry_id', '原流水'], ['balance_grant_id', '余额批次'], ['case_id', '对账记录'], ['created_at', '记账时间']],
        'license-events': [['event_id', '审计编号'], ['subject_id', '对象编号'], ['action', '操作'], ['actor', '操作者'], ['before', '变更前'],
            ['after', '变更后'], ['reason', '事由'], ['request_id', '请求编号'], ['created_at', '操作时间']],
    }
    return lists[props.type] || []
})

const exportStatus = computed(() => record.value.exported_at ? '已导出 · ' + dateTime(record.value.exported_at) :
    record.value.export_ready ? '可导出至 ' + dateTime(record.value.export_until) : '导出窗口已关闭')

function operate(action, title, description, danger = false) {
    emit('operate', { action, title, description, danger, revision: record.value.revision })
}

function secretPath() {
    return '/licenses/cards/' + encodeURIComponent(record.value.license_id) + '/secret'
}

async function copySecret() {
    if (copying.value) return
    if (!navigator.clipboard?.writeText) {
        message.error('当前页面无法访问剪贴板，请使用 HTTPS 或本机地址打开后台')
        return
    }
    copying.value = true
    try {
        const { license_key } = await licensingRequest(secretPath(), { input: {} })
        try {
            await navigator.clipboard.writeText(license_key)
            message.success('卡密已复制到剪贴板')
        } catch {
            message.error('剪贴板写入失败，请保持后台窗口聚焦后重试')
        }
    } catch (error) {
        message.error(error.message)
    } finally {
        copying.value = false
    }
}

function closeRestore() {
    restoreOpen.value = false
    originalCode.value = ''
    restoreError.value = ''
}

async function restoreSecret() {
    if (restoring.value || !originalCode.value.trim()) return
    restoring.value = true
    restoreError.value = ''
    try {
        await licensingRequest(secretPath() + '/restore', { input: { license_key: originalCode.value.trim() } })
        closeRestore()
        emit('refresh')
        message.success('已加密保存，可在详情中复制卡密')
    } catch (error) {
        restoreError.value = error.message
    } finally {
        restoring.value = false
    }
}
</script>

<template>
    <a-space direction="vertical" size="large" class="licensing-details">
        <a-descriptions size="small" bordered :column="1">
            <a-descriptions-item v-for="[key, label] in fields" :key="key" :label="label">
                <RouterLink v-if="key === 'license_id' && type !== 'license-cards' && record[key] && router.hasRoute('license-cards')"
                    :to="{ name: 'license-cards', params: { recordId: record[key] } }">{{ record[key] }}</RouterLink>
                <RouterLink v-else-if="key === 'batch_id' && type === 'license-cards' && router.hasRoute('license-batches')"
                    :to="{ name: 'license-batches', params: { recordId: record[key] } }">{{ record[key] }}</RouterLink>
                <RouterLink v-else-if="type === 'license-ledger' && ledgerLinks[key] && record[key] && router.hasRoute(ledgerLinks[key])"
                    :to="{ name: ledgerLinks[key], params: { recordId: record[key] }, query: key === 'original_entry_id' ? route.query : { from: route.fullPath } }">{{ record[key] }}</RouterLink>
                <a-space v-else-if="key === 'masked_license'" wrap>
                    <span>{{ record.masked_license }}</span>
                    <a-button v-if="can('copy-secret') && detail.copy_available" type="link" size="small" :loading="copying" @click="copySecret">
                        复制卡密
                    </a-button>
                    <a-button v-else-if="can('copy-secret')" type="link" size="small" @click="restoreOpen = true">补录原始卡密</a-button>
                </a-space>
                <span v-else>{{ displayCell(key, record) || '—' }}</span>
            </a-descriptions-item>
            <a-descriptions-item v-if="type === 'license-batches'" label="一次性导出">{{ exportStatus }}</a-descriptions-item>
        </a-descriptions>

        <template v-if="type === 'license-batches'">
            <a-space wrap>
                <a-button v-if="router.hasRoute('license-cards')" @click="router.push({ name: 'license-cards', query: { batch_id: record.batch_id } })">查看批内卡密</a-button>
                <a-button v-if="record.export_ready && can('export')" type="primary" @click="emit('export')">导出卡密 CSV</a-button>
                <a-button v-if="can('grant-balance')" @click="operate('grant-balance', '发放赠金或补偿', '额度将单独记入卡密的钱包流水。')">
                    发放赠金或补偿
                </a-button>
                <a-button v-if="can('change-state')" :danger="!record.frozen" @click="operate(record.frozen ? 'restore' : 'freeze',
                    record.frozen ? '恢复批次' : '冻结批次',
                    record.frozen ? '恢复后仍按各卡密的状态和有效期判断是否可用。' : '本批共 ' + record.quantity + ' 张，已激活 ' + record.activated_count + ' 张。冻结后暂停该批次的新激活，已激活客户端将进入查询模式。', !record.frozen)">
                    {{ record.frozen ? '恢复批次' : '冻结批次' }}
                </a-button>
            </a-space>
            <a-card v-if="detail.balance_grants?.length" size="small" title="赠金与补偿记录">
                <a-list :data-source="detail.balance_grants" :pagination="{ pageSize: 5, hideOnSinglePage: true }">
                    <template #renderItem="{ item }">
                        <a-list-item>
                            <a-list-item-meta>
                                <template #title>{{ displayCell('kind', item) }} · 每卡 {{ quantity(item.amount_micros, 'cny_micros') }} · {{ item.validity_days }} 天</template>
                                <template #description>
                                    <div>已到账 {{ item.credited_count }} 张 · 待激活 {{ item.pending_count }} 张<span v-if="item.skipped_count"> · 未发放 {{ item.skipped_count }} 张</span></div>
                                    <div>{{ item.scope === 'activated' ? '仅已激活卡密' : '含待激活卡密' }} · {{ dateTime(item.created_at) }} · {{ item.created_by }}</div>
                                    <div>{{ item.reason }}</div>
                                </template>
                            </a-list-item-meta>
                        </a-list-item>
                    </template>
                </a-list>
            </a-card>
        </template>
        <template v-if="type === 'license-cards'">
            <a-alert v-if="record.batch_frozen" show-icon type="warning" message="所属批次已冻结，卡密受批次状态限制。" />
            <a-space wrap v-if="can('change-state') && !record.revoked">
                <a-button :danger="!record.frozen" @click="operate(record.frozen ? 'restore' : 'freeze',
                    record.frozen ? '恢复卡密' : '冻结卡密', record.frozen ? '恢复后按批次状态和有效期判断是否可用。' : '冻结后该卡密暂停激活和授权使用，客户端仍可查询额度。', !record.frozen)">
                    {{ record.frozen ? '恢复卡密' : '冻结卡密' }}
                </a-button>
                <a-button danger @click="operate('revoke', '撤销卡密', '撤销后该卡密和所有设备会话失效，且无法恢复。', true)">撤销卡密</a-button>
            </a-space>
            <a-card size="small" title="AI 余额">
                <template #extra>
                    <RouterLink v-if="router.hasRoute('license-ledger')" :to="{ name: 'license-ledger', query: { license_id: record.license_id } }">查看账本</RouterLink>
                </template>
                <a-list :data-source="detail.wallets" :locale="{ emptyText: '卡密激活后创建 AI 余额账户' }">
                    <template #renderItem="{ item }">
                        <a-list-item>
                            <a-list-item-meta :title="displayCell('unit', item)"
                                :description="'可用 ' + quantity(item.available, item.unit) + ' · 预占 ' + quantity(item.reserved, item.unit) + ' · 净扣费 ' + quantity(item.consumed_net, item.unit)" />
                        </a-list-item>
                    </template>
                </a-list>
                <a-list v-if="detail.wallets?.[0]?.grants?.length" size="small" :data-source="detail.wallets[0].grants">
                    <template #renderItem="{ item }">
                        <a-list-item>
                            <a-list-item-meta :title="displayCell('kind', item)" :description="'有效至 ' + dateTime(item.expires_at)" />
                            {{ quantity(item.available, 'cny_micros') }}
                        </a-list-item>
                    </template>
                </a-list>
            </a-card>
            <a-card size="small" title="绑定设备">
                <a-list :data-source="detail.devices" :locale="{ emptyText: '暂无绑定设备' }">
                    <template #renderItem="{ item }">
                        <a-list-item>
                            <a-list-item-meta :description="displayCell('state', item) + ' · ' + (item.device_code || item.device_key_id)">
                                <template #title>
                                    <RouterLink v-if="router.hasRoute('license-devices')" :to="{ name: 'license-devices', params: { recordId: item.device_id } }">{{ item.device_summary }}</RouterLink>
                                    <span v-else>{{ item.device_summary }}</span>
                                </template>
                            </a-list-item-meta>
                        </a-list-item>
                    </template>
                </a-list>
            </a-card>
        </template>
        <template v-if="type === 'license-devices'">
            <a-descriptions title="主板信息" size="small" bordered :column="1">
                <a-descriptions-item label="制造商">{{ record.board_manufacturer || '—' }}</a-descriptions-item>
                <a-descriptions-item label="型号">{{ record.board_model || '—' }}</a-descriptions-item>
                <a-descriptions-item label="版本">{{ record.board_version || '—' }}</a-descriptions-item>
            </a-descriptions>
            <a-descriptions title="系统信息" size="small" bordered :column="1">
                <a-descriptions-item label="CPU">{{ detail.system?.cpu_model || '—' }}</a-descriptions-item>
                <a-descriptions-item label="逻辑处理器">{{ detail.system?.logical_processors || '—' }}</a-descriptions-item>
                <a-descriptions-item label="内存">{{ detail.system?.memory_bytes ? (detail.system.memory_bytes / 1024 ** 3).toFixed(1) + ' GiB' : '—' }}</a-descriptions-item>
                <a-descriptions-item label="显卡">{{ detail.system?.gpu_models?.join('、') || '—' }}</a-descriptions-item>
                <a-descriptions-item label="系统版本">{{ detail.system?.os_version || '—' }}</a-descriptions-item>
                <a-descriptions-item label="架构">{{ detail.system?.architecture || '—' }}</a-descriptions-item>
            </a-descriptions>
            <a-alert v-if="!record.device_code && record.state === 'bound'" type="info" show-icon
                message="更新后的桌面端恢复授权后会补充可读取的主板信息。" />
            <a-space wrap>
                <RouterLink v-if="router.hasRoute('license-unbinds')" :to="{ name: 'license-unbinds', query: { device_id: record.device_id } }">
                    查看该设备的解绑申请
                </RouterLink>
                <a-button v-if="record.state === 'bound' && can('request-unbind')"
                    @click="operate('request-unbind', '代提交解绑申请', '核实卡密持有人身份和事由后提交。审批通过后释放该设备名额。')">
                    代提交解绑申请
                </a-button>
            </a-space>
        </template>
        <template v-if="type === 'license-unbinds'">
            <a-descriptions bordered size="small" :column="1">
                <a-descriptions-item label="关联卡密">
                    <RouterLink v-if="router.hasRoute('license-cards')" :to="{ name: 'license-cards', params: { recordId: license.license_id } }">{{ license.masked_license }}</RouterLink>
                    <span v-else>{{ license.masked_license }}</span>
                    · {{ displayCell('state', license) }}
                </a-descriptions-item>
                <a-descriptions-item label="申请设备">
                    <RouterLink v-if="router.hasRoute('license-devices')" :to="{ name: 'license-devices', params: { recordId: device.device_id } }">{{ device.device_summary }}</RouterLink>
                    <span v-else>{{ device.device_summary }}</span>
                    · {{ displayCell('state', device) }}
                </a-descriptions-item>
                <a-descriptions-item label="设备规则">{{ detail.rule_summary }}，每卡最多 {{ license.device_limit }} 台。</a-descriptions-item>
                <a-descriptions-item v-if="record.state === 'approved'" label="解绑结果">{{ detail.applied ? '绑定已解除' : '绑定待更新' }}</a-descriptions-item>
            </a-descriptions>
            <a-space v-if="record.state === 'pending' && can('review')">
                <a-button type="primary" @click="operate('approve', '通过解绑', detail.effect_summary)">通过解绑</a-button>
                <a-button danger @click="operate('reject', '拒绝解绑', '该设备继续保留当前绑定。', true)">拒绝解绑</a-button>
            </a-space>
        </template>
        <a-space v-if="type === 'license-plans' && can('change-state')" wrap>
            <a-button v-if="record.state === 'draft'" @click="operate('edit', '修改草稿')">修改草稿</a-button>
            <a-button v-if="['published', 'scheduled'].includes(record.state)" type="primary"
                @click="operate('edit', '修改套餐', '保存后生成新版并替换当前发码版本。已有批次中的卡密继续按发卡时的权益激活和使用。')">修改套餐</a-button>
            <a-button v-if="record.state === 'draft'" type="primary" @click="operate('publish', '发布套餐', '生效后可在发码时选用这个版本。')">发布套餐</a-button>
            <a-button v-if="['published', 'scheduled'].includes(record.state)" danger @click="operate('retire', '停用套餐', '停用后此版本不能用于发新卡；此前生成的卡密继续沿用批次规则。', true)">停用套餐</a-button>
        </a-space>
        <RouterLink v-if="auditId && router.hasRoute('license-events')" :to="{ name: 'license-events', query: { subject_id: auditId } }">查看变更记录</RouterLink>
    </a-space>
    <a-modal v-if="type === 'license-cards'" v-model:open="restoreOpen" :z-index="1200" title="补录原始卡密"
        ok-text="验证并保存" cancel-text="取消" :confirm-loading="restoring" :ok-button-props="{ disabled: !originalCode.trim() }"
        :closable="!restoring" :mask-closable="!restoring" @cancel="closeRestore" @ok="restoreSecret">
        <p>从原始发卡 CSV 中复制此卡的完整卡密，验证通过后加密保存。</p>
        <a-alert v-if="restoreError" type="error" show-icon :message="restoreError" />
        <a-input-password v-model:value="originalCode" aria-label="原始卡密" placeholder="粘贴原始完整卡密"
            :visibility-toggle="false" :maxlength="100" :disabled="restoring" autocomplete="off" @press-enter="restoreSecret" />
    </a-modal>
</template>

<style scoped>
.licensing-details { width: 100%; overflow-wrap: anywhere; }
</style>

