import { fileURLToPath, URL } from 'node:url'
import { relative } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import { defineConfig, normalizePath } from 'vite'

const appearanceModules = new Set(['src/styles/theme.ts', 'src/stores/appearance.ts'])

/** @type {import('vite').Plugin} */
const reloadAppearance = {
  name: 'reload-appearance',
  apply: 'serve',
  handleHotUpdate({ file, server }) {
    if (!appearanceModules.has(normalizePath(relative(server.config.root, file)))) return
    // 已创建的 Pinia 外观实例仍持有原主题表，局部替换会使选择器与页面使用不同的主题表。
    server.ws.send({ type: 'full-reload', path: '*' })
    return []
  },
}

export default defineConfig({
  base: './',
  publicDir: 'public',
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [reloadAppearance, vue(), UnoCSS(), tailwindcss()],
  server: { host: '127.0.0.1', port: 8080, strictPort: true },
})
