# ElectronEgg v5 能力与桌面开发参考

核对基线为 ElectronEgg 模板 `v5.0.0`（`0f9896a`）、当前项目安装的 `ee-core@5.0.3` 与 `ee-bin@5.0.0`、独立 Go 模块 `github.com/wallace5303/ee-go@v1.3.2`（`cf7adaa`）。本页覆盖这三个版本的框架模块、CLI 命令及模板集成点。实现时以对应版本的包入口、类型声明和源码为准。 [ElectronEgg 发布](https://github.com/dromara/electron-egg/releases/tag/v5.0.0) · [ee-core 包](https://www.npmjs.com/package/ee-core/v/5.0.3) · [ee-bin 包](https://www.npmjs.com/package/ee-bin/v/5.0.0) · [ee-go 源码](https://github.com/wallace5303/ee-go/tree/v1.3.2)

## 当前项目目录与调用链

| 路径 | 职责 |
| --- | --- |
| `electron/main.ts` | 创建 `ElectronEgg`，注册生命周期和框架预加载。 |
| `electron/config/config.default.ts`、`config.local.ts`、`config.prod.ts` | 窗口、日志、服务和环境覆盖。 |
| `electron/preload/lifecycle.ts`、`index.ts`、`bridge.ts` | 应用事件、框架预加载钩子、运行于独立渲染上下文的桥接脚本。 |
| `electron/controller/`、`electron/service/` | IPC 入口、参数校验、服务编排和系统能力调用。 |
| `frontend/src/main.js`、`frontend/src/router/`、`frontend/src/views/` | Vue 入口、路由与视图。逐页交互约定就在页面目录的 README。 |
| `frontend/src/api/index.js`、`frontend/src/utils/ipcRenderer.js` | IPC 通道定义与渲染层调用入口。 |
| `frontend/.env.development`、`frontend/.env.production` | Vite 前端环境。带 `VITE_` 的变量会暴露给前端构建，适合公开配置。 |
| `cmd/`、`build/`、`public/` | CLI、安装器、图标及额外资源。运行时加载 `public/dist/index.html` 和 `public/electron/preload/bridge.js`。 |
| `go/`（本机服务计划目录） | 独立 Go module、ee-go 初始化、SQLite repository、本地队列和媒体工作。现有 `go_w` 命令约定从此目录构建。 |

桌面示例链路是 `Vue → ipcApiRoute.test → ipcRenderer.js → contextBridge → controller/example/test`。当前示例在开发和生产 Electron 中已验证。新增业务通道时给桥接开放明确的请求和事件，控制器校验调用来源、参数与作用对象，服务再调用本机 Go。涉及本机系统资源的接口按能力命名，例如目录选择、配置读取、任务状态查询。 [项目 IPC 示例](../frontend/src/views/example/hello/README.md) · [Electron contextBridge](https://www.electronjs.org/docs/latest/api/context-bridge)

普通浏览器使用同一调用入口下的 Web Mock。用 `npm run dev-frontend` 打开页面测试，新增通道时在 `frontend/src/mock/ipc.js` 登记同契约响应。Electron 启动时桥接缺失会报告连接错误。 [浏览器测试入口](../README.md#浏览器测试)

## ee-core 模块能力

| 模块 | 能力与入口 |
| --- | --- |
| 包根、`app` | `ElectronEgg`、`Application`、`app`、`EventBus`。用 `register` 订阅 `ready`、`electron-app-ready`、`window-ready`、`preload`、`before-close`。`run` 与 `runAsync` 对应同步或异步控制器加载。 |
| `config` | `loadConfig`、`getConfig`、`setConfig`、`getAppInfo`。框架默认、项目默认、当前环境按顺序合并。构建时可注册配置模块。 |
| `controller` | `loadController`、`loadControllerAsync`、`getControllers`、`getController`。控制器被加载到框架注册表，由调用通道派发。 |
| `const` | `Processes`、`SocketIO`、`Events`、`Receiver` 等流程和消息约定，可从包根导入。 |
| `core` | `Timing`、`FileLoader`、`FULLPATH`、`EXPORTS`、模块元数据和低层加载工具。优先使用包根或更具体的公开入口。 |
| `cross` | `cross.run`、`getUrl`、`getProcByName`、`getPids`、`killByName`、`killAll`。管理 Go、Python 等外部程序，处理可执行文件路径、进程退出和端口。主动调用 `cross.create()` 可批量启动 `config.cross` 中启用的进程。 |
| `electron` | `electronApp` 和窗口创建、取主窗口、恢复、退出标志及加载服务入口。系统对话框、托盘、菜单、文件管理器和系统凭证能力查 Electron 原生 API。 |
| `exception` | 装载主进程异常处理。查看日志及 `exception` 配置来判定应用对未处理异常的行为。 |
| `html` | `getHtmlFilepath` 提供框架内置 HTML 路径。项目模板另外提供 `public/html/loading.html` 等静态页。 |
| `jobs` | `ChildJob`、`ChildPoolJob`、`LoadBalancer`、`AlgorithmType`，用于 Node 子进程任务、进程池和负载分发。 |
| `message` | `ChildMessage`、`childMessage`，服务于框架定义的子进程消息流。 |
| `loader` | `loadFile`、`requireFile`、`execFile`、`resolveModule`、`getFullpath`，用于框架模块和文件载入。 |
| `log` | `logger`、`coreLogger`、`errorLogger`、`createLog`、`getLoggers`。v5 使用 Pino，按配置轮转、分流和脱敏。 |
| `ps` | 进程种类、环境、应用名和版本，以及基础目录、安装资源、源码、用户数据和日志路径。 |
| `socket` | `IpcServer`、`HttpServer`、`SocketServer` 及创建、获取入口。含 Koa、Socket.IO 集成。现有应用在 Electron 主进程使用 IPC。 |
| `storage` | `SqliteStorage` 是可选的 Node SQLite 适配器。调用 `init()` 时才加载 `better-sqlite3`。 |
| `types` | `Config`、`CrossTargetConfig`、消息和作业等类型。结合项目锁定版本的 `.d.ts` 使用。 |
| `utils` | 参数解析、JSON、对象合并、类型及协议检测、端口、路径、版本、网络和机器标识等工具。机器标识只是授权流程可用的设备信号。 |
| `package.json` | 查版本和 `exports`。新增 import 时，确认对应运行时文件与类型声明实际存在。 |

在本项目的 `ee-core@5.0.3` 安装包中，`ee-core/app`、`ee-core/const` 和 `ee-core/core` 的裸入口指向缺失的索引文件。使用包根已导出的对应符号，或核对可解析的具体入口。应用采用经本项目运行验证的 CJS 主进程构建。 [ee-core 5.0.3 包](https://www.npmjs.com/package/ee-core/v/5.0.3)

## ee-bin 命令与模板能力

| 命令 | 用途 |
| --- | --- |
| `dev`、`dev --serve=...` | 开发进程编排，支持前端或 Electron 单独启动、等待前端及主进程热重建。 |
| `build --cmds=...` | 执行前端、主进程、Go、Python 和各平台打包配置。主进程支持 esbuild bundle 或 copy，支持 CJS/ESM 配置、源码映射、外置依赖和独立复制的 preload/jobs 文件。 |
| `start` | 以项目 `cmd/bin.js` 指定的参数启动生产构建。 |
| `exec --cmds=...` | 运行自定义命令，包括 Go 与 Python 的开发入口。 |
| `move --flag=...` | 迁移并替换构建产物或资源，如从 `frontend/dist` 到 `public/dist`。 |
| `encrypt` | 按模板配置选择混淆、字节码及其他保护模式。当前构建对 Electron 入口和 preload 使用模板配置的混淆模式。 |
| `clean` | 清理指定目录。执行前核对路径，用户素材及恢复数据应放在构建清理目标之外。 |
| `icon` | 从配置的图片生成不同平台的窗口、托盘或安装图标。 |
| `updater` | 从应用目录或 asar 生成增量更新包与元数据，支持平台配置和强制全量更新选项。 |
| `ohos` | 按配置处理 OpenHarmony 相关构建资源。 |

Windows 入口保留官方模板的 NSIS、便携及其他打包目标。安装器资源位于 `build/icons`、`build/script` 和 `build/extraResources`。签名、发布渠道和自动更新是应用发布配置，项目模板保留 `electron-builder`、`electron-updater` 及框架工具。混淆提供代码保护，发布验收另外检查签名、可信更新和服务端权限。 [当前 CLI 配置](../cmd/bin.js) · [Windows builder 配置](../cmd/builder.json) · [Electron Builder](https://www.electron.build/)

## ee-go v1.3.2 包能力

| Go 包 | 能力 |
| --- | --- |
| `eboot` | `New(embed.FS)`、`Ego.Run()`，读取参数并初始化目录、配置、日志及可选 HTTP。识别 `env`、`basedir`、`port`、`ssl`、`debug`。 |
| `eapp` | `ReadPackage`、`Run`、`Close`、`Register`；该版本开放 `beforeClose` 事件。 |
| `eruntime` | 暴露基目录、工作目录、数据目录、临时目录、环境、端口及退出状态。 |
| `econfig` | 通过 Viper 提供配置读取；开发模式优先读 `go/config/config.default.json` 和 `go/config/config.local.json`，嵌入资源可提供默认与生产配置。 |
| `elog` | Zap 日志、业务与核心日志初始化、文件轮转配置。 |
| `ehttp`、`ehttp/router` | 可选 Gin HTTP 服务、路由注册、参数映射和 JSON 返回，还有静态资源、会话、压缩及诊断。绑定地址受 `http.network` 控制。 |
| `estatic` | `embed.FS` 静态资源和 JSON 读取。 |
| `etask` | `AddTask`、`AddTaskWithTimeout`、`ExecTask`、`Contain`、`Status`、`Every`。队列在内存中，适合可丢失的进程内辅助工作。 |
| `eos` | 平台判断、用户主目录查询。 |
| `eerror` | 错误包装、退出码及框架错误。 |
| `ehelper`、`eutil` | 文件、字符串、列表、映射、时间、JSON、环境、panic 恢复等辅助能力。 |
| `test` | 开发诊断信息输出。 |

ee-go 是独立依赖，通过 ElectronEgg 的 `cross` 承载进程。SQLite 驱动需由应用的 Go module 显式引入。官方 `demo` 分支的 `go/demo/sql/sqlitelib/sql.go` 使用 `database/sql` 与 `github.com/glebarez/go-sqlite`，可参考其接线，业务数据库使用迁移保留用户数据。旧版发布说明曾提及 `eipc`，当前实现以 `v1.3.2` 的包列表与实际代码为准。 [ee-go v1.3.2](https://github.com/wallace5303/ee-go/tree/v1.3.2) · [任务源码](https://github.com/wallace5303/ee-go/blob/v1.3.2/etask/task.go) · [官方 Demo SQLite](https://github.com/dromara/electron-egg/blob/6d1a2d064e4178e97fa5bd77cb5767dd4262e1df/go/demo/sql/sqlitelib/sql.go)

## 本机数据、进程与打包

- ElectronEgg 初始化后，`ee-core/ps.getDataDir()` 在开发环境返回 `{baseDir}/data`，在 Windows 生产环境返回 `{userHome}/.{appName}/data`。按当前包名生成的目录是 `%USERPROFILE%\.drama-workbench-desktop\data`。`getLogDir()` 使用同一层级的 `logs`。应用在主进程解析绝对路径，统一交给 Go。
- ee-go 的 `eruntime.DataDir` 由其环境、基础目录和应用名推导。启动时会清理自己的 `data/tmp`，能恢复的作业、暂存产物及数据库保存在稳定目录下。打包时保持唯一应用名，开发目录使用同一项目根。
- Go 构建验证需提供 `eboot.New()` 所需的应用元数据和配置。采用 `embed.FS` 时，随 Go 程序提供 `public/package.json` 与 `public/config/config.default.json`、`config.prod.json`。将 Go 读取的应用名与 Electron 根包名对齐。 [ee-go 元数据读取](https://github.com/wallace5303/ee-go/blob/v1.3.2/eapp/package.go) · [ee-go 配置加载](https://github.com/wallace5303/ee-go/blob/v1.3.2/econfig/config.go)
- Node 端 `SqliteStorage` 支持内存、相对及绝对数据库路径。简单文件名默认进 `data/db/`，原生模块需要适配 Electron ABI。项目候选是在 ee-go 内部使用 Go 的 SQLite 驱动，由它负责数据库打开、迁移与事务。
- `cross.run()` 完成启动登记后仍需验证本机服务健康。正数 `--port` 参数可由框架检查并改用可用端口，`cross.getUrl()` 返回该进程记录的本机地址。框架公开 `CrossProcess.child`、`setPort()` 和 `stdio` 配置，可用于验证管道握手和 Go 实际绑定端口的回传。端口交接、服务就绪、退出及重启需要本机验证。
- ee-go 的模板 HTTP 含宽松的 CORS、内置会话和诊断入口。工作台候选保留 ee-go 的初始化、配置与日志，使用独立受限的本机传输。确认 Go 进程身份后再执行 IPC 请求，渲染层只使用 preload 暴露的接口。
- Windows 的 `ee-bin build --cmds=go_w` 使用 `go/` 工作目录构建出 `build/extraResources/goapp.exe`。Windows builder 将其放入安装资源中的 `extraResources`。已安装版本由主进程通过 `getExtraResourcesDir()` 定位。只写入用户数据、临时或用户选择的输出路径。 [Go 构建命令](../cmd/bin.js) · [Windows 打包配置](../cmd/builder.json) · [Go 环境与 HTTP](https://github.com/wallace5303/ee-go/blob/v1.3.2/ehttp/http.go)

## 实现前的查阅顺序

1. 阅读对应该页 README 和 [技术栈评审](../../delivery/docs/12-技术栈评审与开工前置.md)，确认操作归属及持久化位置。
2. 从 `frontend/src/api/index.js`、`electron/preload/bridge.ts` 和对应控制器确认现有通道。复用已有通道约定、错误和状态反馈。
3. 本地持久化、作业恢复和本机媒体能力优先查 Go 实现。若新增 Electron 系统能力，沿用主进程服务、受限 bridge 和对应的调用类型。
4. 验证 `npm run check`、开发与生产 IPC、真实 Windows 安装资源路径。涉及本机写入时增加重启恢复、并发操作和文件被锁等场景。
