<script setup lang="ts">
import {
  CustomerServiceOutlined,
  HomeOutlined,
  LockOutlined,
  LogoutOutlined,
  ProfileOutlined,
  SettingOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons-vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { App } from 'ant-design-vue'
import { licenseRequest } from '../api/licensing'
import { errorMessage } from '../api/settings'
import { useLicenseStore } from '../stores/license'
import { useRoute, useRouter } from 'vue-router'
import RouteButton from '../components/RouteButton.vue'
import AppearancePicker from '../components/AppearancePicker.vue'
import DesktopTitleBar from '../components/DesktopTitleBar.vue'
import workbenchIcon from '../assets/workbench-icon.svg'
import { RouteName } from '../router/names'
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
let heartbeat: number | undefined
const productionNavigation = [
  { section: 'production', label: '剧目管理', name: RouteName.transcode, icon: VideoCameraOutlined },
  { section: 'tasks', label: '任务中心', name: RouteName.tasks, icon: ProfileOutlined },
]
const canProduce = computed(() => preview.active || auth.active)
const canViewTasks = computed(() => canProduce.value || !!auth.authorization)
const boundedView = computed(() => {
  if (route.name === RouteName.transcode) return true
  if (route.name !== RouteName.tasks) return false
  if (route.query.run) return route.query.kind === 'transcode' ||
    production.runs.some(({ id, kind }) => id === route.query.run && kind === 'transcode')
  return route.query.kind === 'transcode' && route.query.view === 'current' &&
    production.operation?.action === 'transcode' && production.operation.dramas.length > 0
})
const sectionLabels = new Map([
  ['home', '首页'],
  ['production', '制作中心'],
  ['tasks', '任务中心'],
  ['settings', '设置'],
  ['account', '授权与额度'],
  ['feedback', '帮助与反馈'],
])

const breadcrumb = computed(() => {
  const parts = ['工作台']
  const section = typeof route.meta.section === 'string' ? route.meta.section : ''
  const sectionLabel = sectionLabels.get(section)
  if (section === 'tasks') parts.push('制作中心')
  if (sectionLabel) parts.push(sectionLabel)
  if (section === 'production' && route.name !== RouteName.transcode) parts.push('剧目管理')
  const title = typeof route.meta.title === 'string' ? route.meta.title : ''
  if (title && title !== sectionLabel) parts.push(title)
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
  heartbeat = window.setInterval(() => {
    if (auth.authorization) void auth.verify()
  }, 60000)
})
onUnmounted(() => window.clearInterval(heartbeat))
watch(() => auth.authorization, (value, old) => {
  if (value?.license.license_id !== old?.license.license_id) production.reset()
  if (!value && old && !leaving.value) void router.replace({ name: RouteName.activation })
})
watch(() => preview.active, (active) => {
  if (!active) production.reset()
})
watch(() => auth.active, (active) => {
  if (!active && ['production', 'home'].includes(String(route.meta.section)) && auth.authorization) {
    void router.replace({ name: RouteName.accountLicense })
  }
})
</script>

<template>
  <div class="workbench-shell" :style="{ '--sidebar-width': metrics.sidebarWidth + 'px', '--workbench-header-height': metrics.headerHeight + 'px' }">
    <header class="workbench-header" :class="{ 'window-header': isEE }">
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
            <template v-for="(part, index) in breadcrumb" :key="part">
              <span v-if="index > 0" class="breadcrumb-sep">/</span>
              <span :class="index === breadcrumb.length - 1 ? 'is-current' : ''">{{ part }}</span>
            </template>
          </nav>
        </div>
        <a-space :size="10" class="header-actions window-interactive">
          <a-tag v-if="preview.active && route.meta.section !== 'settings'" color="processing">
            <span class="status-dot"></span>{{ ipcMode === 'mock' ? 'Web Mock' : '原型预览' }}
          </a-tag>
          <RouteButton :to="{ name: RouteName.accountLicense }" size="small">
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
        <nav class="sidebar-nav" aria-label="工作台导航">
          <RouterLink
            v-if="canProduce"
            :to="{ name: RouteName.home }"
            class="sidebar-link"
            :class="{ 'is-selected': route.meta.section === 'home' }"
          >
            <HomeOutlined aria-hidden="true" />
            首页
          </RouterLink>
          <section v-if="canViewTasks" class="sidebar-group" aria-labelledby="production-nav-heading">
            <h2 id="production-nav-heading">制作中心</h2>
            <RouterLink
              v-for="item in productionNavigation.filter((entry) => entry.section === 'tasks' || canProduce)"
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
        <a-layout-content class="page-content" :class="{
          'page-content--library': route.name === RouteName.transcode,
          'page-content--drama-detail': route.name === RouteName.dramaDetail,
        }">
          <div class="content-width">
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
    display: flex;
    flex-direction: column;
  }
}

.sidebar-nav {
  display: grid;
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

.sidebar-link {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  min-height: 40px;
  padding-inline: var(--sp-3);
  border-radius: var(--radius-md);
  color: var(--chrome-muted);
  transition: color 0.18s ease, background 0.18s ease;

  :deep(.anticon) {
    font-size: 16px;
  }

  &:hover {
    color: var(--chrome-text);
    background: var(--chrome-hover);
  }

  &.is-selected {
    color: var(--chrome-text);
    background: var(--chrome-hover);
    background-image: var(--glow-selection, none);
    font-weight: 600;

    &::before {
      content: '';
      display: var(--sidebar-marker-display, block);
      position: absolute;
      inset: 8px auto 8px calc(-1 * var(--sp-3));
      width: 3px;
      border-radius: 0 3px 3px 0;
      background: var(--chrome-accent);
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

.workbench-header {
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
}

.content-width:has(> .workbench-bounded-view),
.workbench-bounded-view {
  height: 100%;
}

.page-content--library > .content-width {
  max-width: clamp(1180px, 78%, 1740px);
}

.page-content--drama-detail > .content-width {
  max-width: clamp(1180px, 72%, 1560px);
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

  .is-current {
    color: var(--ink-500);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
</style>
