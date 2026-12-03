<script setup lang="ts">
import {
  BgColorsOutlined,
  CustomerServiceOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  HomeOutlined,
  LockOutlined,
  LogoutOutlined,
  ProfileOutlined,
  SettingOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons-vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { CSSProperties } from 'vue'
import { App } from 'ant-design-vue'
import { licenseRequest } from '../api/licensing'
import { errorMessage } from '../api/settings'
import { useLicenseStore } from '../stores/license'
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import RouteButton from '../components/RouteButton.vue'
import AppearancePicker from '../components/AppearancePicker.vue'
import DesktopTitleBar from '../components/DesktopTitleBar.vue'
import workbenchIcon from '../assets/workbench-icon.svg'
import { RouteName, type AppRouteName } from '../router/names'
import { usePreviewStore } from '../stores/preview'
import { useProductionStore } from '../stores/production'
import { metrics } from '../styles/theme'
import { ipcMode, isEE } from '../utils/ipcRenderer.js'

const route = useRoute()
const router = useRouter()
const preview = usePreviewStore()
const auth = useLicenseStore()
const production = useProductionStore()
const { message } = App.useApp()
const leaving = ref(false)
const shell = ref<HTMLElement | null>(null)
const scrolled = ref(false)
const sidebarMarker = ref<HTMLElement | null>(null)
const sidebarMarkerStyle = ref<CSSProperties>()
const sidebarMarkerNoTransition = ref(false)
let sidebarResize: ResizeObserver | undefined
let pageScrollElement: HTMLElement | null = null
let sidebarNavElement: HTMLElement | null = null
let heartbeat: number | undefined
const navigation = [
  { key: 'create', label: '创作', items: [
    { section: 'home', label: '首页', name: RouteName.home, icon: HomeOutlined },
    { section: 'script-factory', label: '剧本逆向工厂', name: RouteName.scriptFactory, icon: FileTextOutlined },
    { section: 'storyboard-entry', label: '分镜画布创作台', name: RouteName.storyboardEntry, icon: VideoCameraOutlined },
  ] },
  { key: 'assets', label: '资产', items: [
    { section: 'personal-assets', label: '素材资产库', name: RouteName.personalAssets, icon: FolderOpenOutlined },
    { section: 'style-presets', label: '风格预设库', name: RouteName.stylePresets, icon: BgColorsOutlined },
  ] },
  { key: 'system', label: '系统', items: [
    { section: 'tasks', label: '任务中心', name: RouteName.tasks, icon: ProfileOutlined },
  ] },
]
const canProduce = computed(() => preview.active || auth.active)
const canViewTasks = computed(() => canProduce.value || !!auth.authorization)
const visibleNavigation = computed(() => navigation.filter(({ key }) => key === 'system' ? canViewTasks.value : canProduce.value))
const hasOwnStickyBar = computed(() =>
  route.name === RouteName.scriptFactoryDetail ||
  route.name === RouteName.personalAssets ||
  ['settings', 'account'].includes(String(route.meta.section)) ||
  (String(route.meta.section) === 'tasks' && !!route.params.taskId),
)
const boundedView = computed(() => {
  if (route.name === RouteName.scriptFactory) return true
  if (route.name !== RouteName.tasks) return false
  if (route.query.run) return route.query.kind === 'transcode' ||
    production.runs.some(({ id, kind }) => id === route.query.run && kind === 'transcode')
  return route.query.kind === 'transcode' && route.query.view === 'current' &&
    production.operation?.action === 'transcode' && production.operation.dramas.length > 0
})
const sectionLabels = new Map([
  ['home', '首页'],
  ['script-factory', '剧本逆向工厂'],
  ['storyboard-entry', '分镜画布创作台'],
  ['personal-assets', '素材资产库'],
  ['style-presets', '风格预设库'],
  ['tasks', '任务中心'],
  ['settings', '设置'],
  ['account', '授权与额度'],
  ['feedback', '帮助与反馈'],
])

const sectionRoutes = new Map<string, AppRouteName>([
  ['home', RouteName.home],
  ['script-factory', RouteName.scriptFactory],
  ['storyboard-entry', RouteName.storyboardEntry],
  ['personal-assets', RouteName.personalAssets],
  ['style-presets', RouteName.stylePresets],
  ['tasks', RouteName.tasks],
  ['settings', RouteName.settingsPaths],
  ['account', RouteName.accountLicense],
  ['feedback', RouteName.feedbackList],
])

const breadcrumb = computed(() => {
  const parts: { label: string; to?: RouteLocationRaw }[] = [
    { label: '工作台', to: canProduce.value ? { name: RouteName.home } : undefined },
  ]
  const section = typeof route.meta.section === 'string' ? route.meta.section : ''
  const sectionLabel = sectionLabels.get(section)
  const sectionRoute = sectionRoutes.get(section)
  if (sectionLabel) {
    parts.push({ label: sectionLabel, to: sectionRoute ? { name: sectionRoute } : undefined })
  }
  const title = typeof route.meta.title === 'string' ? route.meta.title : ''
  if (title && title !== sectionLabel) parts.push({ label: title })
  return parts
})

/**
 * 顶层页面过渡的 key：
 * - 含独立布局的区块（任务详情/设置/账户）按区块根路由切换，
 *   区块内标签页由各自布局的过渡处理，避免整页重挂载导致标签闪烁。
 * - 其余页面按完整路径切换。
 */
const nestedLayoutSections = new Set(['tasks', 'settings', 'account'])
const pageKey = computed(() => {
  const section = typeof route.meta.section === 'string' ? route.meta.section : ''
  if (nestedLayoutSections.has(section) && route.matched.length > 2) {
    return route.matched[1]?.path || route.path
  }
  return route.path
})

function updateSidebarMarker(): void {
  const sidebar = sidebarMarker.value?.parentElement
  const selected = sidebar?.querySelector('.sidebar-link.is-selected')
  if (!sidebar || !selected) {
    sidebarMarkerStyle.value = undefined
    return
  }

  const wasHidden = !sidebarMarkerStyle.value
  const menu = sidebar.getBoundingClientRect()
  const link = selected.getBoundingClientRect()
  if (wasHidden) {
    sidebarMarkerNoTransition.value = true
    requestAnimationFrame(() => { sidebarMarkerNoTransition.value = false })
  }
  sidebarMarkerStyle.value = {
    transform: `translate(${link.left - menu.left}px, ${link.top - menu.top}px)`,
    '--sidebar-row-height': `${link.height}px`,
  }
}

function syncPageScrolled(): void {
  const top = pageScrollElement?.scrollTop ?? 0
  if (top > 12) scrolled.value = true
  else if (top < 4) scrolled.value = false
}

async function leave(): Promise<void> {
  leaving.value = true
  try {
    if (auth.authorization) {
      await licenseRequest('controller/auth/logout')
      auth.accept(null)
    }
    preview.leave()
    await router.replace({ name: RouteName.activation })
  } catch (error) {
    message.error(errorMessage(error))
  } finally {
    leaving.value = false
  }
}

onMounted(() => {
  const sidebar = sidebarMarker.value?.parentElement
  if (sidebar) {
    updateSidebarMarker()
    sidebarResize = new ResizeObserver(updateSidebarMarker)
    sidebarResize.observe(sidebar)
    sidebar.querySelectorAll(':scope > nav').forEach((nav) => sidebarResize?.observe(nav))
  }
  sidebarNavElement = shell.value?.querySelector<HTMLElement>('.sidebar-nav') ?? null
  sidebarNavElement?.addEventListener('scroll', updateSidebarMarker, { passive: true })
  pageScrollElement = shell.value?.querySelector<HTMLElement>('.page-content') ?? null
  pageScrollElement?.addEventListener('scroll', syncPageScrolled, { passive: true })
  syncPageScrolled()
  heartbeat = window.setInterval(() => {
    if (auth.authorization) void auth.verify()
  }, 60000)
})
onUnmounted(() => {
  sidebarResize?.disconnect()
  sidebarNavElement?.removeEventListener('scroll', updateSidebarMarker)
  pageScrollElement?.removeEventListener('scroll', syncPageScrolled)
  window.clearInterval(heartbeat)
})
watch(() => route.path, () => { scrolled.value = false })
watch([() => route.fullPath, canProduce, canViewTasks], updateSidebarMarker, { flush: 'post' })
watch(() => auth.authorization, (value, old) => {
  if (value?.license.license_id !== old?.license.license_id) production.reset()
  if (!value && old && !leaving.value) void router.replace({ name: RouteName.activation })
})
watch(() => preview.active, (active) => {
  if (!active) production.reset()
})
watch(() => auth.active, (active) => {
  if (!active && ['home', 'script-factory', 'storyboard-entry', 'personal-assets', 'style-presets'].includes(String(route.meta.section)) && auth.authorization) {
    void router.replace({ name: RouteName.accountLicense })
  }
})
</script>

<template>
  <div ref="shell" class="workbench-shell" :style="{ '--sidebar-width': metrics.sidebarWidth + 'px', '--workbench-header-height': metrics.headerHeight + 'px' }">
    <header class="workbench-header" :class="{ 'window-header': isEE, 'is-scrolled': scrolled }">
      <div class="brand">
        <img class="brand-icon" :src="workbenchIcon" alt="" />
        <span class="brand-text">
          <strong>短剧制作工作台</strong>
          <small>POST / WORKSPACE</small>
        </span>
        <span class="brand-rec" aria-hidden="true"></span>
      </div>
      <div class="header-content">
        <div class="header-title">
          <span v-if="!isEE" class="header-title-main">{{ route.meta.title }}</span>
          <nav class="breadcrumb" aria-label="当前位置">
            <template v-for="(part, index) in breadcrumb" :key="part.label">
              <span v-if="index > 0" class="breadcrumb-sep">/</span>
              <span v-if="index === breadcrumb.length - 1" class="is-current">{{ part.label }}</span>
              <RouterLink v-else-if="part.to" :to="part.to" class="breadcrumb-link">{{ part.label }}</RouterLink>
              <span v-else>{{ part.label }}</span>
            </template>
          </nav>
        </div>
        <a-space :size="10" class="header-actions window-interactive">
          <a-tag v-if="preview.active && route.meta.section !== 'settings'" color="processing">
            <span class="status-dot"></span>{{ ipcMode === 'mock' ? 'Web Mock' : '原型预览' }}
          </a-tag>
          <RouteButton :to="{ name: RouteName.accountLicense }" size="small" :class="{ 'is-active': route.meta.section === 'account' }">
            <template #icon><LockOutlined /></template>
            授权与额度
          </RouteButton>
          <a-button type="text" size="small" :loading="leaving" @click="leave">
            <template #icon><LogoutOutlined /></template>
            {{ preview.active ? '退出预览' : auth.authorization ? '退出授权' : '返回激活页' }}
          </a-button>
        </a-space>
      </div>
      <DesktopTitleBar v-if="isEE" integrated />
    </header>

    <a-layout class="workbench">
      <a-layout-sider :width="metrics.sidebarWidth" class="sidebar">
        <span
          v-show="sidebarMarkerStyle"
          ref="sidebarMarker"
          class="sidebar-marker"
          :class="{ 'is-instant': sidebarMarkerNoTransition }"
          :style="sidebarMarkerStyle"
          aria-hidden="true"
        ></span>
        <nav class="sidebar-nav" aria-label="工作台导航">
          <section v-for="group in visibleNavigation" :key="group.key" class="sidebar-group" :aria-labelledby="'nav-' + group.key">
            <h2 :id="'nav-' + group.key">{{ group.label }}</h2>
            <RouterLink
              v-for="item in group.items"
              :key="item.section"
              :to="{ name: item.name }"
              class="sidebar-link"
              :class="{ 'is-selected': route.meta.section === item.section }"
            >
              <component :is="item.icon" aria-hidden="true" />
              {{ item.label }}
            </RouterLink>
          </section>
        </nav>
        <nav class="sidebar-help" aria-label="设置与支持">
          <AppearancePicker sidebar />
          <RouterLink
            :to="{ name: RouteName.settingsPaths }"
            class="sidebar-link"
            :class="{ 'is-selected': route.meta.section === 'settings' }"
          >
            <SettingOutlined aria-hidden="true" />
            设置
          </RouterLink>
          <RouterLink
            :to="{ name: RouteName.feedbackList }"
            class="sidebar-link"
            :class="{ 'is-selected': route.meta.section === 'feedback' }"
          >
            <CustomerServiceOutlined aria-hidden="true" />
            帮助与反馈
          </RouterLink>
        </nav>
      </a-layout-sider>

      <a-layout class="workbench-main">
        <div v-show="scrolled && !hasOwnStickyBar" class="scroll-mist-top" aria-hidden="true"></div>
        <a-layout-content class="page-content" :class="{ 'page-content--library': route.name === RouteName.scriptFactory }">
          <div class="content-width" :class="{ 'content-width--canvas': route.meta.section === 'storyboard-entry' }">
            <RouterView v-slot="{ Component }">
              <Transition name="page" mode="out-in">
                <div :key="pageKey" :class="{ 'workbench-bounded-view': boundedView }">
                  <component :is="Component" />
                </div>
              </Transition>
            </RouterView>
          </div>
        </a-layout-content>
      </a-layout>
    </a-layout>
  </div>
</template>

<style scoped lang="scss">
.workbench-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.workbench > .sidebar {
  background: var(--chrome-canvas, var(--chrome));

  :deep(.ant-layout-sider-children) {
    position: relative;
    display: flex;
    flex-direction: column;
  }
}

:root[data-theme='glow'] .workbench > .sidebar {
  background: linear-gradient(180deg, rgb(255 255 255 / 42%), rgb(255 255 255 / 26%));
  backdrop-filter: blur(24px) saturate(165%);
  box-shadow: inset -1px 0 0 rgb(255 255 255 / 66%);
}

:root[data-theme='glow'] .brand {
  background: linear-gradient(180deg, rgb(255 255 255 / 46%), rgb(255 255 255 / 42%));
  backdrop-filter: blur(24px) saturate(165%);
  box-shadow: inset -1px 0 0 rgb(255 255 255 / 66%);
}

.sidebar-marker {
  position: absolute;
  z-index: 1;
  top: var(--sp-2);
  left: calc(-1 * var(--sp-3));
  width: 3px;
  height: calc(var(--sidebar-row-height) - 2 * var(--sp-2));
  border-radius: 0 3px 3px 0;
  background: var(--chrome-accent);
  pointer-events: none;
  transition: transform 220ms var(--motion-ease), height 220ms var(--motion-ease);

  &.is-instant {
    transition: none;
  }
}

.sidebar-nav {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  align-content: start;
  gap: var(--sp-1);
  padding: var(--sp-4) var(--sp-3);
}

.sidebar-group {
  display: grid;
  gap: var(--sp-1);
  margin-top: var(--sp-4);

  h2 {
    margin: 0;
    padding: var(--sp-2) var(--sp-3);
    color: var(--chrome-muted);
    font-size: 12px;
    font-weight: 600;
  }
}

.sidebar-group:first-child { margin-top: 0; }

.sidebar-link,
.sidebar-help :deep(.appearance-picker--sidebar) {
  position: relative;
  isolation: isolate;
  transition: color 180ms var(--motion-ease);

  &::before {
    content: '';
    position: absolute;
    z-index: -1;
    inset: 0;
    border-radius: inherit;
    background: color-mix(in srgb, var(--chrome-accent) 14%, transparent);
    opacity: 0;
    transform: scale(.96, .86);
    pointer-events: none;
    transition: opacity 180ms var(--motion-ease), transform 180ms var(--motion-ease);
  }

  &:is(:hover, :focus-visible, [aria-expanded='true']):not(.is-selected) {
    color: var(--chrome-text);

    &::before {
      opacity: 1;
      transform: none;
    }
  }
}

:root[data-theme='glow'] .sidebar-link.is-selected::after {
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 95%), 0 2px 10px rgb(36 92 230 / 10%);
}

.sidebar-link {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  min-height: 40px;
  padding-inline: var(--sp-3);
  border-radius: var(--radius-md);
  color: var(--chrome-muted);

  &::after {
    content: '';
    position: absolute;
    z-index: -2;
    inset: 0;
    border-radius: inherit;
    background: var(--chrome-hover);
    background-image: var(--glow-selection, none);
    opacity: 0;
    transform: scale(.96, .86);
    pointer-events: none;
    transition: opacity 220ms var(--motion-ease), transform 220ms var(--motion-ease);
  }

  :deep(.anticon) {
    font-size: 16px;
    transition: color 180ms var(--motion-ease), transform 180ms var(--motion-ease);
  }

  &:is(:hover, :focus-visible) :deep(.anticon) {
    transform: translateX(3px);
  }

  &.is-selected {
    color: var(--chrome-text);
    font-weight: 600;

    &::after {
      opacity: 1;
      transform: none;
    }

    :deep(.anticon) {
      color: var(--chrome-accent);
    }
  }
}

.brand {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 0 0 var(--sidebar-width);
  padding-inline: 20px;
  background: var(--chrome-canvas, var(--chrome));
  white-space: nowrap;

  .brand-icon {
    flex: 0 0 auto;
    width: 28px;
    height: 28px;
  }

  .brand-text {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;

    strong {
      color: var(--chrome-text);
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 0.01em;
      line-height: 1.2;
    }

    small {
      display: var(--brand-decoration-display, block);
      color: var(--chrome-muted);
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.14em;
      line-height: 1.2;
    }
  }
}

/* 录制红点：预览会话的呼吸标识 */
.brand-rec {
  display: var(--brand-decoration-display, block);
  width: 6px;
  height: 6px;
  margin-left: auto;
  border-radius: 50%;
  background: var(--chrome-accent);
  animation: brand-rec 2.4s ease-out infinite;
}

@keyframes brand-rec {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--chrome-accent) 50%, transparent); }
  70%, 100% { box-shadow: 0 0 0 6px transparent; }
}

.sidebar-help {
  display: grid;
  gap: var(--sp-1);
  margin: auto var(--sp-3) var(--sp-4);
  padding-top: var(--sp-3);
  border-top: var(--sidebar-footer-divider, 1px solid var(--chrome-line));
}

.workbench-main {
  position: relative;
}

.scroll-mist-top {
  position: absolute;
  inset: 0 12px auto 0;
  z-index: 3;
  height: 26px;
  pointer-events: none;
  background: linear-gradient(180deg, color-mix(in srgb, var(--paper) 82%, transparent), transparent);
  backdrop-filter: blur(16px) saturate(155%);
  mask-image: linear-gradient(180deg, #000 0%, rgb(0 0 0 / 55%) 50%, transparent 100%);
}

.workbench-header {
  position: relative;
  z-index: 4;
  display: flex;
  flex: 0 0 auto;
  block-size: var(--workbench-header-height);
  background: var(--content-canvas, var(--paper));
  line-height: normal;

  &.window-header { block-size: var(--desktop-header-height); }
}

.header-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 1;
  min-width: 0;
  gap: var(--sp-4);
  padding-inline: var(--sp-6);
}

.window-header .header-content {
  padding-inline-end: var(--sp-3);
}

.header-actions {
  flex-shrink: 0;

  :deep(.ant-tag) {
    margin-inline-end: 0;
  }

  :deep(.ant-btn-default.is-active) {
    border-color: transparent;
    background: var(--signal-soft);
    color: var(--signal);
    font-weight: 600;
  }
}

.content-width:has(> .workbench-bounded-view),
.workbench-bounded-view {
  height: 100%;
}

.page-content--library > .content-width {
  max-width: clamp(1180px, 78%, 1740px);
}

@media (min-width: 1600px) {
  .page-content--library {
    padding-inline: clamp(32px, 2vw, 52px);
  }
}

@media (max-height: 760px) {
  .page-content:has(.workbench-bounded-view) {
    padding-block: var(--sp-3);
  }
}

/* 顶栏标题 + 工作台路由显示 */
.header-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.header-title-main {
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--ink-900);
}

.breadcrumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-400);
  white-space: nowrap;
  overflow: hidden;

  .breadcrumb-sep {
    color: var(--line-strong);
  }

  .breadcrumb-link {
    color: inherit;
    text-decoration: none;
    transition: color 150ms ease;

    &:hover,
    &:focus-visible {
      color: var(--ink-900);
    }
  }

  .is-current {
    color: var(--ink-500);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
</style>
