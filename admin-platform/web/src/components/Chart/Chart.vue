<template>
    <div
        ref="chartRef"
        class="x-chart"></div>
</template>

<script setup>
import * as echarts from 'echarts'
import { markRaw, onBeforeUnmount, onMounted, ref, watch } from 'vue'

defineOptions({
    name: 'XChart',
})

/**
 * 图表
 * @property {object} options 配置信息
 * @property {number | string} width 宽
 * @property {number | string} height 高
 */
const props = defineProps({
    options: {
        type: Object,
        default: () => ({}),
    },
    width: {
        type: [Number, String],
        default: 'auto',
    },
    height: {
        type: [Number, String],
        default: 'auto',
    },
})

const emit = defineEmits(['init'])

const chart = ref(null)
const chartRef = ref()
let resizeObserver

watch(
    () => props.options,
    () => init(),
    {
        deep: true,
    }
)

onMounted(() => {
    init()
    // 容器尺寸随断点变化时同步重绘图表，避免窄屏下图形被裁切
    if (typeof ResizeObserver !== 'undefined' && chartRef.value) {
        resizeObserver = new ResizeObserver(() => chart.value?.resize())
        resizeObserver.observe(chartRef.value)
    }
})

onBeforeUnmount(() => {
    resizeObserver?.disconnect()
    chart.value?.dispose()
    chart.value = null
})

/**
 * 初始化
 * @private
 */
function init() {
    echarts.registerTheme('chart', {
        legend: {
            itemWidth: 14,
            itemHeight: 14,
        },
        bar: {
            barWidth: 30,
            backgroundStyle: {
                color: 'rgba(180, 180, 180, 0.2)',
            },
            showBackground: true,
        },
    })

    if (!chart.value) {
        chart.value = markRaw(
            echarts.init(chartRef.value, 'chart', {
                width: props.width,
                height: props.height,
            })
        )
    }

    setTimeout(() => {
        if (!chart.value) return
        chart.value.setOption(props.options, true)
        chart.value.resize()
        emit('init', chart.value)
    }, 100)
}
</script>

<style lang="less" scoped>
.x-chart {
    width: 100%;
    height: 100%;
}
</style>
