import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default [
  { ignores: ['node_modules/**', 'public/**', 'frontend/**', 'out/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['electron/**/*.ts', 'cmd/**/*.js', 'scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
]
