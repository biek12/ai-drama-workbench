<template>
    <a-layout-content
        class="basic-content"
        :style="{ '--content-margin': config.mainMargin + 'px' }">
        <router-view v-slot="{ Component, route }">
            <keep-alive :include="cpCacheList">
                <component
                    v-if="cpKeepAlive"
                    :is="Component"
                    :key="route.name"></component>
            </keep-alive>
        </router-view>
        <iframe-view></iframe-view>
    </a-layout-content>
</template>

<script setup>
import { computed } from 'vue'
import { useMultiTabStore } from '@/store'
import IframeView from './IframeView.vue'
import useAppStore from '../../store/modules/app'
import { storeToRefs } from 'pinia'

defineOptions({
    name: 'BasicContent',
})

const appStore = useAppStore()
const multiTabStore = useMultiTabStore()

const { config } = storeToRefs(appStore)

const cpCacheList = computed(() => multiTabStore.cacheList)
const cpKeepAlive = computed(() => multiTabStore.keepAlive)
</script>

<style lang="less" scoped>
.basic-content {
    margin: var(--content-margin);
    position: relative;
    min-width: 0;
    max-width: 100%;

    @media (max-width: 767px) {
        margin: 12px;
    }

    @media (max-width: 479px) {
        margin: 8px;
    }
}
</style>
