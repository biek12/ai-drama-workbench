<script setup>
import { ref, watch } from 'vue'
import { licensingRequest } from '@/apis/modules/licensing'
import { display } from './catalog'

const props = defineProps({
    providerId: { type: String, required: true },
    revision: { type: Number, required: true },
})
const currentPeriod = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 7)
const period = ref(currentPeriod)
const finance = ref()
const loading = ref(false)
const error = ref('')
const money = value => display(value, 'cost_micros')
const columns = [
    { title: '火山产品', dataIndex: 'name', key: 'name' },
    { title: '账单应付金额', dataIndex: 'payable_micros', key: 'payable_micros', align: 'right' },
]
let generation = 0

function errorText(code) {
    if (!code) return ''
    const messages = {
        billing_access_denied: '费用中心拒绝访问，请核对 Access Key 的费用查询权限。',
        billing_invalid_response: '费用中心返回的数据无法核实。',
        billing_unavailable: '暂时无法读取费用中心。',
    }
    return messages[code] ?? messages.billing_unavailable
}

async function load() {
    const request = ++generation
    const provider = encodeURIComponent(props.providerId)
    const query = { view: 'finance', ...(period.value ? { period: period.value } : {}) }
    loading.value = true
    finance.value = undefined
    error.value = ''
    try {
        const result = await licensingRequest('/ai/providers/' + provider, { query })
        if (request === generation) finance.value = result
    } catch (failure) {
        if (request === generation) error.value = failure.message
    } finally {
        if (request === generation) loading.value = false
    }
}

watch([() => props.providerId, () => props.revision, period], load, { immediate: true })
</script>

<template>
    <a-card size="small" title="火山引擎账户与账单">
        <template #extra>
            <a-space wrap>
                <input v-model="period" type="month" :max="currentPeriod" aria-label="费用中心账期" class="billing-period">
                <a-button size="small" :loading="loading" @click="load">刷新</a-button>
            </a-space>
        </template>
        <a-alert v-if="error" type="error" show-icon :message="error" />
        <a-spin v-else :spinning="loading">
            <a-empty v-if="finance?.configured === false" :image="null" description="尚未配置费用查询凭证" />
            <div v-else-if="finance?.configured" class="billing-information">
                <a-alert v-if="finance.balance_error" type="warning" show-icon :message="'账户余额 · ' + errorText(finance.balance_error)" />
                <a-space wrap size="large">
                    <a-statistic title="账户可用余额" :value="money(finance.balance?.available_micros)" />
                    <a-statistic title="账户现金余额" :value="money(finance.balance?.cash_micros)" />
                    <a-statistic title="账期应付合计" :value="money(finance.bill?.payable_micros)" />
                </a-space>
                <a-typography-text type="secondary">
                    {{ finance.balance?.account_id ? '火山账号 ' + finance.balance.account_id + ' · ' : '' }}
                    查询时间 {{ display(finance.checked_at, 'checked_at') }}。账单按该账号可见产品汇总。
                </a-typography-text>
                <a-alert v-if="finance.bill_error" type="warning" show-icon :message="'产品账单 · ' + errorText(finance.bill_error)" />
                <a-table v-else-if="finance.bill" :columns="columns" :data-source="finance.bill.products" row-key="product"
                    size="small" :pagination="{ pageSize: 10, hideOnSinglePage: true }">
                    <template #bodyCell="{ column, record }">
                        <span v-if="column.key === 'name'">{{ record.name || record.product }}</span>
                        <span v-else>{{ money(record.payable_micros) }}</span>
                    </template>
                    <template #emptyText>费用中心在此账期暂无产品账单</template>
                </a-table>
            </div>
        </a-spin>
    </a-card>
</template>

<style scoped>
.billing-information { display: grid; gap: 12px; }
.billing-period { background: none; color: inherit; border: 1px solid var(--ant-color-border, #d9d9d9); border-radius: 4px; padding: 2px 6px; }
</style>
