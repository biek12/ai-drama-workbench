<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { licensingRequest } from '@/apis/modules/licensing'
import { dateTime, quantity } from './catalog'

const props = defineProps({
    type: { type: String, required: true },
    endpoint: { type: String, required: true },
    record: Object,
    operation: Object,
})
const emit = defineEmits(['cancel', 'saved'])
const form = reactive({})
const plans = ref([])
const loading = ref(false)
const saving = ref(false)
const failure = ref('')
let originalKey = ''
let originalPayload = ''
let planGeneration = 0
const plan = computed(() => plans.value.find((item) => item.plan_version_id === form.plan_version_id))
const editing = computed(() => props.operation?.action === 'edit')
const showTerms = computed(() => editing.value || (props.type === 'license-plans' && props.operation?.action === 'create'))
const batch = computed(() => props.type === 'license-batches' && props.operation?.action === 'create')
const balanceGrant = computed(() => props.operation?.action === 'grant-balance')

watch(() => props.operation, async (operation) => {
    const current = ++planGeneration
    const terms = props.record?.terms
    failure.value = ''
    originalKey = ''
    originalPayload = ''
    Object.assign(form, {
        name: terms?.name || '',
        duration_days: terms?.duration_days ?? 30,
        device_limit: terms?.device_limit ?? 1,
        sale_price: terms?.sale_price_micros == null ? undefined : terms.sale_price_micros / 1000000,
        ai_balance: terms ? (terms.ai_balance_micros == null ? undefined : terms.ai_balance_micros / 1000000) : 0,
        plan_version_id: undefined,
        quantity: 10,
        activate_by: '',
        effective_at: '',
        grant_kind: 'batch_compensation',
        grant_scope: 'activated',
        grant_amount: undefined,
        validity_days: undefined,
        reason: '',
    })
    plans.value = []
    loading.value = false
    if (!operation || !batch.value) return
    loading.value = true
    try {
        let page = 1
        while (current === planGeneration) {
            const result = await licensingRequest('/billing/plans', { query: { issuable: 'true', limit: 100, page } })
            if (current !== planGeneration) return
            plans.value.push(...result.items)
            if (!result.items.length || plans.value.length >= result.total) break
            page++
        }
    } catch (error) {
        if (current === planGeneration) failure.value = error.message
    } finally {
        if (current === planGeneration) loading.value = false
    }
}, { immediate: true })

function iso(value) {
    return value ? new Date(value).toISOString() : null
}

async function submit() {
    if (!props.operation || saving.value) return
    const action = props.operation.action
    failure.value = ''
    saving.value = true
    try {
        if (batch.value) {
            if (!plan.value || !form.activate_by || !Number.isInteger(form.quantity) || form.quantity < 1 || form.quantity > 200) {
                throw new Error('请选择已生效套餐，填写 1 至 200 张及激活截止时间')
            }
            const input = { plan_version_id: form.plan_version_id, quantity: form.quantity, activate_by: iso(form.activate_by) }
            const serialized = JSON.stringify(input)
            if (serialized !== originalPayload) {
                originalPayload = serialized
                originalKey = crypto.randomUUID()
            }
            emit('saved', await licensingRequest(props.endpoint, { input, key: originalKey }))
            return
        }
        const terms = showTerms.value ? {
            name: form.name,
            duration_days: form.duration_days,
            device_limit: form.device_limit,
            sale_price_micros: form.sale_price == null ? undefined : Math.round(form.sale_price * 1000000),
            ai_balance_micros: form.ai_balance == null ? undefined : Math.round(form.ai_balance * 1000000),
        } : undefined
        if (terms && terms.ai_balance_micros == null) throw new Error('请填写每卡初始 AI 余额')
        if (action === 'create') {
            const serialized = JSON.stringify(terms)
            if (serialized !== originalPayload) {
                originalPayload = serialized
                originalKey = crypto.randomUUID()
            }
            emit('saved', await licensingRequest(props.endpoint, { input: terms, key: originalKey }))
            return
        }
        if (!form.reason.trim()) throw new Error('请填写操作原因')
        if (balanceGrant.value) {
            if (!(form.grant_amount > 0) || !Number.isInteger(form.validity_days)) {
                throw new Error('请填写每卡发放金额和有效天数')
            }
            const input = {
                kind: form.grant_kind,
                scope: form.grant_scope,
                amount_micros: Math.round(form.grant_amount * 1000000),
                validity_days: form.validity_days,
                reason: form.reason.trim(),
            }
            const serialized = JSON.stringify(input)
            if (serialized !== originalPayload) {
                originalPayload = serialized
                originalKey = crypto.randomUUID()
            }
            emit('saved', await licensingRequest(props.operation.path, { input, key: originalKey }))
            return
        }
        const input = {
            action,
            expected_revision: props.operation.revision,
            reason: form.reason.trim(),
            terms,
            effective_at: iso(form.effective_at),
        }
        if (action === 'request-unbind' && JSON.stringify(input) !== originalPayload) {
            originalPayload = JSON.stringify(input)
            originalKey = crypto.randomUUID()
        }
        emit('saved', await licensingRequest(props.operation.path, { input, key: originalKey }))
    } catch (error) {
        failure.value = error.message
    } finally {
        saving.value = false
    }
}
</script>

<template>
    <a-modal
        :open="!!operation"
        :z-index="1200"
        :title="operation?.title"
        :confirm-loading="saving"
        :ok-text="operation?.title"
        cancel-text="取消"
        :ok-button-props="{ disabled: loading, danger: operation?.danger }"
        :closable="!saving"
        :mask-closable="!saving"
        @ok="submit"
        @cancel="!saving && emit('cancel')">
        <a-alert v-if="failure" class="editor-alert" type="error" show-icon :message="failure" />
        <a-alert v-if="operation?.description" class="editor-alert" type="info" show-icon :message="operation.description" />
        <a-form :model="form" layout="vertical" :disabled="saving" @finish="submit">
            <template v-if="batch">
                <a-form-item label="已生效套餐版本" required>
                    <a-select v-model:value="form.plan_version_id" :loading="loading" placeholder="选择版本" show-search option-filter-prop="label"
                        :get-popup-container="(trigger) => trigger.parentElement"
                        :options="plans.map((item) => ({ label: item.terms.name + ' / ' + item.terms.version, value: item.plan_version_id }))" />
                </a-form-item>
                <a-alert v-if="!plans.length && !loading && !failure" class="editor-alert" type="warning" show-icon
                    message="请先在额度与套餐中创建并发布授权套餐。" />
                <a-form-item label="发码张数" required>
                    <a-input-number v-model:value="form.quantity" :min="1" :max="200" :precision="0" />
                </a-form-item>
                <a-form-item label="激活截止时间" required>
                    <a-input v-model:value="form.activate_by" type="datetime-local" />
                </a-form-item>
                <a-descriptions v-if="plan" title="发放规则预览" size="small" :column="1" bordered>
                    <a-descriptions-item label="授权期">自首次激活起 {{ plan.terms.duration_days }} 天</a-descriptions-item>
                    <a-descriptions-item label="每卡设备上限">{{ plan.terms.device_limit }} 台</a-descriptions-item>
                    <a-descriptions-item label="每卡售价">{{ quantity(plan.terms.sale_price_micros, 'cny_micros') }}</a-descriptions-item>
                    <a-descriptions-item label="每卡初始 AI 余额">{{ quantity(plan.terms.ai_balance_micros, 'cny_micros') }} · 随卡到期</a-descriptions-item>
                    <a-descriptions-item label="激活截止">{{ dateTime(form.activate_by) }}</a-descriptions-item>
                </a-descriptions>
            </template>
            <template v-if="showTerms">
                <a-form-item label="套餐名称" required><a-input v-model:value="form.name" :maxlength="60" /></a-form-item>
                <div class="terms">
                    <a-form-item label="激活后有效天数" required><a-input-number v-model:value="form.duration_days" :min="1" :max="3650" :precision="0" /></a-form-item>
                    <a-form-item label="每卡设备上限" required><a-input-number v-model:value="form.device_limit" :min="1" :max="10" :precision="0" /></a-form-item>
                    <a-form-item label="每卡售价（元）"><a-input-number v-model:value="form.sale_price" :min="0" :max="1000000" :precision="2" /></a-form-item>
                    <a-form-item label="每卡初始 AI 余额（元）" required extra="激活后到账，与卡密同时到期。"><a-input-number v-model:value="form.ai_balance" :min="0" :max="1000000" :precision="2" placeholder="请输入金额" /></a-form-item>
                </div>
            </template>
            <template v-if="balanceGrant">
                <a-form-item label="发放类型" required>
                    <a-radio-group v-model:value="form.grant_kind">
                        <a-radio value="batch_compensation">异常补偿</a-radio>
                        <a-radio value="batch_gift">运营赠金</a-radio>
                    </a-radio-group>
                </a-form-item>
                <a-form-item label="发放范围" required extra="已撤销或已到期的卡密不参与发放。">
                    <a-select v-model:value="form.grant_scope" :get-popup-container="trigger => trigger.parentElement" :options="[
                        { value: 'activated', label: '仅已激活且未到期的卡密' },
                        { value: 'including_unused', label: '同时覆盖仍可激活的卡密，首激时到账' },
                    ]" />
                </a-form-item>
                <div class="terms">
                    <a-form-item label="每卡发放金额（元）" required>
                        <a-input-number v-model:value="form.grant_amount" :min="0.01" :max="1000000" :precision="2" />
                    </a-form-item>
                    <a-form-item label="到账后有效天数" required extra="最晚与卡密同时到期。">
                        <a-input-number v-model:value="form.validity_days" :min="1" :max="3650" :precision="0" />
                    </a-form-item>
                </div>
            </template>
            <a-form-item v-if="operation?.action === 'publish'" label="生效时间（留空立即生效）">
                <a-input v-model:value="form.effective_at" type="datetime-local" />
            </a-form-item>
            <a-form-item v-if="operation && operation.action !== 'create'" label="操作原因" required>
                <a-textarea v-model:value="form.reason" :maxlength="500" :rows="3" show-count />
            </a-form-item>
        </a-form>
    </a-modal>
</template>

<style scoped>
.editor-alert { margin-bottom: 16px; }
.terms { display: grid; grid-template-columns: 1fr 1fr; gap: 0 12px; }
.terms :deep(.ant-input-number) { width: 100%; }
@media (max-width: 576px) {
    .terms { grid-template-columns: 1fr; }
}
</style>

