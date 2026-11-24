/** @type {Record<string, { default: import('vue').Component }>} */
const modules = import.meta.glob('./*.vue', { eager: true })

/** @type {Record<string, import('vue').Component>} */
const globalComponents = {}

for (const [file, module] of Object.entries(modules)) {
  globalComponents[file.slice(2, -4)] = module.default
}

export default globalComponents
