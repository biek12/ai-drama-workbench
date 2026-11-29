<script setup lang="ts">
import { dramaProviderNames, type DramaAnalysis } from '../../../../shared/drama-analysis'

defineProps<{ analysis: DramaAnalysis; exporting: boolean }>()
const emit = defineEmits<{ export: []; image: [url: string, title: string] }>()
</script>

<template>
  <details>
    <summary>剧情解析 · {{ dramaProviderNames[analysis.provider] }} · {{ analysis.scenes.length }} 场 · {{ analysis.dialogue.length }} 条对白</summary>
    <a-button :loading="exporting" size="small" @click="emit('export')">导出原始解析资料</a-button>
    <p v-if="analysis.plot">{{ analysis.plot }}</p>
    <ul v-if="analysis.warnings.length">
      <li v-for="(warning, index) in analysis.warnings" :key="index">
        {{ warning.message }} <small v-if="warning.scope">{{ warning.scope }}</small>
      </li>
    </ul>
    <template v-for="(video, index) in analysis.videos" :key="video.id ?? index">
      <p v-if="video.plot && video.plot !== analysis.plot">{{ video.plot }}</p>
      <p v-if="video.width && video.height">{{ video.width }} × {{ video.height }}<template v-if="video.durationMs"> · {{ (video.durationMs / 1000).toFixed(2) }} 秒</template></p>
      <div v-if="video.speech">原片人声 <audio controls preload="none" :src="video.speech" /></div>
      <div v-if="video.background">原片背景音 <audio controls preload="none" :src="video.background" /></div>
    </template>
    <details v-if="analysis.people.length">
      <summary>人物资料 · {{ analysis.people.length }} 人</summary>
      <ul>
        <li v-for="person in analysis.people" :key="person.id">
          <b>{{ person.name }}</b><span v-if="person.aliases?.length"> · {{ person.aliases.join('、') }}</span>
          <p v-if="person.description">{{ person.description }}</p>
          <p v-if="person.appearance || person.wardrobe">{{ [person.appearance, person.wardrobe].filter(Boolean).join(' · ') }}</p>
          <p v-if="person.actor || person.age || person.gender">{{ [person.actor, person.age, person.gender].filter(Boolean).join(' · ') }}</p>
          <p v-if="person.position || person.expression || person.microExpression || person.action">
            {{ [person.position, person.expression, person.microExpression, person.action].filter(Boolean).join(' · ') }}
          </p>
          <a-space v-if="person.images.length" wrap>
            <a-button v-for="(url, index) in person.images" :key="url" size="small" @click="emit('image', url, person.name)">
              参考图 {{ index + 1 }}
            </a-button>
          </a-space>
        </li>
      </ul>
    </details>
    <details v-if="analysis.scenes.length">
      <summary>场景资料 · {{ analysis.scenes.length }} 场</summary>
      <ol>
        <li v-for="scene in analysis.scenes" :key="scene.id">
          <b>{{ scene.title || scene.location || '场景' }}</b>
          <small> {{ (scene.startMs / 1000).toFixed(2) }}–{{ (scene.endMs / 1000).toFixed(2) }} 秒</small>
          <p v-if="scene.plot">{{ scene.plot }}</p>
          <p v-if="scene.description">{{ scene.description }}</p>
          <a-space v-if="scene.images.length" wrap>
            <a-button v-for="(url, index) in scene.images" :key="url" size="small" @click="emit('image', url, scene.title || scene.location || '场景截图')">
              场景截图 {{ index + 1 }}
            </a-button>
          </a-space>
        </li>
      </ol>
    </details>
    <details v-if="analysis.dialogue.length">
      <summary>对白 · {{ analysis.dialogue.length }} 条</summary>
      <ol>
        <li v-for="(line, index) in analysis.dialogue" :key="index">
          <small>{{ (line.startMs / 1000).toFixed(2) }}–{{ (line.endMs / 1000).toFixed(2) }} 秒</small>
          <b v-if="line.speaker"> {{ line.speaker }}</b>
          <span v-if="line.emotion">（{{ line.emotion }}）</span> {{ line.text }}
          <div v-if="line.voice">{{ line.voice }}</div>
          <div v-if="line.translated && line.translated !== line.text">{{ line.translated }}</div>
        </li>
      </ol>
    </details>
    <details v-if="analysis.props.length">
      <summary>道具资料 · {{ analysis.props.length }} 件</summary>
      <ul><li v-for="item in analysis.props" :key="item.id"><b>{{ item.name }}</b> · {{ item.description }}</li></ul>
    </details>
  </details>
</template>
