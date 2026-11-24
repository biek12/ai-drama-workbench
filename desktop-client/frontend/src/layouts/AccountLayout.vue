<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue'
import SectionTabs from '../components/SectionTabs.vue'
import { RouteName } from '../router/names'

const tabs = [
  { name: RouteName.accountLicense, label: '授权与设备' },
  { name: RouteName.accountWallet, label: '额度与账单' },
]
</script>

<template>
  <PageHeading title="授权与额度" />
  <SectionTabs :items="tabs" />
  <RouterView v-slot="{ Component }">
    <Transition name="page" mode="out-in">
      <component :is="Component" />
    </Transition>
  </RouterView>
</template>
