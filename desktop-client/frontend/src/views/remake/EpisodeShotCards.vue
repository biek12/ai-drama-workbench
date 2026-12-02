<script setup lang="ts">
import { PlayCircleOutlined } from '@ant-design/icons-vue'
import { Collapse as ACollapse } from 'ant-design-vue'
import { computed, ref, watch } from 'vue'
import { reverseMentionParts, reverseTimecode } from '../../../../shared/reverse-script-cards'
import type { ReverseAssetReference, ReverseSceneCards, ReverseShotCard } from '../../../../shared/storyboard-workflow'

const props = defineProps<{ scenes: ReverseSceneCards[]; manualProps: ReadonlyMap<string, ReverseAssetReference[]> }>()
const emit = defineEmits<{ select: [id: string] }>()
const ACollapsePanel = ACollapse.Panel
const expanded = ref<string[]>([])
const numberById = computed(() => new Map(props.scenes.flatMap(({ shots }) => shots).map(({ id }, index) => [id, index + 1])))
const videoOpen = ref(false)
const playing = ref<ReverseShotCard>()

watch(() => props.scenes[0]?.id, (id) => { expanded.value = id ? [id] : [] }, { immediate: true })

function propReferences(shot: ReverseShotCard) {
  const manual = shot.shotId ? props.manualProps.get(shot.shotId) ?? [] : []
  return [...new Map([...shot.props, ...manual].map((item) => [item.id, item])).values()]
}

function inline(text: string, scene: ReverseSceneCards, shot: ReverseShotCard) {
  return reverseMentionParts(text, [...shot.people, ...(scene.asset ? [scene.asset] : []), ...propReferences(shot)])
}

function play(shot: ReverseShotCard) {
  playing.value = shot
  videoOpen.value = true
}
</script>

<template>
  <ACollapse v-model:active-key="expanded" class="episode-scenes">
    <ACollapsePanel v-for="(scene, sceneIndex) in scenes" :key="scene.id">
      <template #header>
        <div class="episode-scene-header"><strong>第 {{ sceneIndex + 1 }} 场</strong><span v-if="scene.title">{{ scene.title }}</span><small>{{ scene.shots.length }} 镜</small></div>
      </template>
      <div v-if="expanded.includes(scene.id)" class="episode-shots">
        <article v-for="shot in scene.shots" :key="shot.id" class="episode-shot">
          <header class="episode-shot-header">
            <strong>镜头 {{ numberById.get(shot.id) }}</strong>
            <span class="episode-shot-time">{{ reverseTimecode(shot.startMs) }}–{{ reverseTimecode(shot.endMs) }}</span>
            <a-button v-if="shot.clip" size="small" @click="play(shot)"><PlayCircleOutlined /> 播放切片</a-button>
          </header>
          <div class="episode-shot-body">
            <button v-if="shot.image && shot.clip" class="episode-frame-button" type="button" :aria-label="'播放镜头 ' + numberById.get(shot.id)" @click="play(shot)">
              <img :src="shot.image" alt="" loading="lazy" decoding="async" />
            </button>
            <img v-else-if="shot.image" class="episode-frame" :src="shot.image" alt="" loading="lazy" decoding="async" />
            <dl>
              <template v-if="shot.people.length">
                <dt>出场人物</dt><dd><div v-for="person in shot.people" :key="person.id"><button class="episode-mention" type="button" @click="emit('select', person.id)">@{{ person.name }}</button><template v-if="person.appearance"> · {{ person.appearance }}</template></div></dd>
              </template>
              <template v-if="scene.asset || scene.atmosphere">
                <dt>场景氛围</dt><dd>
                  <button v-if="scene.asset" class="episode-mention" type="button" @click="emit('select', scene.asset.id)">@{{ scene.asset.name }}</button>
                  <details v-if="scene.atmosphere && scene.asset" class="episode-atmosphere"><summary>氛围描述</summary>{{ scene.atmosphere }}</details>
                  <template v-else-if="scene.atmosphere">{{ scene.atmosphere }}</template>
                </dd>
              </template>
              <template v-if="shot.action">
                <dt>动作</dt><dd><template v-for="(part, index) in inline(shot.action, scene, shot)" :key="index"><button v-if="part.asset" class="episode-mention" type="button" @click="emit('select', part.asset.id)">{{ part.text }}</button><template v-else>{{ part.text }}</template></template></dd>
              </template>
              <template v-if="shot.camera.length"><dt>镜头语言</dt><dd>{{ shot.camera.join(' · ') }}</dd></template>
              <template v-if="shot.visual.length"><dt>视觉</dt><dd>{{ shot.visual.join(' · ') }}</dd></template>
              <template v-if="shot.sound"><dt>声音</dt><dd>{{ shot.sound }}</dd></template>
              <template v-if="propReferences(shot).length">
                <dt>道具</dt><dd class="episode-props"><button v-for="asset in propReferences(shot)" :key="asset.id" class="episode-mention" type="button" @click="emit('select', asset.id)">@{{ asset.name }}</button></dd>
              </template>
              <template v-if="shot.dialogue.length">
                <dt>对白</dt><dd><div v-for="(cue, index) in shot.dialogue" :key="index">{{ cue.evidence?.speaker ? cue.evidence.speaker + '：' : '' }}{{ cue.text }}</div></dd>
              </template>
            </dl>
          </div>
        </article>
      </div>
    </ACollapsePanel>
  </ACollapse>
  <a-modal v-model:open="videoOpen" :title="playing ? '镜头 ' + numberById.get(playing.id) : '镜头切片'" :footer="null" width="min(720px, 92vw)" centered>
    <video v-if="videoOpen && playing?.clip" class="episode-clip" :src="playing.clip" :poster="playing.image" controls autoplay playsinline />
  </a-modal>
</template>

<style scoped lang="scss">
.episode-scene-header, .episode-shot-header, .episode-props {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2);
}

.episode-scene-header small, .episode-shot-time {
  color: var(--ink-500);
  font-variant-numeric: tabular-nums;
}

.episode-shots { display: grid; gap: var(--sp-2); }
.episode-scenes { margin-block-start: var(--sp-3); }

.episode-shot {
  min-width: 0;
  padding: var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.episode-shot-header { margin-bottom: var(--sp-2); }
.episode-shot-header :deep(.ant-btn) { margin-inline-start: auto; }

.episode-shot-body {
  display: flex;
  gap: var(--sp-3);
  align-items: flex-start;
}

.episode-shot dl {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  column-gap: var(--sp-2);
  row-gap: var(--sp-1);
  margin: 0;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.episode-shot dt { color: var(--ink-500); }
.episode-shot dd { margin: 0; white-space: pre-wrap; }

.episode-frame, .episode-frame-button {
  width: clamp(68px, 13%, 114px);
  aspect-ratio: 3 / 4;
  object-fit: contain;
  overflow: hidden;
  border-radius: var(--radius-sm);
  background: var(--surface-alt);
}

.episode-frame-button {
  padding: 0;
  border: 0;
  cursor: pointer;
}

.episode-frame-button img { display: block; width: 100%; height: 100%; object-fit: contain; }
.episode-atmosphere { margin-block-start: var(--sp-1); }
.episode-atmosphere summary { cursor: pointer; color: var(--ink-500); }

.episode-mention {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--primary-fill);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 0.18em;
}

.episode-clip { display: block; width: 100%; max-height: 70vh; background: #000; }

@media (max-width: 560px) {
  .episode-shot-body { display: block; }
  .episode-frame, .episode-frame-button { margin-block-end: var(--sp-2); }
}
</style>
