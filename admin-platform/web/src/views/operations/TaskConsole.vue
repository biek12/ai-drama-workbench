<script setup>
import { computed } from 'vue'
import { display, terms } from './catalog'

const props = defineProps({
    task: { type: Object, required: true },
    live: Boolean,
    refreshing: Boolean,
    updatedAt: Date,
    error: String,
})
defineEmits(['refresh'])

const activeStates = ['queued', 'running', 'canceling']
const label = value => terms[value] ?? value
const timestamp = value => display(value, 'updated_at')
const diagnostic = value => value && [label(value), label(value) !== value && value].filter(Boolean).join(' · ')
const entries = computed(() => {
    const task = props.task
    const episodeNumbers = new Map((task.episodes ?? []).map(episode => [episode.episode_id, episode.number]))
    return [
        ...(task.events ?? []).map(event => ({
            id: event.event_id,
            at: event.created_at,
            summary: [
                event.episode_id && (episodeNumbers.has(event.episode_id) ? '第 ' + episodeNumbers.get(event.episode_id) + ' 集' : event.episode_id),
                label(event.stage), label(event.state),
            ].filter(Boolean).join(' · '),
            detail: event.reason,
        })),
        ...(task.ai_events ?? []).map(event => ({
            id: event.event_id,
            at: event.created_at,
            summary: 'AI 作业 ' + event.subject_id + ' · ' + label(event.before) + ' → ' + label(event.after),
            detail: diagnostic(event.reason),
        })),
        ...(task.ai_attempts ?? []).map(attempt => ({
            id: attempt.attempt_id,
            at: attempt.updated_at,
            summary: [label(attempt.capability), attempt.model, label(attempt.job_state)].filter(Boolean).join(' · '),
            detail: [
                '作业 ' + attempt.job_id,
                '尝试 ' + attempt.attempt_id,
                attempt.provider_job_id && '供应商作业号 ' + attempt.provider_job_id,
                diagnostic(attempt.last_error),
                attempt.provider_diagnostic && attempt.provider_diagnostic !== attempt.last_error && diagnostic(attempt.provider_diagnostic),
                attempt.provider_http_status && 'HTTP ' + attempt.provider_http_status,
                activeStates.includes(attempt.state) && '下次检查 ' + timestamp(attempt.next_check_at),
            ].filter(Boolean).join(' · '),
        })),
    ].sort((left, right) => new Date(right.at) - new Date(left.at) || left.id.localeCompare(right.id))
})
</script>

<template>
    <a-card size="small" title="任务日志控制台">
        <template #extra>
            <a-space wrap>
                <span v-if="live">{{ updatedAt ? '最近刷新 ' + timestamp(updatedAt) : '自动刷新' }}</span>
                <a-button size="small" :loading="refreshing" @click="$emit('refresh')">刷新日志</a-button>
            </a-space>
        </template>
        <a-alert v-if="error" :message="'刷新日志失败 · ' + error" type="warning" show-icon class="console-error" />
        <ol v-if="entries.length" class="console-entries" aria-label="任务日志">
            <li v-for="entry in entries" :key="entry.id" class="console-entry">
                <time :datetime="entry.at">{{ timestamp(entry.at) }}</time>
                <div>
                    <strong>{{ entry.summary }}</strong>
                    <div v-if="entry.detail" class="console-detail">{{ entry.detail }}</div>
                </div>
            </li>
        </ol>
        <a-empty v-else description="暂无执行日志" />
    </a-card>
</template>

<style scoped>
.console-error { margin-bottom: 12px; }
.console-entries { list-style: none; margin: 0; padding: 0; max-height: 28rem; overflow: auto; }
.console-entry { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 16px; align-items: baseline; padding: 8px; overflow-wrap: anywhere; }
.console-entry + .console-entry { border-top: 1px solid rgba(127, 127, 127, .24); }
.console-entry time { font-variant-numeric: tabular-nums; }
.console-detail { margin-top: 2px; white-space: pre-wrap; }
@media (max-width: 640px) {
    .console-entry { grid-template-columns: minmax(0, 1fr); gap: 2px; }
}
</style>
