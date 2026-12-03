import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref, watchEffect } from 'vue'
import { createAntdTheme, themeRadius, themes, type ThemeName, type ThemePreference } from '../styles/theme'

const storageKey = 'drama-workbench.theme'
const defaultTheme = 'softglass-dark'

function parsePreference(value: string | null): ThemePreference {
  if (value === 'system') return value
  if (value === 'softglass-auto') return 'softglass-dark'
  return value && Object.hasOwn(themes, value) ? value as ThemeName : defaultTheme
}

export const useAppearanceStore = defineStore('appearance', () => {
  const systemScheme = window.matchMedia('(prefers-color-scheme: dark)')
  const systemDark = ref(systemScheme.matches)
  const preference = ref(parsePreference(localStorage.getItem(storageKey)))
  const resolved = computed(() => {
    if (preference.value === 'system') return systemDark.value ? 'dark' : 'light'
    return preference.value
  })
  const antdTheme = computed(() => createAntdTheme(resolved.value))

  function updateSystem(event: MediaQueryListEvent) {
    systemDark.value = event.matches
  }

  function updateFromStorage(event: StorageEvent) {
    if (event.storageArea === localStorage && (event.key === storageKey || event.key === null)) {
      preference.value = parsePreference(event.newValue)
    }
  }

  function setPreference(next: ThemePreference) {
    preference.value = next
    localStorage.setItem(storageKey, next)
  }

  systemScheme.addEventListener('change', updateSystem)
  window.addEventListener('storage', updateFromStorage)
  onScopeDispose(() => {
    systemScheme.removeEventListener('change', updateSystem)
    window.removeEventListener('storage', updateFromStorage)
  })

  // html 上的变量也覆盖挂载到 body 的菜单、下拉框和弹窗。
  watchEffect(() => {
    const root = document.documentElement
    const { palette, scheme } = themes[resolved.value]
    root.dataset.theme = resolved.value
    root.style.colorScheme = scheme
    // 柔光玻璃是「新增分支」：仅在 softglass-* 下挂材质开关，其余主题物理隔离
    if (resolved.value.startsWith('softglass')) {
      root.dataset.material = 'softglass'
      root.dataset.scheme = scheme
    } else {
      delete root.dataset.material
      delete root.dataset.scheme
    }
    for (const [property, color] of Object.entries(palette)) root.style.setProperty(property, color)
    for (const [size, pixels] of Object.entries(themeRadius(resolved.value))) root.style.setProperty('--radius-' + size, pixels + 'px')
  }, { flush: 'sync' })

  return { preference, resolved, systemDark, antdTheme, setPreference }
})
