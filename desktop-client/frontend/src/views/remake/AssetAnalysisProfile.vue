<script setup lang="ts">
import { Image as AImage } from 'ant-design-vue'
import { dramaProviderNames } from '../../../../shared/drama-analysis'
import type { OriginalAsset } from '../../../../shared/personal-assets'

defineProps<{ asset: OriginalAsset }>()
const genderNames: Record<string, string> = { Male: '男', Female: '女', 'Unknown Gender': '未识别' }
const ageNames: Record<string, string> = { Child: '儿童', Youth: '青年', 'Middle Age': '中年', Elderly: '老年', 'Unknown Age': '未识别' }
const deliveryNames: Record<string, string> = { dialogue: '现场对白', inner_monologue: '内心独白' }
const presenceNames = { episode: '全片人物表', scene: '场次人物表', segment: '镜头人物表', voice: '对白' }
const at = (milliseconds: number) => (milliseconds / 1000).toFixed(2) + ' 秒'
</script>

<template>
  <section v-if="asset.analysisSource" class="analysis-profile" aria-label="原片解析档案">
    <header>
      <h3>{{ asset.profile ? '人物档案' : '原片资料' }}</h3>
      <span>{{ dramaProviderNames[asset.analysisSource.provider] }} · {{ asset.analysisSource.episode }}</span>
    </header>
    <template v-if="asset.profile">
      <dl v-if="asset.profile.names?.length || asset.profile.aliases?.length || asset.profile.gender || asset.profile.age ||
        asset.profile.actor || asset.profile.description || asset.profile.appearance || asset.profile.wardrobe ||
        asset.profile.position || asset.profile.expression || asset.profile.microExpression || asset.profile.action || asset.profile.presence?.length">
        <template v-if="asset.profile.names?.length">
          <dt>姓名与称呼</dt><dd>{{ asset.profile.names.map(({ name, type, language }) =>
            [name, type, language].filter(Boolean).join(' · ')).join('、') }}</dd>
        </template>
        <template v-else-if="asset.profile.aliases?.length"><dt>别名</dt><dd>{{ asset.profile.aliases.join('、') }}</dd></template>
        <template v-if="asset.profile.actor"><dt>演员</dt><dd>{{ asset.profile.actor }}</dd></template>
        <template v-if="asset.profile.gender"><dt>性别</dt><dd>{{ genderNames[asset.profile.gender] ?? asset.profile.gender }}</dd></template>
        <template v-if="asset.profile.age"><dt>年龄段</dt><dd>{{ ageNames[asset.profile.age] ?? asset.profile.age }}</dd></template>
        <template v-if="asset.profile.description && !asset.profile.episodeNotes?.length"><dt>逆推角色描述</dt><dd>{{ asset.profile.description }}</dd></template>
        <template v-if="asset.profile.appearance"><dt>原始外观记录</dt><dd>{{ asset.profile.appearance }}</dd></template>
        <template v-if="asset.profile.wardrobe"><dt>服装</dt><dd>{{ asset.profile.wardrobe }}</dd></template>
        <template v-if="asset.profile.position"><dt>画面位置</dt><dd>{{ asset.profile.position }}</dd></template>
        <template v-if="asset.profile.expression"><dt>表情</dt><dd>{{ asset.profile.expression }}</dd></template>
        <template v-if="asset.profile.microExpression"><dt>微表情</dt><dd>{{ asset.profile.microExpression }}</dd></template>
        <template v-if="asset.profile.action"><dt>动作</dt><dd>{{ asset.profile.action }}</dd></template>
        <template v-if="asset.profile.presence?.length"><dt>识别来源</dt><dd>{{ asset.profile.presence.map((source) => presenceNames[source]).join('、') }}</dd></template>
      </dl>
      <details v-if="asset.profile.episodeNotes?.length">
        <summary>分集角色描述</summary>
        <ul>
          <li v-for="(note, index) in asset.profile.episodeNotes" :key="index"><strong>{{ note.episode }}</strong> · {{ note.description }}</li>
        </ul>
      </details>
      <details v-if="asset.profile.voices.length">
        <summary>声音与对白表现 · {{ asset.profile.voices.length }} 条</summary>
        <ul>
          <li v-for="(voice, index) in asset.profile.voices" :key="index">
            {{ [voice.delivery && (deliveryNames[voice.delivery] ?? voice.delivery), voice.emotion, voice.description].filter(Boolean).join(' · ') }}
          </li>
        </ul>
      </details>
      <details v-if="asset.profile.appearances.length">
        <summary>逐镜出场记录 · {{ asset.profile.appearances.length }} 条</summary>
        <ol>
          <li v-for="(entry, index) in asset.profile.appearances" :key="index">
            <strong>{{ entry.episode ? entry.episode + ' · ' : '' }}{{ at(entry.startMs) }}–{{ at(entry.endMs) }}</strong>
            <dl>
              <template v-if="entry.description"><dt>人物表现</dt><dd>{{ entry.description }}</dd></template>
              <template v-if="entry.appearance"><dt>外观与服装</dt><dd>{{ entry.appearance }}</dd></template>
              <template v-if="entry.wardrobe"><dt>装造</dt><dd>{{ entry.wardrobe }}</dd></template>
              <template v-if="entry.position"><dt>画面位置</dt><dd>{{ entry.position }}</dd></template>
              <template v-if="entry.expression"><dt>表情</dt><dd>{{ entry.expression }}</dd></template>
              <template v-if="entry.microExpression"><dt>微表情</dt><dd>{{ entry.microExpression }}</dd></template>
              <template v-if="entry.action"><dt>动作</dt><dd>{{ entry.action }}</dd></template>
              <template v-if="entry.speaking || entry.speakingRate"><dt>说话</dt><dd>{{ entry.speakingRate || '画面中正在说话' }}</dd></template>
              <template v-if="entry.anthropomorphized"><dt>形象类型</dt><dd>拟人化形象</dd></template>
            </dl>
          </li>
        </ol>
      </details>
    </template>
    <details v-if="asset.originalReferences?.length">
      <summary>原片参考图 · {{ asset.originalReferences.length }} 张</summary>
      <div class="analysis-profile-images">
        <figure v-for="(reference, index) in asset.originalReferences" :key="index">
          <AImage :src="reference.url" :alt="reference.kind === 'face' ? '原片人脸参考' : '原片分镜截图'" :width="112" />
          <figcaption>{{ reference.kind === 'face' ? '人脸裁图' : '分镜截图' }}<template v-if="reference.startMs !== undefined"> · {{ at(reference.startMs) }}</template></figcaption>
        </figure>
      </div>
    </details>
  </section>
</template>

<style scoped lang="scss">
.analysis-profile {
  display: grid;
  gap: var(--sp-2);
  padding: var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}

header span, figcaption {
  color: var(--ink-500);
}

dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--sp-1) var(--sp-3);
  margin: 0;
}

dd, h3, figure {
  margin: 0;
}

li + li {
  margin-top: var(--sp-2);
}

summary {
  cursor: pointer;
}

.analysis-profile-images {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-3);
  margin-top: var(--sp-2);
}
</style>
