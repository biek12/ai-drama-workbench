<template>
    <div>
        <a-page-header
            style="border: 1px solid rgb(235, 237, 240)"
            title="自定义框架"
            @back="() => null" />
        <div class="content">
            <router-view />
        </div>
    </div>
</template>

<script setup>
defineOptions({
    name: 'CustomLayout',
})
</script>

<style lang="less" scoped>
.content {
    width: min(1000px, 100%);
    max-width: 100%;
    margin: 0 auto;
    padding: 16px;
    box-sizing: border-box;

    @media (max-width: 767px) {
        padding: 8px;
    }

    :deep(.ant-page-header[main]) {
        margin: -16px -16px 16px;

        @media (max-width: 767px) {
            margin: -8px -8px 12px;
        }
    }
}
</style>
