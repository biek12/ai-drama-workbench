<script setup lang="ts">
import { PlusOutlined, UserOutlined } from '@ant-design/icons-vue'
import { App, Drawer as ADrawer, Image as AImage, Segmented as ASegmented } from 'ant-design-vue'
import { computed, onMounted, ref } from 'vue'
import { assetBindingKey, assetKinds, assetRoleKey } from '../../../../shared/personal-assets'
import type { AssetBindingChange, AssetDetail, PersonalAsset, ProjectAssetBinding } from '../../../../shared/personal-assets'
import { assetRequest } from '../../api/personal-assets'
import { errorMessage } from '../../api/settings'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'

const props = defineProps<{ dramaId: string }>()
const { message, modal } = App.useApp()
const references = ref<ProjectAssetBinding[]>([])
const library = ref<PersonalAsset[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const open = ref(false)
const role = ref('')
const keyword = ref('')
const kind = ref<ProjectAssetBinding['kind']>('person')
const picked = ref<PersonalAsset>()
const replacing = ref<ProjectAssetBinding>()
const lockedRole = ref(false)
const inspected = ref<ProjectAssetBinding>()
const detail = ref<AssetDetail>()
const detailLoading = ref(false)
const detailError = ref('')
const promoting = ref(false)
let loadVersion = 0
let detailVersion = 0
const options = (['person', 'scene', 'prop', 'costume'] as const).map((value) => ({ value, label: assetKinds[value].label }))
const candidates = computed(() => library.value.filter((asset) => asset.kind === kind.value && asset.reviewed &&
  (!asset.projectId || asset.projectId === props.dramaId) &&
  (!asset.roleName || !lockedRole.value || assetRoleKey(asset.roleName) === assetRoleKey(role.value)) &&
  (asset.name + ' ' + asset.description).toLowerCase().includes(keyword.value.trim().toLowerCase())))
const canSave = computed(() => !!picked.value && (picked.value.kind !== 'person' || !!(picked.value.roleName || role.value.trim())))
const selectedRole = computed(() => picked.value?.roleName || role.value)
const libraryLink = computed(() => ({ name: RouteName.personalAssets, query: { drama: props.dramaId, role: role.value.trim() || undefined } }))
const generated = computed(() => library.value.flatMap((asset): ProjectAssetBinding[] =>
  asset.projectId === props.dramaId && asset.originalSource && asset.kind !== 'face' && asset.reviewed
    ? [{ dramaId: props.dramaId, asset: { id: asset.id, version: asset.version }, kind: asset.kind, name: asset.name, cover: asset.cover,
        roleName: asset.roleName, projectSource: asset.projectSource }] : []))

async function load() {
  const version = ++loadVersion
  loading.value = true
  error.value = ''
  try {
    const [bindings, data] = await Promise.all([
      assetRequest('controller/assets/bindings', { dramaId: props.dramaId }), assetRequest('controller/assets/list', null),
    ])
    if (version === loadVersion) {
      references.value = bindings
      library.value = data.assets
    }
  } catch (cause) { if (version === loadVersion) error.value = errorMessage(cause) }
  finally { if (version === loadVersion) loading.value = false }
}

function openPicker(roleName = '', binding?: ProjectAssetBinding) {
  role.value = binding?.roleName ?? roleName
  lockedRole.value = !!role.value
  replacing.value = binding
  keyword.value = ''
  picked.value = undefined
  kind.value = binding?.kind ?? 'person'
  open.value = true
  void load()
}

function pick(asset: PersonalAsset) {
  const previousName = picked.value?.roleName ?? picked.value?.name
  picked.value = asset
  if (asset.kind === 'person' && !lockedRole.value && (!role.value.trim() || role.value === previousName)) role.value = asset.roleName ?? asset.name
}

function changeKind() {
  picked.value = undefined
  keyword.value = ''
}

const latest = (binding: ProjectAssetBinding) => library.value.find((asset) => asset.id === binding.asset.id && asset.reviewed && asset.version > binding.asset.version)
const assetLink = (binding: ProjectAssetBinding) => ({ name: RouteName.personalAssets,
  query: { drama: props.dramaId, asset: binding.asset.id, version: String(binding.asset.version) } })

async function inspectAsset(binding: ProjectAssetBinding) {
  const version = ++detailVersion
  inspected.value = binding
  detail.value = undefined
  detailError.value = ''
  detailLoading.value = true
  try {
    const asset = await assetRequest('controller/assets/read', binding.asset)
    if (version === detailVersion) detail.value = asset
  } catch (cause) {
    if (version === detailVersion) detailError.value = errorMessage(cause)
  } finally {
    if (version === detailVersion) detailLoading.value = false
  }
}

function closeDetails() {
  ++detailVersion
  inspected.value = undefined
}

function promote() {
  const asset = detail.value
  if (!asset) return
  modal.confirm({ title: '提升为通用资产？', content: '将为素材资产库创建一份可供其他剧目选用的副本。', okText: '提升为通用资产', cancelText: '取消',
    async onOk() {
      promoting.value = true
      try {
        await assetRequest('controller/assets/promote', { id: asset.id, version: asset.version })
        await load()
        void message.success('已保存通用素材')
      } catch (cause) { void message.error(errorMessage(cause)) }
      finally { promoting.value = false }
    } })
}

async function save(input: AssetBindingChange) {
  if (saving.value) return
  saving.value = true
  try {
    await assetRequest('controller/assets/bind', input)
    open.value = false
    await load()
    void message.success('已更新本剧资产')
  } catch (cause) {
    await load()
    void message.error(errorMessage(cause))
  } finally { saving.value = false }
}

function confirmSelection() {
  const asset = picked.value
  if (!asset || !canSave.value || asset.kind === 'face') return
  const input: AssetBindingChange = { id: asset.id, version: asset.version, dramaId: props.dramaId,
    roleName: asset.kind === 'person' ? selectedRole.value.trim() : undefined }
  const key = assetBindingKey({ dramaId: input.dramaId, kind: asset.kind, name: asset.name, roleName: input.roleName, asset: input,
    projectSource: asset.projectSource })
  const current = replacing.value ?? references.value.find((binding) => assetBindingKey(binding) === key)
  if (current && (current.asset.id !== asset.id || current.asset.version !== asset.version)) {
    confirmReplacement(current, asset, input)
  } else void save(input)
}

function confirmReplacement(binding: ProjectAssetBinding, next: PersonalAsset, input: AssetBindingChange) {
  modal.confirm({ title: '替换本剧资产？', content: `${binding.name} v${binding.asset.version} → ${next.name} v${next.version}`,
    okText: '确认替换', cancelText: '取消', onOk: () => save({ ...input, replaces: binding.asset }) })
}

function upgrade(binding: ProjectAssetBinding) {
  const next = latest(binding)
  if (next) confirmReplacement(binding, next, { id: next.id, version: next.version, dramaId: props.dramaId, roleName: binding.roleName })
}

function remove(binding: ProjectAssetBinding) {
  modal.confirm({ title: '移除本剧资产引用？', content: binding.roleName ?? binding.name, okText: '移除引用', cancelText: '取消',
    async onOk() {
      try {
        const removed = await assetRequest('controller/assets/unbind', binding)
        await load()
        if (!removed) throw new Error('引用已有变化，已刷新本剧资产')
        void message.success('已移除本剧引用')
      } catch (cause) { void message.error(errorMessage(cause)) }
    } })
}

onMounted(() => void load())
defineExpose({ openPicker, load })
</script>

<template>
  <section class="project-assets" aria-labelledby="project-assets-heading">
    <div class="project-assets-line">
      <h3 id="project-assets-heading">本剧引用的资产</h3>
      <a-button type="primary" @click="openPicker()"><PlusOutlined aria-hidden="true" /> 从资产库选用</a-button>
    </div>
    <a-alert v-if="error" type="warning" show-icon :message="error">
      <template #action><a-button size="small" @click="load">重试</a-button></template>
    </a-alert>
    <a-spin :spinning="loading">
      <a-empty v-if="!references.length && !loading" description="本剧还未选用资产" :image-style="{ height: '38px' }" />
      <div v-for="binding in references" :key="assetBindingKey(binding)" class="project-assets-row">
        <div class="project-assets-subject">
          <img v-if="binding.cover" :src="binding.cover" alt="" />
          <span v-else class="project-assets-placeholder"><UserOutlined aria-hidden="true" /></span>
          <div><strong>{{ binding.roleName ?? binding.name }}</strong><p>{{ assetKinds[binding.kind].label }} · {{ binding.name }} · v{{ binding.asset.version }}</p></div>
        </div>
        <a-space wrap>
          <a-button size="small" @click="inspectAsset(binding)">查看素材</a-button>
          <a-button v-if="latest(binding)" size="small" :disabled="saving" @click="upgrade(binding)">更新到 v{{ latest(binding)?.version }}</a-button>
          <a-button v-if="binding.kind === 'person'" size="small" :disabled="saving" @click="openPicker('', binding)">更换角色素材</a-button>
          <a-button type="text" size="small" danger :disabled="saving" @click="remove(binding)">移除</a-button>
        </a-space>
      </div>
    </a-spin>
    <h3>本剧生成的素材</h3>
    <a-spin :spinning="loading">
      <a-empty v-if="!generated.length && !loading" description="生成结果确认入库后会显示在这里" :image-style="{ height: '38px' }" />
      <div v-for="binding in generated" :key="binding.asset.id" class="project-assets-row">
        <div class="project-assets-subject">
          <img v-if="binding.cover" :src="binding.cover" alt="" />
          <div><strong>{{ binding.name }}</strong><p>{{ assetKinds[binding.kind].label }} · v{{ binding.asset.version }}</p></div>
        </div>
        <a-button size="small" @click="inspectAsset(binding)">查看素材</a-button>
      </div>
    </a-spin>
  </section>

  <a-drawer :open="!!inspected" :title="inspected?.name" width="min(520px, 100%)" @close="closeDetails">
    <template #extra>
      <a-space wrap>
        <a-button v-if="detail?.projectId === dramaId && detail.reviewed" size="small" :loading="promoting" @click="promote">提升为通用资产</a-button>
        <RouteButton v-if="inspected" type="link" size="small" :to="assetLink(inspected)">打开资产库</RouteButton>
      </a-space>
    </template>
    <a-spin :spinning="detailLoading">
      <a-alert v-if="detailError && inspected" show-icon type="error" :message="detailError">
        <template #action><a-button size="small" @click="inspectAsset(inspected)">重试</a-button></template>
      </a-alert>
      <template v-if="detail">
        <a-descriptions :column="1" size="small">
          <a-descriptions-item label="类型">{{ assetKinds[detail.kind].label }}</a-descriptions-item>
          <a-descriptions-item label="版本">v{{ detail.version }} · {{ detail.reviewed ? '已核对' : '待核对' }}</a-descriptions-item>
          <a-descriptions-item v-if="inspected?.roleName" label="剧中角色">{{ inspected.roleName }}</a-descriptions-item>
          <a-descriptions-item v-if="detail.originalSource" label="原片分集">{{ detail.originalSource.episode }}</a-descriptions-item>
          <a-descriptions-item label="设定"><span class="asset-detail-description">{{ detail.description || '暂无设定' }}</span></a-descriptions-item>
        </a-descriptions>
        <div class="asset-detail-images">
          <figure v-if="detail.portrait"><AImage :src="detail.portrait" alt="形象照" /><figcaption>形象照</figcaption></figure>
          <template v-for="(view, index) in detail.views" :key="index">
            <figure v-if="view">
              <AImage :src="view" :alt="assetKinds[detail.kind].angles[index]" />
              <figcaption>{{ assetKinds[detail.kind].angles[index] }}</figcaption>
            </figure>
          </template>
          <figure v-if="detail.cover && !detail.portrait && !detail.views.some(Boolean)"><AImage :src="detail.cover" alt="封面" /><figcaption>封面</figcaption></figure>
        </div>
      </template>
    </a-spin>
  </a-drawer>

  <a-modal v-model:open="open" :title="replacing ? '更换角色素材' : '从资产库选用'" width="min(760px, calc(100vw - 32px))"
    :ok-text="replacing ? '更换素材' : '用于本剧'" cancel-text="取消" :confirm-loading="saving"
    :ok-button-props="{ disabled: !canSave || loading }" @ok="confirmSelection">
    <div class="asset-picker">
      <div class="project-assets-line">
        <ASegmented v-model:value="kind" :options="options" :disabled="lockedRole" aria-label="选用资产类别" @change="changeKind" />
        <a-input v-model:value="keyword" allow-clear placeholder="搜索名称或设定" aria-label="搜索可选资产" class="asset-picker-search" />
      </div>
      <a-alert v-if="error" type="warning" :message="error" />
      <a-spin :spinning="loading">
        <div v-if="candidates.length" class="asset-picker-grid" role="group" aria-label="可选资产">
          <button v-for="asset in candidates" :key="asset.id" type="button" class="asset-picker-option" :aria-pressed="picked?.id === asset.id"
            @click="pick(asset)">
            <img v-if="asset.cover" :src="asset.cover" alt="" />
            <span v-else class="project-assets-placeholder"><UserOutlined aria-hidden="true" /></span>
            <strong>{{ asset.name }}</strong><span class="asset-picker-version">v{{ asset.version }} · {{ asset.projectId ? '本剧专属' : '可跨剧复用' }}</span>
          </button>
        </div>
        <a-empty v-else-if="!loading" :description="keyword ? '没有符合搜索条件的资产' : '暂无可选的资产，请先在素材资产库补齐并核对三视图'" />
      </a-spin>
      <a-form v-if="kind === 'person'" layout="vertical">
        <a-form-item label="剧中角色名" required>
          <a-input v-if="picked?.roleName" :value="picked.roleName" disabled />
          <a-input v-else v-model:value="role" :disabled="lockedRole" :maxlength="80" placeholder="与剧本中的角色名称一致" />
        </a-form-item>
      </a-form>
      <a-space wrap>
        <RouteButton :to="libraryLink">打开素材资产库</RouteButton>
        <RouteButton v-if="kind === 'person'" :to="{ ...libraryLink, query: { ...libraryLink.query, create: 'person' } }">新建人物资产</RouteButton>
      </a-space>
    </div>
  </a-modal>
</template>

<style scoped lang="scss">
.project-assets {
  display: grid;
  gap: var(--sp-3);
  padding: var(--sp-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-alt);
}
.project-assets h3, .project-assets p {
  margin: 0;
}
.project-assets p {
  color: var(--ink-500);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.project-assets-line, .project-assets-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
}
.project-assets-row {
  padding: var(--sp-2) 0;
}
.project-assets-row + .project-assets-row {
  border-top: 1px solid var(--line);
}
.project-assets-subject {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  min-width: 0;
}
.project-assets-subject strong {
  overflow-wrap: anywhere;
}
.project-assets-subject img, .project-assets-subject .project-assets-placeholder {
  width: 48px;
  height: 54px;
  border-radius: var(--radius-sm);
  flex: none;
}
.project-assets-subject img, .asset-picker-option img {
  object-fit: contain;
  background: var(--surface-alt);
}
.project-assets-placeholder {
  display: grid;
  place-items: center;
  color: var(--ink-500);
  background: var(--surface);
  border: 1px solid var(--line);
}
.asset-picker {
  display: grid;
  gap: var(--sp-3);
}
.asset-picker-search {
  width: min(100%, 250px);
}
.asset-picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 135px), 1fr));
  gap: var(--sp-2);
  max-height: min(380px, 45vh);
  overflow: auto;
  padding: 2px;
}
.asset-picker-option {
  display: grid;
  gap: var(--sp-1);
  text-align: left;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: inherit;
  padding: var(--sp-2);
  cursor: pointer;
}
.asset-picker-option[aria-pressed='true'], .asset-picker-option:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: -2px;
}
.asset-picker-option img, .asset-picker-option .project-assets-placeholder {
  width: 100%;
  height: 105px;
  border-radius: var(--radius-sm);
}
.asset-picker-option strong {
  overflow-wrap: anywhere;
}
.asset-picker-version {
  color: var(--ink-500);
  font-size: 12px;
}
.asset-picker :deep(.ant-form-item) {
  margin-bottom: 0;
}
.asset-detail-description {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.asset-detail-images {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 135px), 1fr));
  gap: var(--sp-2);
}
.asset-detail-images figure {
  margin: 0;
}
</style>
