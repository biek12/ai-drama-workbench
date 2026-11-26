# 短剧制作工作台 · Windows 客户端

基于 [ElectronEgg v5.0.0 官方模板](https://github.com/dromara/electron-egg/releases/tag/v5.0.0) 的 Windows 桌面客户端。框架核心锁定 `ee-core 5.0.3`，CLI 锁定 `ee-bin 5.0.0`。模板许可见 [LICENSE](LICENSE)，框架说明见 [上游中文 README](README.zh-CN.md)。首次启动可从激活页直接进入「本机设置」。制作、授权和工单等尚在接入的页面可从「进入原型预览」查看。

新增桌面功能前先查阅 [ElectronEgg LLM 开发入口](llms.txt) 和 [技术栈评审与开工前置](../delivery/docs/12-技术栈评审与开工前置.md)。

## 本地启动

先按[管理端本地运行说明](../admin-platform/README.md#使用远端-postgresql-和-redis-在本机运行)在另一个 PowerShell 窗口启动项目原有的管理服务。然后在本目录执行。使用 Node.js 20.19+、22.13+ 或 24+ 及 npm。

```powershell
npm ci
npm run dev
```

打开生产构建用于本地验收：

```powershell
npm run check
npm run build
npm start
```

`npm ci` 一次安装根目录和前端工作区的依赖。

`npm run dev` 由 ElectronEgg CLI 启动 Vite 和 Electron。开发页面通过 `127.0.0.1:8080` 加载。

`npm run build` 将前端资源移入 `public/dist/`，主进程及预加载脚本由 ElectronEgg 打包到 `public/electron/`，随后执行模板内的构建保护步骤。`npm start` 以生产模式加载本地构建。

### 设置与云服务

目录、转码默认参数和成本报表资料保存于 Electron 用户数据目录下的 `workbench-data/settings.sqlite`。清理页处理客户端网络缓存。浏览器预览会提示在桌面端使用设置。

云接口由桌面主进程读取以下启动环境变量。

| 环境变量 | 用途 |
| --- | --- |
| `DRAMA_DESKTOP_API_URL` | 桌面服务基地址，客户端追加 `/api/v1/desktop`。`npm run dev` 和 `npm start` 默认连接 `http://127.0.0.1:8040`。安装包要求显式配置 HTTPS 地址。 |
| `DRAMA_DESKTOP_HPKE_PUBLIC_KEY` | 可选的服务端 HPKE 公钥固定值，使用 `GET /api/v1/secure-key` 返回的 `key`，发布时与目标后端配套配置。 |
| `DRAMA_AI_RECHARGE_URL` | 自有 HTTPS 充值页面，由系统浏览器打开。 |

### 激活与额度联调

如果启动管理端时显式指定了 `-Port`，请在启动客户端的 PowerShell 窗口用 `DRAMA_DESKTOP_API_URL` 指定同一端口。例如管理端使用 `-Port 8042` 时，先执行 `$env:DRAMA_DESKTOP_API_URL = 'http://127.0.0.1:8042'`，再运行 `npm run dev`。

先启动管理服务，在「授权套餐」发布一版套餐，再创建卡密批次并下载 CSV。在 Electron 的「激活工作台」输入一张卡密。首次成功激活时绑定本机，首页、「授权与额度」和「AI 设置」读取同一份卡密余额。「授权与设备」可验证授权、切换卡密和提交解绑申请。「额度与账单」可查看去字幕时长、AI 点数及流水详情。

刷新凭证和设备私钥通过 Electron 的系统凭证加密功能保存。重启后桌面端会尝试恢复授权。已有设备可在激活页选择「恢复已有授权」。

Windows 使用 [SMBIOS 主板信息](https://learn.microsoft.com/zh-cn/windows/win32/cimwin32prov/win32-baseboard) 和本机加密保存的随机盐生成设备码。主板序列号缺失时使用系统硬件 UUID 或主板型号，硬件信息全不可用时显示设备公钥标识。设备码随本地配置保留，清除本地凭证或更换主板可能生成新码。服务端接收设备码、来源及主板型号摘要，设备绑定继续使用签名证明。

## 浏览器测试

在桌面项目根目录执行 `npm run dev-frontend`，用普通浏览器打开 `http://127.0.0.1:8080/`，点「进入原型预览」。顶栏显示「Web Mock」。进入 `http://127.0.0.1:8080/#/example` 后，点「调用 Mock」可验证浏览器调用示例。如果 Electron 开发模式已在运行，浏览器可复用同一个前端地址。

桌面渲染层在 Electron 中使用 preload 提供的 IPC。普通浏览器可通过 `frontend/src/mock/ipc.js` 验证示例通道。

## ElectronEgg 项目结构

| 路径 | 用途 |
| --- | --- |
| `electron/main.ts` | ElectronEgg 启动入口，注册应用生命周期与预加载。 |
| `electron/config/` | 默认配置及本地、生产环境覆盖。 |
| `electron/controller/`、`electron/service/` | 主进程 IPC 控制器和本机业务服务，包含官方示例。 |
| `electron/preload/` | 生命周期、启动钩子及独立渲染上下文的 IPC 桥接。 |
| `frontend/.env.development`、`frontend/.env.production` | Vite 开发与生产环境入口。 |
| `frontend/src/main.js`、`frontend/src/router/index.js`、`frontend/src/router/routerMap.js` | 前端入口、路由初始化和路由表。 |
| `frontend/src/api/`、`frontend/src/utils/ipcRenderer.js` | IPC 通道定义和渲染端入口。 |
| `public/dist/`、`public/html/`、`public/images/`、`public/ssl/` | 构建后的前端、加载页与示例 HTML、桌面图标与模板图片、开发证书示例。 |
| `build/`、`cmd/` | 安装器资源、图标、多平台打包配置及 ElectronEgg CLI 配置。 |

### 桌面 IPC 验证

运行 `npm run dev` 并激活后，在开发者工具的 Console 执行 `location.hash = '#/example'`。点击「调用主进程」应显示 `hello electron-egg`。请求经过渲染层 IPC 工具、`contextBridge` 和 ElectronEgg 控制器。Windows 客户端启用上下文隔离和沙盒。 [示例说明](frontend/src/views/example/hello/README.md)

## 页面与路由

| 页面 | 路由 | 页面说明 |
| --- | --- | --- |
| 激活工作台 | `/activation` | [激活](frontend/src/views/activation/README.md) |
| 首页 | `/` | [首页](frontend/src/views/home/README.md) |
| 剧本逆向工厂 | `/script-factory` | 剧目导入与素材列表 |
| 逆向流水线 | `/script-factory/:dramaId` | [剧本反推、逐场改编与本地识别配置](../delivery/docs/24-剧本反推与逐场改编.md) |
| 分镜画布创作台 | `/storyboards` | 新建和管理画布项目 |
| 画布编辑 | `/storyboards/:canvasId` | 编辑镜头、台词、字幕和时间轴 |
| 任务中心 | `/tasks` | [任务列表](frontend/src/views/tasks/list/README.md) |
| 进度与分集 | `/tasks/:taskId/progress` | [进度与分集](frontend/src/views/tasks/progress/README.md) |
| 处理结果 | `/tasks/:taskId/output` | [处理结果](frontend/src/views/tasks/output/README.md) |
| 制作材料 | `/tasks/:taskId/materials` | [制作材料](frontend/src/views/tasks/materials/README.md) |
| 转码设置 | `/settings/paths` | [路径与参数](frontend/src/views/settings/paths/README.md) |
| AI 设置 | `/settings/ai` | AI 余额、刷新和充值入口 |
| 成本报表资料 | `/settings/materials` | [成本报表资料](frontend/src/views/settings/materials/README.md) |
| 存储清理 | `/settings/system` | [存储清理](frontend/src/views/settings/system/README.md) |
| 关于 | `/settings/about` | 当前版本和检查更新 |
| 授权与设备 | `/account/license` | [授权与设备](frontend/src/views/account/license/README.md) |
| 额度与账单 | `/account/wallet` | [额度与账单](frontend/src/views/account/wallet/README.md) |
| 帮助与反馈 | `/feedback` | [工单列表](frontend/src/views/feedback/list/README.md) |
| 提交反馈 | `/feedback/new` | [提交反馈](frontend/src/views/feedback/create/README.md) |
| 工单详情 | `/feedback/:issueId` | [工单详情](frontend/src/views/feedback/detail/README.md) |
| 页面不存在 | `/:pathMatch(.*)*` | [页面不存在](frontend/src/views/not-found/README.md) |

设置、授权和任务详情的父路径会重定向到默认子页。Vue Router 使用 hash history，适配 Electron 本地文件加载。主导航位于工作台布局，各区域子导航使用自己的布局。后续新增页面时，把页面组件及 README 放在同一目录，并在路由表和本索引中登记。

## 代码约定

- 本机业务按 ElectronEgg 的控制器和服务目录组织，由 IPC 通道传递。新增通道时同时更新前端 API 定义、渲染桥接和主进程处理入口。
- `frontend/src/views/` 放页面及逐页 README；公共布局、组件、路由和 Pinia 状态位于同一前端工作区。`cmd/bin.js` 定义框架的开发、构建和启动流程。
- 使用 Vue 3 的 `<script setup lang="ts">` 和严格 TypeScript。路由名称集中在 `router/names.ts`，跨页链接使用具名路由。共享会话放在 Pinia，页面步骤和局部表单保留在页面内，列表筛选使用查询参数。
- 用 Ant Design Vue 默认组件和配置。UnoCSS 承载共享布局类，Tailwind CSS 提供间距等通用工具类并关闭 Preflight，SCSS 管理工作台布局和页面局部样式。保留 Ant Design Vue 的默认色彩、字号与组件状态。
- 示例数据在 `demo/`，页面后续接入业务时按同目录 README 的约定替换。向导、页标题、子导航与链接按钮复用 `components/` 中已有组件。
- 样式、类型和边界统一检查，提交前执行 `npm run check` 和 `npm run build`。
