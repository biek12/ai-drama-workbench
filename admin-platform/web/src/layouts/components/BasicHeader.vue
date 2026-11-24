<template>
    <a-layout-header
        class="basic-header"
        :class="cpClassNames"
        :style="cpStyles">
        <!-- 移动端侧边栏开关 -->
        <a-button
            v-if="isMobile && appStore.hasSideMenu"
            type="text"
            class="basic-header__menu-btn"
            aria-label="打开导航菜单"
            @click="appStore.mobileMenuOpen = !appStore.mobileMenuOpen">
            <menu-unfold-outlined />
        </a-button>
        <!-- 左侧 -->
        <div
            v-if="cpShowLeftSlot"
            class="basic-header__left">
            <slot name="left"></slot>
        </div>
        <!-- 中间 -->
        <div
            v-if="cpShowDefaultSlot"
            class="basic-header__center">
            <slot></slot>
        </div>
        <!-- 右侧 -->
        <div class="basic-header__right">
            <a-space
                :size="isPhone ? 8 : 16"
                :wrap="false">
                <action-button
                    v-if="!isPhone"
                    @click="handleConfig">
                    <setting-outlined></setting-outlined>
                </action-button>
                <a-dropdown
                    v-if="!isPhone"
                    :trigger="['hover']">
                    <action-button :style="{ height: '44px' }">
                        <translation-outlined />
                    </action-button>
                    <a-spin />
                    <template #overlay>
                        <a-menu v-model:selectedKeys="current">
                            <a-menu-item
                                v-for="(item, key) in langData"
                                :key="key"
                                @click="handleLang(key)">
                                {{ item.icon }} {{ item.label }}
                            </a-menu-item>
                        </a-menu>
                    </template>
                </a-dropdown>

                <a-dropdown :trigger="['click']">
                    <action-button :style="{ height: '44px' }">
                        <a-avatar
                            class="mr-8-1 display-inline-flex justify-content-center"
                            :size="24"
                            :src="userInfo?.avatar">
                        </a-avatar>
                        <span class="hide-on-xs">{{ userInfo?.name }}</span>
                    </action-button>
                    <a-spin />
                    <template #overlay>
                        <a-menu>
                            <a-menu-item
                                key="edit"
                                @click="handleOpen">
                                <edit-outlined />
                                我的账号
                            </a-menu-item>
                            <a-menu-item
                                key="logout"
                                @click="handleLogout">
                                <login-outlined></login-outlined>
                                {{ $t('component.RightContent.logout') }}
                            </a-menu-item>
                        </a-menu>
                    </template>
                </a-dropdown>
            </a-space>
        </div>
    </a-layout-header>
</template>

<script setup>
import { Modal } from 'ant-design-vue'
import { storeToRefs } from 'pinia'
import { computed, h, useSlots, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
    LoginOutlined,
    SettingOutlined,
    EditOutlined,
    TranslationOutlined,
    MenuUnfoldOutlined,
} from '@ant-design/icons-vue'
import { useAppStore, useUserStore } from '@/store'
import { useResponsive } from '@/hooks'
import ActionButton from './ActionButton.vue'
import { theme as antTheme } from 'ant-design-vue'
import { config as conf } from '@/config'
import { useI18n } from 'vue-i18n'
import storage from '@/utils/storage'

const { locale, t } = useI18n()
defineOptions({
    name: 'BasicHeader',
})

/**
 * @property {string} theme 主题【light=亮色，dark=暗色】
 */
const props = defineProps({
    theme: {
        type: String,
    },
})
const emit = defineEmits(['config'])

const slots = useSlots(['default', 'left', 'right'])

const userStore = useUserStore()
const appStore = useAppStore()

const router = useRouter()
const { config } = storeToRefs(appStore)
const { userInfo } = storeToRefs(userStore)
const { token } = antTheme.useToken()
const { isMobile, isPhone } = useResponsive()

const cpClassNames = computed(() => ({
    [`basic-header--${props.theme}`]: true,
}))
const cpStyles = computed(() => {
    const styles = {
        zIndex: config.value.layout === 'topBottom' ? 120 : 110,
    }

    if (config.value.headerTheme === 'light') {
        styles.boxShadow = `0 0 0 1px ${token.value.colorSplit}`
    }

    return styles
})
const cpShowLeftSlot = computed(() => !!slots.left)
const cpShowDefaultSlot = computed(() => !!slots.default)
const defaultLang = storage.local.getItem(conf('storage.lang')) || 'zh-ch'
const current = ref(defaultLang)
const langData = ref({
    'zh-ch': {
        lang: 'zh-ch',
        label: '简体中文',
        icon: '🇨🇳',
        title: '语言',
    },
    'en-us': {
        lang: 'en-us',
        label: 'English',
        icon: '🇺🇸',
        title: 'Language',
    },
})

/**
 * 退出登录
 */
function handleLogout() {
    Modal.confirm({
        title: t('component.RightContent.logout'),
        okText: t('button.confirm'),
        cancelText: t('button.cancel'),
        onOk: () => {
            userStore.logout().then(() => {
                router.push({
                    name: 'login',
                })
            })
        },
    })
}

/**
 * 修改资料
 */

function handleOpen() {
    const { name, phone } = userInfo.value || {}
    Modal.info({
        title: '我的账号',
        content: h('dl', [h('dt', '姓名'), h('dd', name), h('dt', '登录手机号'), h('dd', phone)]),
    })
}

/**
 * 切换语言
 */

function handleLang(lang) {
    storage.local.setItem(conf('storage.lang'), lang)
    locale.value = lang
    current.value = lang
    location.reload()
}
/**
 * 配置
 */
function handleConfig() {
    emit('config')
}
</script>

<style lang="less" scoped>
.basic-header {
    height: v-bind('config.headerHeight + "px"');
    line-height: 1;
    position: sticky;
    top: 0;
    display: flex;
    align-items: center;
    padding-inline: 16px;
    // box-shadow: 0 1px 4px rgba(0, 21, 41, 0.08);

    &__menu-btn {
        flex-shrink: 0;
        margin-right: 8px;
        color: inherit;

        &:hover,
        &:focus {
            color: inherit;
        }
    }

    &__left {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        min-width: 0;

        :deep(.brand) {
            min-width: 0;
        }
    }

    &__center {
        flex: auto;
        min-width: 0;
    }

    &__right {
        flex-shrink: 0;
        margin: 0 0 0 auto;
        display: flex;
        align-items: center;
    }

    :deep(.ant-menu-horizontal) {
        border: none;
        line-height: v-bind('config.headerHeight + "px"');
    }

    &--light {
        background: #fff;
    }

    &--dark {
        color: #fff;

        :deep(.action-btn) {
            &:hover {
                background: #252a3d;
            }
        }
    }

    :deep(.basic-menu) {
        .basic-menu__title {
            .ant-badge {
                margin-top: -2px;
            }
        }
    }
}
</style>
