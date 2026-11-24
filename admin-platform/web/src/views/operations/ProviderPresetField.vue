<script setup>
import { ref } from 'vue'
import OperationSelect from './OperationSelect.vue'
import { customProvider, findProviderPreset, providerPresets } from './provider-presets'

const props = defineProps({
    adapter: String,
    name: String,
    endpoint: String,
})
const emit = defineEmits(['update:adapter', 'update:name', 'update:endpoint'])

const initialPreset = findProviderPreset(props.adapter)
const selected = ref(initialPreset?.value ?? (props.adapter ? customProvider : undefined))
const customAdapter = ref(initialPreset ? '' : (props.adapter ?? ''))
const options = [...providerPresets.filter(preset => !preset.legacy || preset.value === initialPreset?.value),
    { label: '自定义 / 自建服务商', value: customProvider }]

function selectPreset(value) {
    const previous = findProviderPreset(selected.value)
    const next = findProviderPreset(value)
    if (!props.name?.trim() || props.name === previous?.label) {
        emit('update:name', next?.label ?? '')
    }
    const endpoint = props.endpoint?.trim()?.replace(/\/$/, '')
    if (next?.native || !endpoint || endpoint === previous?.endpoint) {
        emit('update:endpoint', next?.endpoint ?? '')
    }
    selected.value = value
    emit('update:adapter', next?.value ?? customAdapter.value)
}

function updateCustomAdapter(value) {
    customAdapter.value = value.toUpperCase()
    emit('update:adapter', customAdapter.value)
}
</script>

<template>
    <div class="provider-preset">
        <OperationSelect
            aria-label="服务商预设"
            :value="selected"
            :options="options"
            placeholder="选择服务商预设"
            show-search
            option-filter-prop="label"
            @change="selectPreset"
        />
        <a-input
            v-if="selected === customProvider"
            aria-label="适配器标识"
            addon-before="适配器标识"
            :value="adapter"
            :maxlength="40"
            placeholder="例如 MY_ADAPTER"
            @update:value="updateCustomAdapter"
        />
    </div>
</template>

<style scoped>
.provider-preset {
    display: grid;
    gap: 8px;
}
</style>
