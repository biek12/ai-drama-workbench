import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const browserPath = [
  process.env.CHROMIUM_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((candidate) => candidate && existsSync(candidate))
assert.ok(browserPath, '找不到 Chromium 浏览器。请设置 CHROMIUM_PATH 指向 Chrome、Edge 或 Chromium。')

const tempParent = await realpath(tmpdir())
const temp = await mkdtemp(path.join(tempParent, 'drama-appearance-'))
const fixture = path.join(temp, 'app')
const frontend = path.join(fixture, 'public', 'dist')
const profile = path.join(temp, 'profile')
const documents = path.join(temp, 'documents')
const desktopBinary = require('electron')

async function waitFor(read, label) {
  const deadline = Date.now() + 12_000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await delay(80)
  }
  throw new Error('等待超时：' + label)
}

async function connect(profilePath, child) {
  const target = await waitFor(async () => {
    if (child.exitCode !== null) throw new Error('检查进程提前退出，退出码 ' + child.exitCode)
    try {
      const [port] = (await readFile(path.join(profilePath, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)
      const pages = await fetch('http://127.0.0.1:' + Number(port) + '/json/list', { signal: AbortSignal.timeout(1500) }).then((result) => result.json())
      return pages.find(({ type }) => type === 'page')
    } catch {
      return undefined
    }
  }, 'DevTools 本地连接')
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })

  let sequence = 0
  const pending = new Map()
  const errors = []
  socket.addEventListener('message', ({ data }) => {
    const response = JSON.parse(data)
    if (response.method === 'Runtime.exceptionThrown') {
      const { exceptionDetails } = response.params
      errors.push(exceptionDetails.exception?.description || exceptionDetails.text)
    }
    const callback = pending.get(response.id)
    if (!callback) return
    pending.delete(response.id)
    if (response.error) callback.reject(new Error(response.error.message))
    else callback.resolve(response.result)
  })
  socket.addEventListener('close', () => {
    for (const callback of pending.values()) callback.reject(new Error('DevTools 已关闭'))
    pending.clear()
  })

  function command(method, params = {}) {
    const id = ++sequence
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async function evaluate(expression) {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }

  async function wait(expression, label = expression) {
    return waitFor(() => evaluate(expression), label)
  }

  async function mouse(type, x, y, pressed = false) {
    await command('Input.dispatchMouseEvent', {
      type, x, y, button: type === 'mouseMoved' && !pressed ? 'none' : 'left', buttons: pressed ? 1 : 0, clickCount: 1,
    })
  }

  async function click(expression, targetFraction = 0.5) {
    const [x, y] = await wait('(() => { const element = ' + expression + '; if (!element?.getClientRects().length) return; ' +
      'const box = element.getBoundingClientRect(); const x = box.x + box.width / 2; ' +
      'const y = box.y + box.height * ' + targetFraction + '; ' +
      'if (element.contains(document.elementFromPoint(x, y))) return [x, y]; })()')
    await mouse('mousePressed', x, y, true)
    await mouse('mouseReleased', x, y)
  }

  return { command, evaluate, wait, mouse, click, errors, close: () => socket.close() }
}

function element(selector) {
  return 'document.querySelector(' + JSON.stringify(selector) + ')'
}

function textElement(selector, label) {
  return 'Array.from(document.querySelectorAll(' + JSON.stringify(selector) + ')).find(element => ' +
    'element.getClientRects().length && element.textContent.replace(/\\s/g, "") === ' + JSON.stringify(label.replace(/\s/g, '')) + ')'
}

async function configureDesktop(client) {
  const workDir = path.join(temp, '素材')
  const outputDir = path.join(temp, '成片')
  const draftDir = path.join(temp, '剪映草稿')
  const episodes = path.join(workDir, '用于验证长文件名滚动的示例剧目')
  await Promise.all([episodes, outputDir, draftDir].map((dir) => mkdir(dir, { recursive: true })))
  await Promise.all(Array.from({ length: 72 }, (_, index) =>
    writeFile(path.join(episodes, '用于验证超长分集名称是否会使列表横向溢出的剧目-第' + (index + 1) + '集.mp4'), 'fixture')))
  await cp(path.join(root, 'public/images/logo.png'), path.join(episodes, '海报.png'))
  await writeFile(path.join(episodes, '简介.txt'), '久别重逢的几位故友沿着旧街寻找一封迟到的信。')
  await writeFile(path.join(episodes, '原著.txt'), '本剧改编自小说《旧街来信》\n原著作者：李青')
  const directories = JSON.stringify({ workDir, outputDir, draftDir })
  const result = await client.evaluate('(async () => { const {invoke} = window.electron.ipcRenderer; ' +
    'const current = await invoke("controller/settings/get"); if (current.error) return current; ' +
    'return invoke("controller/settings/update", { expectedRevision: current.data.revision, values: {...current.data.values, ...' + directories + '} }); })()')
  assert.equal(result.error, undefined, JSON.stringify(result.error))
}

async function chooseTheme(client, name) {
  const trigger = element('.appearance-picker')
  await client.wait(trigger + '?.getAttribute("aria-expanded") === "false"', '上一次主题菜单已关闭')
  await client.click(trigger)
  const option = element('.ant-popover:not(.ant-popover-hidden) [data-theme-choice="' + name + '"]')
  await client.wait('(() => { const button = ' + option + '; const popup = button?.closest(".ant-popover"); ' +
    'return Boolean(button?.getClientRects().length) && !popup.getAnimations().length && !/-(?:appear|enter|leave)\\b/.test(popup.className); })()',
    name + ' 主题选项已展开')
  await client.click(option, 0.35)
}

async function checkPalette(client, name, desktop) {
  await client.wait('document.documentElement.dataset.theme === ' + JSON.stringify(name), name + ' 主题应用')
  await client.mouse('mouseMoved', 4, 90)
  const snapshot = '(() => { ' +
    'const colors = getComputedStyle(document.documentElement); const token = (name) => { const node = document.createElement("i"); ' +
    'node.style.color = colors.getPropertyValue(name); document.body.append(node); const color = getComputedStyle(node).color; node.remove(); return color; }; ' +
    'const background = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor; ' +
    'const page = document.querySelector(".page-content"); ' +
    'const ant = document.querySelector(".header-actions .ant-btn:not(.ant-btn-text)"); ' +
    'return { page: getComputedStyle(page).backgroundColor, paper: token("--paper"), ant: getComputedStyle(ant).backgroundColor, surface: token("--surface"), ' +
    'navigation: background(".workbench-header"), ' +
    'titlebar: document.querySelector(".titlebar") ? background(".titlebar") : null, chrome: token("--chrome"), ' +
    'scrollbar: getComputedStyle(page).scrollbarColor, thumb: token("--scrollbar-thumb"), width: getComputedStyle(page).scrollbarWidth, ' +
    'modal: document.querySelector(".ant-modal-content") ? background(".ant-modal-content") : null, scheme: colors.colorScheme }; })()'
  const buttonBackground = (state) => name === 'glow' ? 'rgba(0, 0, 0, 0)' : state.surface
  const canvas = (state) => name === 'glow' ? 'rgba(0, 0, 0, 0)' : state.paper
  const state = await waitFor(async () => {
    const current = await client.evaluate(snapshot)
    return current.page === canvas(current) && current.ant === buttonBackground(current) ? current : undefined
  }, name + ' 页面与组件配色')
  assert.equal(state.ant, buttonBackground(state), name + ' Ant Design 控件')
  assert.equal(state.navigation, canvas(state), name + ' 顶部导航')
  assert.equal(state.width, 'thin', name + ' 滚动条宽度')
  assert.match(state.scrollbar, new RegExp('^' + state.thumb.replace(/[()]/g, '\\$&') + ' rgba\\(0, 0, 0, 0\\)$'), name + ' 滚动条颜色')
  assert.equal(state.scheme, ['dark', 'midnight', 'violet'].includes(name) ? 'dark' : 'light', name + ' 原生控件配色')
  if (desktop) assert.equal(state.titlebar, 'rgba(0, 0, 0, 0)', name + ' Electron 窗口按钮背景跟随顶栏')
  return state
}

async function checkSoftglass(client, backgrounds) {
  const softglassThemes = [
    ['softglass-light', 'light'],
    ['softglass-dark', 'dark'],
    ['softglass-color', 'dark'],
    ['softglass-wallpaper', 'dark'],
  ]
  for (const [name, expectedScheme] of softglassThemes) {
    await chooseTheme(client, name)
    const state = await waitFor(async () => {
      const current = await client.evaluate('(() => { ' +
        'const root = document.documentElement; ' +
        'const card = document.querySelector(".overview-card"); ' +
        'const appShell = document.querySelector(".app-shell"); ' +
        'const page = document.querySelector(".page-content"); ' +
        'const csRoot = getComputedStyle(root); ' +
        'const csCard = card ? getComputedStyle(card) : null; ' +
        'const node = document.createElement("i"); node.style.color = csRoot.getPropertyValue("--paper"); document.body.append(node); ' +
        'const paper = getComputedStyle(node).color; node.remove(); ' +
        'return { ' +
          'theme: root.dataset.theme, material: root.dataset.material, scheme: root.dataset.scheme, ' +
          'colorScheme: csRoot.colorScheme, radiusLg: csRoot.getPropertyValue("--radius-lg").trim(), ' +
          'shellBg: appShell ? getComputedStyle(appShell).backgroundImage : "", ' +
          'pageBg: page ? getComputedStyle(page).backgroundColor : "", ' +
          'cardBackdrop: csCard ? (csCard.backdropFilter || csCard.webkitBackdropFilter || "none") : "none", ' +
          'cardTintR: card ? card.style.getPropertyValue("--tint-r").trim() : "" , ' +
          'paper, hasAuto: Boolean(document.querySelector("[data-theme-choice=\\"softglass-auto\\"]")) ' +
        '}; })()')
      return current.theme === name && current.material === 'softglass' && current.cardTintR !== '' && current.pageBg === 'rgba(0, 0, 0, 0)'
        ? current : undefined
    }, name + ' 柔光玻璃渲染')
    assert.equal(state.hasAuto, false, name + ' 不应再出现柔光自动项')
    assert.equal(state.scheme, expectedScheme, name + ' data-scheme')
    assert.equal(state.colorScheme, expectedScheme, name + ' colorScheme')
    assert.equal(state.radiusLg, '18px', name + ' 圆角体系')
    assert.match(state.shellBg, /radial-gradient/, name + ' 注入 --shell-light')
    assert.equal(state.pageBg, 'rgba(0, 0, 0, 0)', name + ' 内容底保持透明透出背景光晕')
    assert.notEqual(state.cardBackdrop, 'none', name + ' 卡片启用 backdrop-filter')
    assert.ok(!backgrounds.has(state.paper), name + ' 配色需要独立的页面背景')
    backgrounds.add(state.paper)
  }

  await chooseTheme(client, 'glow')
  await client.wait('document.documentElement.dataset.theme === "glow" && !document.documentElement.dataset.material && !document.documentElement.dataset.scheme && document.documentElement.style.getPropertyValue("--shell-light") === "" && !document.querySelector(".sg-surface")',
    '切回 glow 后清理柔光玻璃残留属性与内联样式')
  assert.match(await client.evaluate('getComputedStyle(document.querySelector(".app-shell")).backgroundImage'),
    /radial-gradient/, '切回 glow 后恢复原有渐变背景')
}

async function checkActivation(client, expectedTheme) {
  await client.wait('Boolean(document.querySelector(".activation-card"))', '激活页')
  assert.equal(await client.evaluate('document.documentElement.dataset.theme'), expectedTheme, '激活页应用当前主题')
  assert.equal(await client.evaluate('Boolean(document.querySelector(".activation-screen .appearance-picker"))'), false, '激活页没有主题入口')
  if (expectedTheme === 'softglass-dark') {
    assert.equal(await client.evaluate('document.documentElement.dataset.material'), 'softglass', '激活页启用柔光玻璃材质')
    assert.equal(await client.evaluate('document.documentElement.dataset.scheme'), 'dark', '激活页使用深色配色')
    assert.match(await client.evaluate('getComputedStyle(document.querySelector(".activation-card")).backdropFilter'), /blur\(/, '激活卡片应用玻璃模糊')
  }
}

async function checkClient(client, url, desktop) {
  await client.command('Page.enable')
  await client.command('Runtime.enable')
  await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  if (!desktop) {
    await client.command('Page.navigate', { url })
    await checkActivation(client, 'softglass-dark')
    await client.click(textElement('button', '进入原型预览'))
  } else {
    await client.wait('typeof window.electron?.ipcRenderer?.invoke === "function"', 'Electron preload')
    await checkActivation(client, 'softglass-dark')
    await configureDesktop(client)
    await client.evaluate('sessionStorage.setItem("drama-workbench.preview", "active"); history.replaceState(null, "", "#/")')
    await client.command('Page.reload')
  }

  await client.wait('Boolean(document.querySelector(".page-content .page-heading"))', '工作台首页')
  await client.wait('document.querySelector(".brand-icon")?.naturalWidth > 0', '工作台图标')
  if (desktop) {
    assert.ok(await client.evaluate('(() => { const header = document.querySelector(".workbench-header"); ' +
      'const bounds = header.getBoundingClientRect(); return bounds.top === 0 && bounds.height >= 56 ' +
      '&& header.contains(document.querySelector(".titlebar .is-close")) ' +
      '&& header.contains(document.querySelector(".breadcrumb")); })()'), '品牌、面包屑和窗口操作共用顶部一行')
    await client.click(element('.titlebar .is-close'))
    await client.click(textElement('.ant-modal button', '取消'))
  }
  assert.equal(await client.evaluate('document.documentElement.dataset.theme'), 'softglass-dark', '工作台默认使用柔光玻璃深色')
  if (!desktop) {
    await chooseTheme(client, 'light')
    await client.wait('document.documentElement.dataset.theme === "light"', '工作台切换到浅色')
    await client.click(textElement('.header-actions button', '退出预览'))
    await checkActivation(client, 'light')
    await client.click(textElement('button', '进入原型预览'))
    await client.wait('document.documentElement.dataset.theme === "light"', '返回工作台后继续使用浅色')
  }
  assert.ok(await client.evaluate('document.querySelector(".sidebar-help > :first-child").matches(".appearance-picker")'), '主题入口位于设置与支持入口之前')
  await chooseTheme(client, 'light')
  const light = await checkPalette(client, 'light', desktop)
  const backgrounds = new Set([light.paper])
  for (const name of ['mist', 'pine', 'midnight', 'violet', 'warm', 'glow']) {
    await chooseTheme(client, name)
    const state = await checkPalette(client, name, desktop)
    assert.ok(!backgrounds.has(state.paper), name + ' 配色需要独立的页面背景')
    backgrounds.add(state.paper)
  }
  const glowHome = await client.evaluate('(() => { const styles = (selector) => getComputedStyle(document.querySelector(selector)); ' +
    'return { background: styles(".app-shell").backgroundImage, overview: styles(".overview-card.panel-signal").backgroundImage, ' +
    'radius: styles(".overview-card").borderTopLeftRadius, primary: styles(".page-heading .ant-btn-primary").borderTopLeftRadius, ' +
    'secondary: styles(".header-actions a.ant-btn").borderTopLeftRadius }; })()')
  assert.match(glowHome.background, /radial-gradient/, '柔光沿窗口使用连续的渐变背景')
  assert.match(glowHome.overview, /radial-gradient/, '柔光概览卡有渐变')
  assert.equal(glowHome.radius, '18px', '柔光概览卡圆角')
  assert.equal(glowHome.primary, '999px', '柔光主操作圆角')
  assert.notEqual(glowHome.secondary, '999px', '柔光次操作保留控件圆角')
  assert.ok(await client.evaluate('(() => { const group = document.querySelector(".home-overview"); ' +
    'return Math.abs(group.lastElementChild.getBoundingClientRect().right - group.getBoundingClientRect().right) < 2; })()'),
    '首页概览卡随实际数量排满当行')
  await chooseTheme(client, 'dark')
  const dark = await checkPalette(client, 'dark', desktop)
  backgrounds.add(dark.paper)
  assert.notEqual(dark.paper, light.paper)
  assert.notEqual(dark.thumb, light.thumb)
  assert.equal(await client.evaluate('getComputedStyle(document.querySelector(".page-content")).backgroundImage'), 'none')
  assert.equal(await client.evaluate('getComputedStyle(document.documentElement).getPropertyValue("--radius-lg").trim()'), '10px')
  if (desktop) assert.notEqual(dark.chrome, light.chrome)
  await checkSoftglass(client, backgrounds)

  await client.click(textElement('a.sidebar-link', '剧本逆向工厂'))
  await client.wait('Boolean(document.querySelector(".factory-table tbody .factory-name"))', '逆向工厂剧目表载入')
  await chooseTheme(client, 'glow')
  await checkPalette(client, 'glow', desktop)
  const factoryLayout = '(() => { const find = s => document.querySelector(s), table = find(".library-table-wrap"), ' +
    'page = find(".page-content"), footer = find(".library-pagination"), head = find(".factory-table thead"), ' +
    'bounds = e => e.getBoundingClientRect(); return { height: table.clientHeight, scrollHeight: table.scrollHeight, ' +
    'headerTop: bounds(head).top, tableBottom: bounds(table).bottom, tableContentBottom: bounds(find(".factory-table table")).bottom, ' +
    'footerTop: bounds(footer).top, footerBottom: bounds(footer).bottom, pageClient: page.clientHeight, pageScroll: page.scrollHeight, ' +
    'availableBottom: bounds(page).bottom - parseFloat(getComputedStyle(page).paddingBottom) }; })()'
  const normalFactory = await client.evaluate(factoryLayout)
  assert.ok(Math.abs(normalFactory.footerBottom - normalFactory.availableBottom) <= 2, '逆向工厂占满页面剩余高度')
  const filterFactory = (value) => client.evaluate('(() => { const input = document.querySelector(".library-search input"); ' +
    'input.value = ' + JSON.stringify(value) + '; input.dispatchEvent(new Event("input", { bubbles: true })); })()')
  const singleTitle = await client.evaluate('document.querySelector(".factory-name a").textContent.trim()')
  await filterFactory(singleTitle)
  await client.wait('document.querySelectorAll(".factory-table tr.ant-table-row").length === 1', '筛选为一条剧目')
  const singleFactory = await client.evaluate(factoryLayout)
  assert.ok(Math.abs(singleFactory.footerBottom - singleFactory.availableBottom) <= 2, '单行也占满页面剩余高度')
  assert.ok(Math.abs(singleFactory.tableBottom - singleFactory.footerTop) <= 2, '表格区延伸到分页上方')
  assert.ok(singleFactory.tableBottom > singleFactory.tableContentBottom, '保留正常行高，以表格留白填充剩余空间')
  assert.equal(singleFactory.height, singleFactory.scrollHeight, '单行不产生纵向滚动')
  await filterFactory('')
  await client.wait('document.querySelector(".library-search input").value === ""', '清除筛选')
  await client.wait('(() => { const head = document.querySelector(".factory-table th"); ' +
    'const table = document.querySelector(".factory-table .ant-table"); ' +
    'const color = token => { const node = document.createElement("div"); node.style.backgroundColor = "var(" + token + ")"; ' +
    'document.body.append(node); const result = getComputedStyle(node).backgroundColor; node.remove(); return result; }; ' +
    'return getComputedStyle(head).borderTopLeftRadius === "4px" && getComputedStyle(head).backgroundColor === color("--surface-alt") && ' +
    'getComputedStyle(table).backgroundColor === color("--surface"); })()', '逆向工厂保留表格底色和收紧后的表头圆角')
  if (!desktop) {
    await client.command('Emulation.setDeviceMetricsOverride', { width: 1360, height: 460, deviceScaleFactor: 1, mobile: false })
    await client.wait('innerHeight === 460 && Math.abs(document.querySelector(".page-content").getBoundingClientRect().bottom - 460) <= 1',
      '逆向工厂矮窗口')
    const compact = await client.evaluate(factoryLayout)
    assert.ok(compact.height > 0 && compact.height < compact.scrollHeight, '满表时表格按页面剩余高度收缩')
    assert.equal(compact.pageClient, compact.pageScroll, '只滚动表格区域')
    assert.ok(Math.abs(compact.footerBottom - compact.availableBottom) <= 2, '分页留在表格滚动区外')
    await client.evaluate('document.querySelector(".library-table-wrap").scrollTop = 80')
    await client.wait('document.querySelector(".library-table-wrap").scrollTop > 0', '剧目表格滚动')
    assert.ok(Math.abs((await client.evaluate(factoryLayout)).headerTop - compact.headerTop) <= 1, '表头保持可见')
    await client.command('Emulation.clearDeviceMetricsOverride')
    await client.wait('innerHeight !== 460', '恢复窗口高度')
  }

  assert.equal(await client.evaluate(`Boolean(document.querySelector('.legacy-menu, a[href^="#/production"]'))`), false,
    '侧栏已移除旧版工具及入口')
  for (const path of ['/production', '/production/transcode', '/production/transcode/new',
    '/production/dramas/demo', '/production/dramas/demo/storyboard', '/production/erase', '/production/draft']) {
    await client.evaluate('window.previousResult = document.querySelector(".ant-result-title"); ' +
      'location.hash = ' + JSON.stringify('#' + path))
    await client.wait('location.hash === ' + JSON.stringify('#' + path) +
      ' && document.querySelector(".ant-result-title") !== window.previousResult' +
      ' && document.querySelector(".ant-result-title")?.textContent === "找不到这个页面"', path + ' 已下线')
  }

  await client.click(textElement('a.sidebar-link', '任务中心'))
  await client.wait('Boolean(document.querySelector(".task-list-panel"))', '任务中心')
  if (!desktop) {
    await client.click(element('a.task-details-link[href*="DEMO-001"]'))
    await client.click(textElement('[role=tab]', '处理结果'))
    await client.wait('document.querySelector(".ant-descriptions")?.textContent.includes("转码成片")', '仍可打开转码任务结果')
    assert.equal(await client.evaluate('document.querySelector(".page-content").textContent.includes("制作工程图")'), false,
      '历史结果已移除制作工程图入口')
  }

  await client.click(textElement('a.sidebar-link', '分镜画布创作台'))
  await client.wait('Boolean(document.querySelector(".canvas-studio .template-card"))', '新版分镜画布入口')
  await client.click(element('.template-card'))
  await client.wait('Boolean(document.querySelector(".create-form")?.getClientRects().length)', '新建画布弹窗')
  const glow = await checkPalette(client, 'glow', desktop)
  assert.equal(glow.modal, glow.surface, '柔光画布弹窗采用主题底色')
  if (desktop) {
    await client.click(textElement('.ant-modal-footer button', '取消'))
  } else {
    await client.click(textElement('.ant-modal-footer button', '创建画布'))
    await client.wait('location.hash.startsWith("#/storyboards/") && Boolean(document.querySelector(".canvas-editor .shot-card"))', '打开新版画布编辑器')
  }

  await client.command('Page.reload')
  await client.wait(desktop ? 'Boolean(document.querySelector(".canvas-studio"))' :
    'Boolean(document.querySelector(".canvas-editor .shot-card"))', '重载后恢复新版画布页面')
  await checkPalette(client, 'glow', desktop)

  await chooseTheme(client, 'system')
  for (const value of ['dark', 'light']) {
    await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] })
    await checkPalette(client, value, desktop)
  }
  if (desktop) {
    await chooseTheme(client, 'dark')
    await checkPalette(client, 'dark', true)
  }
  assert.deepEqual(client.errors, [], '渲染进程异常')
  console.log((desktop ? 'Electron 桌面端' : 'Chromium 浏览器') + '通过八套配色、弹窗、滚动条、持久化、跟随系统和旧路由下线检查。')
}

async function checkAfterRestart(client) {
  await checkActivation(client, 'dark')
  await client.click(textElement('button', '本机设置'))
  await client.wait('document.documentElement.dataset.theme === "dark" && ' +
    'document.querySelector(".appearance-picker")?.getAttribute("aria-label") === "切换主题，当前深色"', '完整重启后工作台恢复此前保存的深色主题')
  console.log('Electron 重启后，激活页和本机设置均使用此前保存的深色主题。')
}

async function stop(child, client) {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve))
    if (client) void client.command('Browser.close').catch(() => undefined)
    await Promise.race([exited, delay(1000)])
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
  client?.close()
}

async function runClient(binary, args, profilePath, check, desktop = false) {
  const child = spawn(binary, args, { cwd: desktop ? fixture : root, stdio: 'ignore', windowsHide: true })
  let client
  try {
    client = await connect(profilePath, child)
    await check(client)
  } finally {
    await stop(child, client)
  }
}

async function checkThemeHotReload() {
  const devRoot = path.join(fixture, 'appearance-dev')
  const themeFile = path.join(devRoot, 'src/styles/theme.ts')
  await mkdir(path.dirname(themeFile), { recursive: true })
  await cp(path.join(root, 'frontend/uno.config.ts'), path.join(devRoot, 'uno.config.ts'))
  await writeFile(themeFile, 'export const selection = "before"\n')
  await writeFile(path.join(devRoot, 'index.html'), '<!doctype html><body><script type="module" src="/src/probe.js"></script></body>')
  await writeFile(path.join(devRoot, 'src/probe.js'),
    'import { selection } from "./styles/theme.ts"\n' +
    'document.body.dataset.selection = selection\n' +
    'window.appearanceInstance = crypto.randomUUID()\n' +
    'if (import.meta.hot) import.meta.hot.accept("./styles/theme.ts", module => { document.body.dataset.selection = module.selection })\n')

  const frontendRoot = path.join(root, 'frontend')
  process.chdir(frontendRoot)
  try {
    const { createServer } = await import('vite')
    const dev = await createServer({
      root: devRoot, configFile: path.join(frontendRoot, 'vite.config.js'), logLevel: 'error',
      server: { port: 0, strictPort: false },
    })
    try {
      let connected = false
      dev.ws.on('connection', () => { connected = true })
      await dev.listen()
      const url = dev.resolvedUrls.local[0]
      const devProfile = path.join(temp, 'appearance-dev-browser')
      await runClient(browserPath, ['--headless=new', '--no-first-run', '--remote-debugging-port=0',
        '--user-data-dir=' + devProfile, 'about:blank'], devProfile, async (client) => {
        await client.command('Page.navigate', { url })
        const original = await client.wait('window.appearanceInstance', '外观开发环境首次载入')
        await waitFor(() => connected, 'Vite 热更新连接')
        await writeFile(themeFile, 'export const selection = "after"\n')
        await client.wait('document.body?.dataset.selection === "after" && window.appearanceInstance !== ' + JSON.stringify(original),
          '主题表变更后重载整个界面')
      })
    } finally {
      await dev.close()
    }
  } finally {
    process.chdir(root)
  }
  console.log('Vite 开发模式更新主题表时会重新载入界面。')
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  const name = path.resolve(frontend, '.' + (url.pathname === '/' ? '/index.html' : url.pathname))
  if (!name.startsWith(frontend + path.sep)) {
    response.writeHead(404).end()
    return
  }
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }
  try {
    const data = await readFile(name)
    response.writeHead(200, { 'content-type': types[path.extname(name)] ?? 'application/octet-stream' }).end(data)
  } catch {
    response.writeHead(404).end()
  }
})

try {
  await mkdir(documents)
  // 使用本次前端构建和正式 Electron 主进程。隔离窗口、测试资料和账户配置。
  process.chdir(path.join(root, 'frontend'))
  try {
    const { build } = await import('vite')
    await build({ logLevel: 'error', build: { outDir: frontend } })
  } finally {
    process.chdir(root)
  }
  await cp(path.join(root, 'public/electron'), path.join(fixture, 'public/electron'), { recursive: true })
  await cp(path.join(root, 'public/images'), path.join(fixture, 'public/images'), { recursive: true })
  await symlink(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(path.join(fixture, 'package.json'), JSON.stringify({ name: 'drama-workbench-appearance', main: 'smoke.cjs', version: '1.0.0' }))
  await writeFile(path.join(fixture, 'smoke.cjs'),
    'const { app } = require("electron");\n' +
    'app.setPath("userData", ' + JSON.stringify(profile) + ');\n' +
    'app.setPath("documents", ' + JSON.stringify(documents) + ');\n' +
    'app.on("browser-window-created", (_event, window) => { window.setSkipTaskbar(true); window.setOpacity(0); window.setFocusable(false); });\n' +
    'require("./public/electron/main.js");\n')
  await mkdir(profile)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port
  const browserProfile = path.join(temp, 'browser')
  await runClient(browserPath, ['--headless=new', '--no-first-run', '--disable-extensions', '--remote-debugging-port=0',
    '--user-data-dir=' + browserProfile, '--window-size=1440,940', 'about:blank'], browserProfile, (client) => checkClient(client, url, false))
  const desktopArgs = [fixture, '--env=prod', '--remote-debugging-port=0', '--user-data-dir=' + profile]
  await runClient(desktopBinary, desktopArgs, profile, (client) => checkClient(client, undefined, true), true)
  await runClient(desktopBinary, desktopArgs, profile, checkAfterRestart, true)
  await checkThemeHotReload()
} finally {
  server.close()
  const resolved = await realpath(temp)
  if (path.dirname(resolved) === tempParent && path.basename(resolved).startsWith('drama-appearance-')) {
    await rm(path.join(fixture, 'node_modules'), { force: true })
    await rm(resolved, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
  }
}
