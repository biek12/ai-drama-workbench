<script setup>
import { ref } from 'vue'

defineOptions({ inheritAttrs: false })
const emit = defineEmits(['dropdownVisibleChange', 'select'])

const open = ref(false)
let selectionFinished = false

function startInteraction() {
    selectionFinished = false
}

function changeVisibility(visible) {
    if (visible && selectionFinished) return
    open.value = visible
    emit('dropdownVisibleChange', visible)
}

function finishSelection(value, option) {
    // Ignore focus-driven reopen events until the next pointer or keyboard interaction.
    selectionFinished = true
    open.value = false
    emit('select', value, option)
}
</script>

<template>
    <a-select
        v-bind="$attrs"
        :open="open"
        @pointerdown.capture="startInteraction"
        @keydown.capture="startInteraction"
        @dropdown-visible-change="changeVisibility"
        @select="finishSelection"
    />
</template>
