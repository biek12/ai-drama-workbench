<script setup lang="ts">
/**
 * 自定义窗口标题栏（无框窗口）。
 * - 左侧：品牌标识 + 当前页面标题，整块区域可拖拽移动窗口
 * - 右侧：最小化 / 最大化(还原) / 关闭
 * - 关闭：弹出选择「最小化到托盘」或「全部退出」，防止进行中的任务被误中断
 *
 * 仅在 Electron 环境渲染；Web / mock 模式由外层不挂载本组件。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { App } from 'ant-design-vue'
import {
  CopyOutlined,
  CloseOutlined,
  MinusOutlined,
  BorderOutlined,
} from '@ant-design/icons-vue'
import { windowApi } from '../api/window'
import { useProductionStore } from '../stores/production'
import { metrics } from '../styles/theme'

const production = useProductionStore()
const { modal } = App.useApp()
const maximized = ref(false)
const closeOpen = ref(false)
const acting = ref(false)

let offMaximized: (() => void) | undefined

async function refreshMaximized(): Promise<void> {
  try {
    maximized.value = await windowApi.isMaximized()
  } catch {
    maximized.value = false
  }
}

async function minimize(): Promise<void> {
  try {
    await windowApi.minimize()
  } catch {
    // 窗口控制不可用时静默失败，避免打断用户操作
  }
}

async function toggleMaximize(): Promise<void> {
  try {
    maximized.value = await windowApi.toggleMaximize()
  } catch {
    // no-op
  }
}

/** 关闭按钮：询问用户是最小化到托盘还是彻底退出 */
function requestClose(): void {
  closeOpen.value = true
}

function activeTaskCount(): number {
  return production.runs.filter((run) => run.state === 'working' || run.state === 'waiting').length
}

async function chooseMinimize(): Promise<void> {
  if (acting.value) return
  acting.value = true
  try {
    await windowApi.close('minimize')
    closeOpen.value = false
  } finally {
    acting.value = false
  }
}

async function chooseQuit(): Promise<void> {
  if (acting.value) return
  acting.value = true
  const running = activeTaskCount()
  try {
    if (running > 0) {
      // 二次确认：明确告知将中断 n 个任务
      const confirmed = await new Promise<boolean>((resolve) => {
        modal.confirm({
          title: '仍有任务正在处理',
          content: `当前有 ${running} 个任务正在处理中。退出程序会中断这些任务，且无法在后台继续。确定要全部退出吗？`,
          okText: '仍然退出',
          okType: 'danger',
          cancelText: '返回',
          centered: true,
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        })
      })
      if (!confirmed) return
    }
    await windowApi.close('quit')
    closeOpen.value = false
  } finally {
    acting.value = false
  }
}

onMounted(() => {
  offMaximized = windowApi.onMaximizedChanged((value) => { maximized.value = value })
  void refreshMaximized()
})
onBeforeUnmount(() => offMaximized?.())
</script>

<template>
  <div
    class="titlebar"
    :style="{ '--titlebar-height': metrics.titleBarHeight + 'px' }"
  >
    <div class="titlebar-drag">
      <span class="titlebar-logo" aria-hidden="true"><CopyOutlined /></span>
      <span class="titlebar-name">短剧制作工作台</span>
    </div>
    <div class="titlebar-controls">
      <button
        type="button"
        class="titlebar-button"
        title="最小化"
        aria-label="最小化"
        @click="minimize"
      >
        <MinusOutlined />
      </button>
      <button
        type="button"
        class="titlebar-button"
        :title="maximized ? '还原' : '最大化'"
        :aria-label="maximized ? '还原' : '最大化'"
        @click="toggleMaximize"
      >
        <BorderOutlined v-if="!maximized" />
        <CopyOutlined v-else class="restore-icon" />
      </button>
      <button
        type="button"
        class="titlebar-button is-close"
        title="关闭"
        aria-label="关闭"
        @click="requestClose"
      >
        <CloseOutlined />
      </button>
    </div>
  </div>

  <a-modal
    v-model:open="closeOpen"
    title="关闭工作台"
    :ok-text="undefined"
    :footer="null"
    :centered="true"
    :width="420"
  >
    <p class="close-hint">
      关闭时可以选择如何退出。最小化到托盘后，程序会在后台继续运行，进行中的任务不会中断。
    </p>
    <p v-if="activeTaskCount() > 0" class="close-running">
      当前有 {{ activeTaskCount() }} 个任务正在处理中。
    </p>
    <div class="close-actions">
      <a-button :disabled="acting" @click="closeOpen = false">取消</a-button>
      <a-button :loading="acting" type="primary" @click="chooseMinimize">最小化到托盘</a-button>
      <a-button :loading="acting" danger @click="chooseQuit">全部退出</a-button>
    </div>
  </a-modal>
</template>

<style scoped lang="scss">
.titlebar {
  position: relative;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 0 var(--titlebar-height);
  height: var(--titlebar-height);
  user-select: none;
  color: var(--chrome-text);
  background: var(--chrome);
  border-bottom: var(--shell-divider, 1px solid var(--chrome-line));
  /* 整条标题栏都可拖拽（含中间空白区）；仅右侧按钮区排除 */
  -webkit-app-region: drag;
  app-region: drag;
}

.titlebar-drag {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 100%;
  padding-inline: 18px;
  min-width: 0;
  -webkit-app-region: drag;
  app-region: drag;
}

.titlebar-logo {
  font-size: 15px;
  color: var(--chrome-accent);
  line-height: 1;
}

.titlebar-name {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.titlebar-controls {
  display: flex;
  align-items: stretch;
  height: 100%;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.titlebar-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 100%;
  padding: 0;
  border: 0;
  color: var(--chrome-muted);
  background: transparent;
  cursor: pointer;
  font-size: 13px;
  transition: background 0.15s ease, color 0.15s ease;

  &:hover {
    background: var(--chrome-hover);
    color: var(--chrome-text);
  }

  &.is-close:hover {
    background: var(--danger-fill);
    color: var(--on-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--chrome-accent);
    outline-offset: -2px;
  }
}

.restore-icon {
  transform: scale(0.85);
}

.close-hint {
  margin: 0 0 var(--sp-3);
  color: var(--ink-500);
  font-size: 13px;
  line-height: 1.6;
}

.close-running {
  margin: 0 0 var(--sp-3);
  color: var(--danger);
  font-size: 13px;
  font-weight: 600;
}

.close-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-2);
}
</style>
