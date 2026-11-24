import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

/**
 * 轻量响应式断点检测。
 * 断点与 Ant Design / responsive.less 保持一致：
 * xs <576, sm >=576, md >=768, lg >=992, xl >=1200
 *
 * 使用 matchMedia，避免 resize 事件带来的高频重排；组件卸载时自动清理监听。
 */
export function useResponsive() {
    const queries = {
        xs: '(max-width: 575px)',
        sm: '(min-width: 576px)',
        md: '(min-width: 768px)',
        lg: '(min-width: 992px)',
        xl: '(min-width: 1200px)',
    }

    const flags = ref(
        typeof window === 'undefined'
            ? { xs: false, sm: true, md: true, lg: true, xl: true }
            : Object.fromEntries(Object.entries(queries).map(([key, query]) => [key, window.matchMedia(query).matches]))
    )

    const mediaLists = []
    const update = (key, event) => {
        flags.value = { ...flags.value, [key]: event.matches }
    }

    onMounted(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return
        Object.entries(queries).forEach(([key, query]) => {
            const list = window.matchMedia(query)
            const handler = (event) => update(key, event)
            if (list.addEventListener) list.addEventListener('change', handler)
            else list.addListener(handler)
            mediaLists.push({ list, handler })
        })
    })

    onBeforeUnmount(() => {
        mediaLists.forEach(({ list, handler }) => {
            if (list.removeEventListener) list.removeEventListener('change', handler)
            else list.removeListener(handler)
        })
    })

    return {
        screens: flags,
        isPhone: computed(() => flags.value.xs),
        isTablet: computed(() => flags.value.sm && !flags.value.lg),
        isMobile: computed(() => !flags.value.lg),
        isCompact: computed(() => !flags.value.xl),
    }
}

export default useResponsive
