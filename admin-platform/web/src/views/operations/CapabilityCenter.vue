<script setup>
import { computed, onMounted, ref } from 'vue'
import { message, theme } from 'ant-design-vue'
import { SettingOutlined } from '@ant-design/icons-vue'
import { useRoute, useRouter } from 'vue-router'
import { licensingRequest } from '@/apis/modules/licensing'
import { useResponsive } from '@/hooks'
import { display, terms } from './catalog'

const route = useRoute()
const router = useRouter()
const { isPhone } = useResponsive()
const { token } = theme.useToken()
const groups = [
    { name: '文本与分析', capabilities: ['title', 'synopsis', 'asset_polish', 'storyboard', 'drama_analysis'] },
    { name: '生成', capabilities: ['image_generation', 'video_generation', 'poster', 'image_effects'] },
    { name: '媒体处理', capabilities: ['erase', 'speech_to_text', 'subtitle_detect', 'vocal_separation', 'image_subtitle_erase'] },
]
const modelStates = {
    ready: { title: '可用', color: 'green' },
    provider_disabled: { title: '供应商已停用' },
    provider_unhealthy: { title: '连接待检查', color: 'orange' },
    configuration_missing: { title: '缺少连接配置', color: 'orange' },
    cost_unavailable: { title: '缺少生效成本', color: 'orange' },
    cost_blocked: { title: '模型成本已暂停', color: 'orange' },
    model_removed: { title: '模型已移除', color: 'red' },
}
const inputModes = {
    text: '文本',
    reference: '参考图',
    storyboard: '文本 / 关键帧',
    text_or_reference: '文本 / 参考图',
}
const rows = ref([])
const loading = ref(false)
const error = ref('')
const editing = ref()
const selected = ref([])
const reason = ref('')
const saving = ref(false)
const saveError = ref('')
let pendingSave

const canConfigure = computed(() => (route.meta.actions ?? []).some(action => action === 'configure' || action === '*'))
const sections = computed(() => {
    const known = new Set(groups.flatMap(group => group.capabilities))
    return [...groups.map(group => ({ ...group, cards: rows.value.filter(row => group.capabilities.includes(row.capability)) })),
        { name: '其他', cards: rows.value.filter(row => !known.has(row.capability)) }].filter(group => group.cards.length)
})
const visibleModels = (item) => item.models.filter(model => model.assigned)
const readyCount = (item) => item.models.filter(model => model.assigned && model.state === 'ready').length
const routeKey = ({ provider_id, model, version }) => JSON.stringify([provider_id, model, version])
const modelState = (model) => modelStates[model.state] ?? { title: model.state }
const isSelected = (model) => selected.value.includes(routeKey(model))
const cardName = (item) => terms[item.capability] ?? item.capability
const surfaceStyle = computed(() => ({ '--capability-divider': token.value.colorBorderSecondary, '--capability-secondary': token.value.colorTextSecondary }))

async function load() {
    if (loading.value) return
    loading.value = true
    error.value = ''
    try {
        const result = await licensingRequest('/ai/capabilities')
        rows.value = result.items
    } catch (failure) {
        error.value = failure.message
    } finally {
        loading.value = false
    }
}

function open(item) {
    editing.value = item
    selected.value = visibleModels(item).map(routeKey)
    reason.value = ''
    saveError.value = ''
    pendingSave = undefined
}

function close() {
    if (!saving.value) editing.value = undefined
}

function toggle(model, checked) {
    const key = routeKey(model)
    selected.value = checked ? [...selected.value, key] : selected.value.filter(item => item !== key)
}

async function save() {
    const item = editing.value
    if (!item || !selected.value.length || !reason.value.trim() || saving.value) return
    const input = {
        expected_revision: item.revision,
        reason: reason.value.trim(),
        routes: item.models.filter(isSelected).map(({ provider_id, model, version }) => ({ provider_id, model, version })),
    }
    const signature = JSON.stringify(input)
    if (pendingSave?.signature !== signature) pendingSave = { signature, key: crypto.randomUUID() }
    saving.value = true
    saveError.value = ''
    try {
        await licensingRequest('/ai/capabilities/' + item.capability + '/routes', { input, key: pendingSave.key })
        editing.value = undefined
        void message.success('能力路由已保存')
        await load()
    } catch (failure) {
        saveError.value = failure.message
    } finally {
        saving.value = false
    }
}

onMounted(load)
</script>

<template>
    <main class="capability-center" :style="surfaceStyle">
        <header class="page-heading">
            <div>
                <h1>能力中心</h1>
                <p>查看每项能力的供应商模型，或手动指定参与派单的模型。</p>
            </div>
            <a-button :loading="loading" @click="load">刷新</a-button>
        </header>
        <a-alert v-if="error" type="error" show-icon :message="error" />
        <a-spin :spinning="loading">
            <section v-for="section in sections" :key="section.name" class="capability-section" :aria-label="section.name">
                <h2>{{ section.name }}</h2>
                <div class="capability-grid">
                    <a-card v-for="item in section.cards" :key="item.capability" size="small" class="capability-card">
                        <template #title><h3>{{ cardName(item) }}</h3></template>
                        <template v-if="canConfigure" #extra>
                            <a-button type="link" :aria-label="'配置' + cardName(item)" @click="open(item)">
                                <template #icon><SettingOutlined /></template>配置
                            </a-button>
                        </template>
                        <div class="card-status">
                            <a-tag :color="item.mode === 'manual' ? 'blue' : undefined">{{ item.mode === 'manual' ? '手动指定' : '自动接入' }}</a-tag>
                            <span>{{ readyCount(item) ? `${readyCount(item)} 个可用模型` : '暂无可用模型' }}</span>
                        </div>
                        <p v-if="!visibleModels(item).length" class="secondary empty-routes">暂无已启用的供应商模型</p>
                        <ul v-else class="routes">
                            <li v-for="model in visibleModels(item)" :key="routeKey(model)" class="route-line">
                                <div class="model-details">
                                    <RouterLink v-if="model.provider_name && router.hasRoute('ai-providers')"
                                        :to="{ name: 'ai-providers', params: { recordId: model.provider_id }, query: { from: route.fullPath } }">{{ model.provider_name }}</RouterLink>
                                    <strong v-else>{{ model.provider_name || '供应商已移除' }}</strong>
                                    <div class="secondary model-id">{{ model.model }} · {{ model.version }}</div>
                                </div>
                                <a-tag :color="modelState(model).color">{{ modelState(model).title }}</a-tag>
                            </li>
                        </ul>
                    </a-card>
                </div>
            </section>
        </a-spin>

        <a-drawer :open="Boolean(editing)" :title="editing && '配置' + cardName(editing)" :width="isPhone ? '100%' : 560" :root-style="surfaceStyle"
            :mask-closable="!saving" :keyboard="!saving" :closable="!saving" @close="close">
            <template v-if="editing">
                <a-alert type="info" show-icon message="保存后采用手动指定，只在所选模型中派单。供应商新增模型时，需要在这里手动加入。" />
                <h3 class="form-heading">参与派单的供应商模型</h3>
                <p v-if="!editing.models.length" class="secondary">请先在供应商页添加支持此能力的模型。</p>
                <ul v-else class="routes form-models">
                    <li v-for="model in editing.models" :key="routeKey(model)" class="route-line">
                        <a-checkbox :checked="isSelected(model)" :disabled="saving"
                            @change="toggle(model, $event.target.checked)">
                            <strong>{{ model.provider_name || '供应商已移除' }}</strong>
                            <span class="secondary model-id">{{ model.model }} · {{ model.version }}</span>
                            <span v-if="model.execution_adapter" class="secondary model-id">{{ display(model.execution_adapter, 'execution_adapter') }}<template v-if="inputModes[model.input_mode]"> · {{ inputModes[model.input_mode] }}</template></span>
                        </a-checkbox>
                        <a-tag :color="modelState(model).color">{{ modelState(model).title }}</a-tag>
                    </li>
                </ul>
                <a-form layout="vertical">
                    <a-form-item label="配置原因" required>
                        <a-textarea v-model:value="reason" aria-label="配置原因" :maxlength="500" :rows="3" :disabled="saving" />
                    </a-form-item>
                </a-form>
                <a-alert v-if="saveError" type="error" show-icon :message="saveError" />
            </template>
            <template #footer>
                <div class="drawer-actions">
                    <a-button :disabled="saving" @click="close">取消</a-button>
                    <a-button type="primary" :loading="saving" :disabled="!selected.length || !reason.trim()" @click="save">保存手动配置</a-button>
                </div>
            </template>
        </a-drawer>
    </main>
</template>

<style scoped>
.capability-center { padding: 20px 24px 28px; }
.page-heading, .route-line, .drawer-actions { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.page-heading { align-items: center; margin-bottom: 24px; }
.page-heading h1 { margin: 0 0 4px; font-size: 22px; font-weight: 650; }
.page-heading p, .secondary, .card-status { color: var(--capability-secondary); }
.page-heading p { margin: 0; }
.capability-section + .capability-section { margin-top: 24px; }
.capability-section h2 { margin: 0 0 10px; font-size: 15px; }
.capability-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 12px; }
.capability-card h3 { margin: 0; font-size: 14px; }
.capability-card :deep(.ant-card-head) { min-height: 45px; }
.capability-card :deep(.ant-card-extra .ant-btn) { padding-inline: 0; }
.card-status { display: flex; align-items: center; gap: 2px; font-size: 12px; }
.empty-routes { margin: 14px 0 2px; }
.routes { list-style: none; margin: 12px 0 0; padding: 0; }
.route-line { padding: 8px 0; border-top: 1px solid var(--capability-divider); }
.route-line .ant-tag { margin-inline-end: 0; }
.route-line:last-child { padding-bottom: 0; }
.model-details { min-width: 0; }
.model-id { display: block; margin-top: 2px; font-size: 12px; overflow-wrap: anywhere; }
.form-heading { margin: 20px 0 0; font-size: 14px; }
.form-models { margin: 8px 0 20px; }
.drawer-actions { justify-content: flex-end; }
@media (max-width: 600px) { .capability-center { padding: 14px; } }
</style>
