<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{
  steps: readonly { title: string; summary: string; description: string }[]
  submitLabel: string
}>()

const current = ref(0)
const stepItems = computed(() => props.steps.map(({ title, summary }) => ({
  title,
  description: summary,
})))
const atLastStep = computed(() => current.value === props.steps.length - 1)
</script>

<template>
  <a-card class="workbench-panel preview-wizard">
    <div class="wizard-steps" aria-label="制作步骤" role="group">
      <a-steps class="wizard-step-list" :current="current" :items="stepItems" :responsive="false" size="small" />
    </div>
    <section class="wizard-body" aria-labelledby="wizard-step-heading">
      <header>
        <h1 id="wizard-step-heading">{{ steps[current]?.title }}</h1>
        <p>{{ steps[current]?.description }}</p>
      </header>
      <slot :name="'step-' + current" />
    </section>
    <footer class="wizard-footer">
      <slot name="footer-start" />
      <a-space class="wizard-navigation">
        <a-button :disabled="current === 0" @click="current--">上一步</a-button>
        <a-button v-if="!atLastStep" type="primary" @click="current++">下一步</a-button>
        <a-button v-else type="primary" disabled>{{ submitLabel }}</a-button>
      </a-space>
    </footer>
  </a-card>
</template>

<style scoped lang="scss">
.preview-wizard > :deep(.ant-card-body) {
  padding: 0;
}

.wizard-steps,
.wizard-body,
.wizard-footer {
  padding: var(--panel-padding);
}

.wizard-steps {
  border-bottom: 1px solid var(--line);
}

.wizard-step-list {
  :deep(.ant-steps-item-title) {
    font-weight: 600;
  }

  :deep(.ant-steps-item-description) {
    color: var(--ink-500);
    font-size: 12px;
  }

  :deep(.ant-steps-item-icon) {
    font-family: var(--font-mono);
  }
}

.wizard-body {
  display: grid;
  gap: var(--sp-4);

  h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }

  p {
    margin: var(--sp-1) 0 0;
    color: var(--ink-500);
    font-size: 13px;
  }
}

.wizard-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-3);
  padding-block: var(--sp-3);
  border-top: 1px solid var(--line);
  background: var(--surface-alt);
  border-radius: 0 0 var(--radius-md) var(--radius-md);
}

.wizard-navigation {
  margin-inline-start: auto;
}

.wizard-body :deep(.wizard-source) {
  display: grid;
  place-items: center;
  align-content: center;
  gap: var(--sp-2);
  min-height: 152px;
  padding: var(--sp-6);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-md);
  background: var(--surface-alt);
  color: var(--ink-500);
  text-align: center;
  font-size: 13px;

  .anticon {
    color: var(--ink-400);
    font-size: 32px;
  }

  strong {
    font-size: 14px;
  }
}

@media (max-height: 740px) {
  .wizard-steps,
  .wizard-body {
    padding-block: var(--sp-4);
  }

  .wizard-body {
    gap: var(--sp-3);

    :deep(.wizard-source) {
      min-height: 104px;
      padding: var(--sp-3);
    }
  }
}

@media (max-height: 640px) {
  .wizard-steps,
  .wizard-body {
    padding-block: var(--sp-3);
  }

  .wizard-body :deep(.wizard-source) {
    min-height: 96px;
    gap: var(--sp-1);

    .anticon {
      font-size: 24px;
    }
  }
}
</style>
