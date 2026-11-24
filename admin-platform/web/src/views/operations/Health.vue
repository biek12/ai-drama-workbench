<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { licensingRequest } from '@/apis/modules/licensing'
import { display, statusColors } from './catalog'

const router = useRouter()
const rows = ref([])
const loading = ref(false)
const error = ref('')
const columns = [
    {key:'name',title:'服务',dataIndex:'name'},
    {key:'state',title:'状态'},
    {key:'checked_at',title:'最近检查'},
    {key:'detail',title:'诊断与积压'},
]
async function load() {
    loading.value = true
    error.value = ''
    try {
        rows.value = await licensingRequest('/system/health')
    } catch (failure) {
        error.value = failure.message
    } finally {
        loading.value = false
    }
}
onMounted(load)
</script>

<template>
    <a-card title="服务健康">
        <template #extra><a-button :loading="loading" @click="load">重新检查</a-button></template>
        <a-alert v-if="error" type="error" show-icon :message="error" />
        <a-table v-else :columns="columns" :data-source="rows" row-key="name" :loading="loading" :pagination="false" :scroll="{ x: 'max-content' }">
            <template #bodyCell="{ column, record }">
                <a-tag v-if="column.key === 'state'" :color="statusColors[record.state]">{{ display(record.state,'state') }}</a-tag>
                <template v-if="column.key === 'checked_at'">{{ display(record.checked_at,'checked_at') }}</template>
                <a-space v-if="column.key === 'detail'" wrap>
                    <span v-if="typeof record.detail === 'string'">{{ record.detail }}</span>
                    <RouterLink v-if="record.name === '私有素材存储' && router.hasRoute('system-storage')" :to="{name:'system-storage'}">存储配置</RouterLink>
                    <template v-if="Array.isArray(record.detail)">
                        <span v-for="item in record.detail" :key="item.state">{{ display(item.state,'state') }} {{ item.total }}</span>
                        <span v-if="record.detail.length === 0">当前无积压</span>
                    </template>
                    <RouterLink v-if="record.name === 'AI 队列' && router.hasRoute('ai-jobs')" :to="{name:'ai-jobs'}">查看作业</RouterLink>
                    <RouterLink v-if="record.name === 'AI 队列' && router.hasRoute('billing-reconciliation')"
                        :to="{name:'billing-reconciliation',query:{state:'pending'}}">待对账记录</RouterLink>
                </a-space>
            </template>
        </a-table>
    </a-card>
</template>
