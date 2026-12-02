<script setup lang="ts">
import { computed } from 'vue'
import { assetKinds, type AssetSourceSelection } from '../../../../shared/personal-assets'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import AssetAnalysisProfile from './AssetAnalysisProfile.vue'
import { useOriginalAsset } from './useOriginalAsset'

const props = defineProps<{ selection: AssetSourceSelection; production?: boolean }>()
const selection = computed(() => props.selection)
const { asset, job, description, error, busy, loading, act } = useOriginalAsset(selection)
const canQuote = computed(() => !!asset.value && (!!description.value.trim() || !!asset.value.originalReferences.length))
const price = computed(() => job.value && (job.value.amount / 1_000_000).toLocaleString('zh-CN', { maximumFractionDigits: 6 }))
</script>

<template>
  <a-spin :spinning="loading">
    <a-alert v-if="error" type="error" show-icon :message="error" />
    <section v-if="asset" class="original-asset">
      <header v-if="!production"><strong>{{ asset.name }}</strong> <a-tag>{{ assetKinds[asset.kind].label }}</a-tag></header>
      <p v-if="!production && !asset.profile && asset.description">{{ asset.description }}</p>
      <AssetAnalysisProfile v-if="!production" :asset="asset" />
      <img v-if="production && asset.originalReferences[0]" class="source-preview" :src="asset.originalReferences[0].url" alt="原剧参考" />
      <a-space v-if="job?.state === 'quoted'" wrap>
        <span>报价 ¥{{ price }}</span>
        <a-button :loading="busy" type="primary" size="small" @click="act('submit')">确认生成</a-button>
        <a-button :disabled="busy" size="small" @click="act('cancel')">取消报价</a-button>
      </a-space>
      <a-tag v-else-if="job?.state === 'working'" color="processing">生成中</a-tag>
      <template v-else>
        <details :open="production || !description">
          <summary>生成设定</summary>
          <a-textarea v-model:value="description" :maxlength="2000" :rows="2" aria-label="生成设定" />
        </details>
        <a-space wrap>
          <a-button :loading="busy" :disabled="!canQuote" :type="production ? 'primary' : 'default'" size="small" @click="act('quote')">{{ asset.generated ? '重新生成' : '生成' + assetKinds[asset.kind].label }}</a-button>
          <RouteButton v-if="asset.generated" type="link" size="small"
            :to="{ name: RouteName.personalAssets, query: { asset: asset.generated.id, version: String(asset.generated.version) } }">查看生成资产</RouteButton>
        </a-space>
      </template>
    </section>
  </a-spin>
</template>

<style scoped lang="scss">
.original-asset {
  display: grid;
  gap: var(--sp-3);
  padding-block: var(--sp-2);
}

summary {
  cursor: pointer;
}

header strong {
  margin-inline-end: var(--sp-2);
}

p {
  margin: 0;
  white-space: pre-wrap;
}
.source-preview { width: auto; max-width: 100%; max-height: 165px; object-fit: contain; border-radius: var(--radius-sm); }
</style>
