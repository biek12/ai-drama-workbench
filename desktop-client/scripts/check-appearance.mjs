import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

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
const runFile = promisify(execFile)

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

async function checkOverviewHistory(client) {
  const dramaId = await client.evaluate('location.hash.split("/")[3]')
  assert.ok(dramaId, '获取桌面测试剧目标识')
  const artifact = path.join(temp, 'overview-versions')
  await mkdir(artifact)
  await cp(path.join(root, 'public/images/logo-32.png'), path.join(artifact, '海报.png'))
  await writeFile(path.join(artifact, '简介.txt'), '生成版本的简介，用于检查恢复旧版。')
  const runs = [['poster', ['海报.png']], ['synopsis', ['简介.txt']], ['title', undefined, ['旧街重逢']]]
    .map(([kind, files, titles]) => ({ id: 'appearance-history-' + kind, dramaId, kind, mode: 'ai', state: 'done',
      createdAt: new Date().toISOString(), files, titles, directory: artifact }))
  await runFile(desktopBinary, ['-e', `
    const { DatabaseSync } = require('node:sqlite')
    const store = new DatabaseSync(process.argv[1])
    store.exec('PRAGMA busy_timeout = 3000')
    const insert = store.prepare('INSERT INTO material_run (id, drama_id, created_at, state_json) VALUES (?, ?, ?, ?)')
    for (const run of JSON.parse(process.argv[2])) insert.run(run.id, run.dramaId, run.createdAt, JSON.stringify({ run }))
    store.close()
  `, path.join(profile, 'workbench-data', 'settings.sqlite'), JSON.stringify(runs)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true,
  })

  await client.click(textElement('.detail-navigation button', '刷新状态'))
  const visibleTitles = 'Array.from(document.querySelectorAll(".ant-modal-title")).filter(title => title.getClientRects().length)'
  const modal = (title) => visibleTitles + '.some(heading => heading.textContent.trim() === ' + JSON.stringify(title) +
    ' && !heading.closest(".ant-modal").getAnimations().length)'
  const close = () => client.wait(visibleTitles + '.length === 0', '弹窗关闭')
  await client.wait('document.querySelector(".synopsis-text")?.textContent.includes("生成版本")', '读取最新生成简介')
  await client.wait('document.querySelector(".poster-frame img")?.naturalWidth === 32', '读取最新生成海报')
  for (const [kind, option] of [['剧名', '旧街重逢'], ['简介', '源素材简介'], ['海报', '源素材海报']]) {
    await client.click(element('.overview button[aria-label="' + kind + '历史"]'))
    await client.wait(modal(kind + '历史'), kind + '历史弹窗')
    await client.click('Array.from(document.querySelectorAll(".version-option")).find(el => el.firstElementChild.textContent === ' + JSON.stringify(option) + ')')
    await client.click(textElement('.ant-modal-footer button:not(:disabled)', '使用此版本'))
    await close()
  }
  await client.click(textElement('.overview-resources button', '分析原小说'))
  await client.wait(modal('原小说资料'), '打开原小说资料')
  await client.wait('document.querySelector(".novel-match")?.textContent.includes("旧街来信")', '从本机署名资料识别原小说候选')
  await client.click(textElement('.novel-match button', '填入核对'))
  await client.click(textElement('.ant-modal-footer button:not(:disabled)', '确认并保存'))
  await close()
  await client.command('Page.reload')
  await client.wait('document.querySelector(".overview h1")?.textContent === "旧街重逢" && ' +
    'document.querySelector(".synopsis-text")?.textContent.includes("迟到的信") && ' +
    'document.querySelector(".poster-frame img")?.naturalWidth === 200 && ' +
    'document.querySelector(".overview-resources")?.textContent.includes("《旧街来信》")', '重新加载后保留选中的剧名、简介、海报和原著')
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

async function checkPalette(client, name, desktop, storyboard) {
  await client.wait('document.documentElement.dataset.theme === ' + JSON.stringify(name), name + ' 主题应用')
  await client.mouse('mouseMoved', 4, 90)
  const snapshot = '(() => { ' +
    'const colors = getComputedStyle(document.documentElement); const token = (name) => { const node = document.createElement("i"); ' +
    'node.style.color = colors.getPropertyValue(name); document.body.append(node); const color = getComputedStyle(node).color; node.remove(); return color; }; ' +
    'const background = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor; ' +
    'const page = document.querySelector(".story-workbench, .page-content"); const list = document.querySelector(".episode-nav") || page; ' +
    'const ant = document.querySelector(".workbench-toolbar .ant-btn, .header-actions .ant-btn:not(.ant-btn-text)"); ' +
    'return { page: getComputedStyle(page).backgroundColor, paper: token("--paper"), ant: getComputedStyle(ant).backgroundColor, surface: token("--surface"), inset: token("--surface-alt"), ' +
    'navigation: background(document.querySelector(".workbench-nav") ? ".workbench-nav" : ".workbench-header"), ' +
    'titlebar: document.querySelector(".titlebar") ? background(".titlebar") : null, chrome: token("--chrome"), ' +
    'scrollbar: getComputedStyle(list).scrollbarColor, thumb: token("--scrollbar-thumb"), width: getComputedStyle(list).scrollbarWidth, ' +
    'modal: document.querySelector(".ant-modal-content") ? background(".ant-modal-content") : null, scheme: colors.colorScheme }; })()'
  const buttonBackground = (state) => name === 'glow' ? storyboard ? state.inset : 'rgba(0, 0, 0, 0)' : state.surface
  const canvas = (state) => name === 'glow' ? 'rgba(0, 0, 0, 0)' : state.paper
  const state = await waitFor(async () => {
    const current = await client.evaluate(snapshot)
    return current.page === canvas(current) && current.ant === buttonBackground(current) ? current : undefined
  }, name + ' 页面与组件配色')
  assert.equal(state.ant, buttonBackground(state), name + ' Ant Design 控件')
  assert.equal(state.navigation, storyboard && name !== 'glow' ? state.surface : canvas(state), name + ' 顶部导航')
  assert.equal(state.width, 'thin', name + ' 滚动条宽度')
  assert.match(state.scrollbar, new RegExp('^' + state.thumb.replace(/[()]/g, '\\$&') + ' rgba\\(0, 0, 0, 0\\)$'), name + ' 滚动条颜色')
  assert.equal(state.scheme, ['dark', 'midnight', 'violet'].includes(name) ? 'dark' : 'light', name + ' 原生控件配色')
  if (desktop) assert.equal(state.titlebar, 'rgba(0, 0, 0, 0)', name + ' Electron 窗口按钮背景跟随顶栏')
  if (storyboard && state.modal) assert.equal(state.modal, state.surface, name + ' 弹窗')
  return state
}

async function checkRail(client) {
  const width = () => client.evaluate('document.querySelector(".episode-rail").getBoundingClientRect().width')
  const initial = await width()
  const [x, y] = await client.evaluate('(() => { const box = document.querySelector(".episode-divider").getBoundingClientRect(); return [box.x + box.width / 2, box.y + 40]; })()')
  assert.equal(await client.evaluate('document.elementFromPoint(' + x + ',' + y + ')?.className'), 'episode-divider', '鼠标命中分隔线')
  await client.mouse('mousePressed', x, y, true)
  await client.wait('Boolean(document.querySelector(".shot-workspace.is-resizing"))', '分隔线捕获指针')
  await client.mouse('mouseMoved', x + 130, y, true)
  await client.wait('Number(document.querySelector(".episode-divider").getAttribute("aria-valuenow")) === ' + (initial + 130))
  await client.mouse('mouseReleased', x + 130, y)
  await waitFor(async () => await width() === initial + 130, '鼠标拖宽分集栏')

  await client.mouse('mousePressed', x + 130, y, true)
  await client.wait('Boolean(document.querySelector(".shot-workspace.is-resizing"))', '分隔线再次捕获指针')
  await client.mouse('mouseMoved', x + 85, y, true)
  await client.wait('Number(document.querySelector(".episode-divider").getAttribute("aria-valuenow")) === ' + (initial + 85))
  await client.mouse('mouseReleased', x + 85, y)
  await waitFor(async () => await width() === initial + 85, '鼠标拖窄分集栏')

  await client.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 })
  await client.wait('Number(document.querySelector(".episode-divider").getAttribute("aria-valuenow")) === ' + (initial + 69))

  const overflow = await client.evaluate('(() => { const list = document.querySelector(".episode-nav"); const main = document.querySelector(".shot-main"); ' +
    'list.scrollTop = 160; return { listTop: list.scrollTop, mainTop: main.scrollTop, scrollWidth: list.scrollWidth, clientWidth: list.clientWidth, ' +
    'workbenchOverflow: getComputedStyle(document.querySelector(".story-workbench")).overflowY }; })()')
  assert.ok(overflow.listTop > 0, '长分集列表可纵向滚动')
  assert.equal(overflow.mainTop, 0, '分集和内容各自滚动')
  assert.equal(overflow.scrollWidth, overflow.clientWidth, '分集列表无横向滚动')
  assert.equal(overflow.workbenchOverflow, 'hidden', '取消演算台外层重复滚动')
  return initial + 69
}

async function checkClient(client, url, desktop) {
  await client.command('Page.enable')
  await client.command('Runtime.enable')
  await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  if (!desktop) {
    await client.command('Page.navigate', { url })
    await client.click(textElement('button', '进入原型预览'))
  } else {
    await client.wait('typeof window.electron?.ipcRenderer?.invoke === "function"', 'Electron preload')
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
  assert.ok(await client.evaluate('document.querySelector(".sidebar-help").firstElementChild.matches(".appearance-picker")'), '主题入口位于设置与支持列表最上方')
  const light = await checkPalette(client, 'light', desktop, false)
  const backgrounds = new Set([light.paper])
  for (const name of ['mist', 'pine', 'midnight', 'violet', 'warm', 'glow']) {
    await chooseTheme(client, name)
    const state = await checkPalette(client, name, desktop, false)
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
  const dark = await checkPalette(client, 'dark', desktop, false)
  assert.notEqual(dark.paper, light.paper)
  assert.notEqual(dark.thumb, light.thumb)
  assert.equal(await client.evaluate('getComputedStyle(document.querySelector(".page-content")).backgroundImage'), 'none')
  assert.equal(await client.evaluate('getComputedStyle(document.documentElement).getPropertyValue("--radius-lg").trim()'), '10px')
  if (desktop) assert.notEqual(dark.chrome, light.chrome)

  await client.click(textElement('a.sidebar-link', '剧目管理'))
  await client.wait('Boolean(document.querySelector(".library-table tbody .library-drama"))', '剧目列表载入')
  await chooseTheme(client, 'glow')
  await checkPalette(client, 'glow', desktop, false)
  const library = await client.evaluate('(() => { const table = document.querySelector(".library-table-wrap"); return { ' +
    'height: table.clientHeight, viewport: innerHeight, locationInPanel: Boolean(document.querySelector(".drama-library > .library-location")), ' +
    'emptySelectionBar: Boolean(document.querySelector(".library-selection")) }; })()')
  assert.ok(library.locationInPanel && !library.emptySelectionBar, '工作目录与剧目列表同属一处，且未勾选时收起批量操作')
  assert.ok(library.height < library.viewport / 2, '剧目少时列表高度随内容变化')
  const seams = await client.evaluate('(() => { const style = selector => getComputedStyle(document.querySelector(selector)); ' +
    'const shell = [".titlebar", ".workbench-header", ".sidebar", ".page-content"].filter(selector => document.querySelector(selector)); ' +
    'return { canvases: shell.map(selector => style(selector).backgroundColor), ' +
    'dividers: [".titlebar", ".workbench-header", ".brand", ".library-location", ".library-masthead", ".library-table th", ".library-table .ant-table-row td"] ' +
    '.filter(selector => document.querySelector(selector)).filter(selector => style(selector).borderBottomWidth !== "0px"), ' +
    'footer: style(".library-pagination").borderTopWidth, stat: style(".library-metrics > div").borderLeftWidth, ' +
    'banner: style(".library-masthead").backgroundColor, bannerGradient: style(".library-masthead").backgroundImage, ' +
    'column: getComputedStyle(document.querySelector(".library-table th:not(.ant-table-selection-column)"), "::before").display, ' +
    'brandDecoration: style(".brand-rec").display, headerButton: style(".header-actions .ant-btn-default").borderTopColor }; })()')
  assert.equal(new Set(seams.canvases).size, 1, '柔光的窗口、标题、侧栏和内容使用同一底色')
  assert.deepEqual(seams.dividers, [], '箭头处的横向接缝已去除')
  assert.equal(seams.footer, '0px')
  assert.equal(seams.stat, '0px')
  assert.equal(seams.banner, 'rgba(0, 0, 0, 0)')
  assert.equal(seams.bannerGradient, 'none')
  assert.equal(seams.column, 'none')
  assert.equal(seams.brandDecoration, 'none')
  assert.equal(seams.headerButton, 'rgba(0, 0, 0, 0)')
  await client.click(element('.library-table tbody .ant-checkbox-wrapper'))
  await client.wait('Boolean(document.querySelector(".library-selection"))', '选中剧目后出现批量操作')
  await client.click(textElement('.library-selection button', '清空'))
  await client.click(element('.library-table tbody .library-drama'))
  await client.wait('Boolean(document.querySelector(".episode-scroll")?.clientHeight)', '列表内展开分集')
  const episodeCount = 'document.querySelectorAll(".episode-table tbody .mono").length'
  await client.wait(episodeCount + ' === 8', '普通窗口默认显示 8 集')
  assert.ok(await client.evaluate('document.querySelector(".library-table .ant-table-thead th:last-child").getBoundingClientRect().width <= 130'),
    '普通窗口的操作列保持紧凑')
  await client.command('Emulation.setDeviceMetricsOverride', { width: 2560, height: 1400, deviceScaleFactor: 1, mobile: false })
  await client.wait(episodeCount + ' === 12', '大屏展开后默认显示 12 集')
  const wideLibrary = await client.evaluate('(() => { const bounds = selector => document.querySelector(selector).getBoundingClientRect(); ' +
    'return { gap: bounds(".drama-library").left - bounds(".sidebar").right, ' +
    'width: bounds(".drama-library").width, available: bounds(".page-content").width, ' +
    'groups: document.querySelectorAll(".episode-table colgroup").length }; })()')
  assert.ok(wideLibrary.gap > 180 && wideLibrary.width > wideLibrary.available * 0.7 &&
    wideLibrary.width < wideLibrary.available * 0.8 && wideLibrary.groups === 3,
    '大屏列表按区域比例收放，并用三列展示分集')
  await client.command('Emulation.clearDeviceMetricsOverride')
  await client.wait('innerWidth !== 2560 && ' + episodeCount + ' === 8', '恢复窗口大小后分集布局还原')
  await client.click(element('.library-table tbody .library-drama'))
  await client.wait('document.querySelector(".library-drama")?.getAttribute("aria-expanded") === "false"', '关闭展开的分集行')
  const details = 'Array.from(document.querySelectorAll(".library-table .ant-table-row a")).filter(e => e.textContent.trim() === "详情")[' + (desktop ? 0 : 1) + ']'
  await client.click(details)
  await client.wait('Boolean(document.querySelector(".overview-heading h1"))', '详情概览和剧名')
  await client.command('Emulation.setDeviceMetricsOverride', { width: 2560, height: 1400, deviceScaleFactor: 1, mobile: false })
  await client.wait('innerWidth === 2560', '详情页大屏布局')
  const detailRatio = await client.evaluate('document.querySelector(".overview").clientWidth / document.querySelector(".page-content").clientWidth')
  assert.ok(detailRatio > 0.6 && detailRatio < 0.74, '大屏详情保留合理的阅读宽度')
  await client.command('Emulation.clearDeviceMetricsOverride')
  await client.wait('innerWidth !== 2560', '详情页恢复窗口大小')
  if (desktop) {
    await client.wait('document.querySelector(".poster-frame img")?.naturalWidth > 0', 'Electron 读取本机海报')
    await client.wait('document.querySelector(".synopsis-text")?.textContent.includes("迟到的信")', 'Electron 读取本机简介')
    await checkOverviewHistory(client)
  } else {
    const dialogReady = '(() => { const modal = document.querySelector(".materials-dialog")?.closest(".ant-modal"); ' +
      'return Boolean(modal?.getClientRects().length) && !modal.getAnimations().length && !/-(?:appear|enter|leave)\\b/.test(modal.className); })()'
    const original = await client.evaluate('document.querySelector(".overview-heading h1").textContent')
    await client.click(textElement('.overview-heading button', '重新生成剧名'))
    await client.wait(dialogReady, '剧名生成弹窗展开')
    await client.click(textElement('.materials-row button:not(:disabled)', '生成新候选'))
    await client.wait('Boolean(document.querySelector(".title-choices button"))', '生成剧名候选')
    assert.equal(await client.evaluate('document.querySelector(".overview-heading h1").textContent'), original)
    await client.click(element('.title-choices button'))
    await client.wait('document.querySelector(".overview-heading h1").textContent !== ' + JSON.stringify(original), '选用候选后更新剧名')
    for (const [label, ready] of [
      ['生成简介', 'document.querySelector(".synopsis-text")?.textContent.includes("久别重逢")'],
      ['生成海报', 'document.querySelector(".poster-frame img")?.naturalWidth > 0'],
    ]) {
      await client.click(textElement('.overview button', label))
      await client.wait(dialogReady, label + '弹窗展开')
      await client.click(textElement('.materials-row button:not(:disabled)', label))
      await client.wait('Boolean(document.querySelector(".materials-run"))', label + '完成')
      await client.click(element('.ant-modal:not([style*="display: none"]) .ant-modal-close'))
      await client.wait(ready, label + '更新到概览')
    }
  }
  await client.click(textElement('[role=tab]', '分镜演算台'))
  await client.click(textElement('a', '打开演算台'))
  await client.wait('Boolean(document.querySelector(".episode-nav button"))', '逐集列表')
  assert.equal(await client.evaluate('document.querySelector(".episode-nav .episode-number").textContent.trim()'), '01', '长文件名旁保留可辨认的集序')
  const glow = await checkPalette(client, 'glow', desktop, true)
  assert.notEqual(glow.paper, light.paper)
  assert.equal(await client.evaluate('getComputedStyle(document.querySelector(".story-workbench")).backgroundImage'), 'none')
  assert.equal(await client.evaluate('getComputedStyle(document.querySelector(".workbench-toolbar")).backgroundImage'), 'none')
  assert.equal(await client.evaluate('getComputedStyle(document.querySelector(".episode-divider"), "::before").height'), '26px')
  assert.equal(await client.evaluate('getComputedStyle(document.querySelector(".shot-workspace")).borderTopLeftRadius'), '18px')
  const finalWidth = await checkRail(client)
  await client.click(textElement('.workbench-nav button', '角色一致性'))
  await client.click(textElement('button', '添加角色'))
  await client.wait('Boolean(document.querySelector(".ant-modal-content"))', '角色弹窗')
  assert.equal((await checkPalette(client, 'glow', desktop, true)).modal, glow.surface)
  await client.click(textElement('.ant-modal-footer button', '取消'))
  await client.wait('Array.from(document.querySelectorAll(".ant-modal-wrap")).every(el => !el.getClientRects().length)', '角色弹窗关闭')
  await client.click(textElement('.workbench-nav button', '分镜演算台'))

  await client.command('Page.reload')
  await client.wait('Boolean(document.querySelector(".episode-nav button"))', '重载分镜')
  await checkPalette(client, 'glow', desktop, true)
  assert.equal(await client.evaluate('document.querySelector(".episode-rail").getBoundingClientRect().width'), finalWidth, '重载后恢复分集栏宽度')

  await chooseTheme(client, 'system')
  for (const value of ['dark', 'light']) {
    await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] })
    await checkPalette(client, value, desktop, true)
  }
  if (desktop) {
    await chooseTheme(client, 'glow')
    await checkPalette(client, 'glow', true, true)
  }
  assert.deepEqual(client.errors, [], '渲染进程异常')
  console.log((desktop ? 'Electron 桌面端' : 'Chromium 浏览器') + '通过八套配色、弹窗、滚动条、分隔线、持久化和跟随系统检查。')
}

async function checkAfterRestart(client) {
  await client.wait('document.documentElement?.dataset.theme === "glow" && Boolean(document.querySelector(".titlebar")) && Boolean(document.querySelector(".appearance-picker"))',
    '完整重启后自动加载此前保存的柔光主题')
  const label = await client.evaluate('document.querySelector(".appearance-picker")?.getAttribute("aria-label")')
  assert.equal(label, '切换主题，当前柔光')
  console.log('Electron 退出并重新启动后恢复柔光主题。')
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
