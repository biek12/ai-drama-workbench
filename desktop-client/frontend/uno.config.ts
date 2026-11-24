import { defineConfig } from 'unocss'

export default defineConfig({
  presets: [],
  rules: [
    [
      'workbench-grid',
      {
        display: 'grid',
        gap: '16px',
        'grid-template-columns': 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
      },
    ],
  ],
})
