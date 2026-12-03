# AI 短剧管理平台

管理端基于 Gin-Admin v10 的 Go 后端和配套 Vue 3 / Ant Design Vue 前端。用户、角色、菜单和 API 权限沿用 Gin-Admin 的 Wire、GORM 和 Casbin 实现。 [后端上游](https://github.com/LyricTian/gin-admin/tree/2287d87e0bc55a2b570176feb27ea9f494c5e45e) · [前端上游](https://github.com/gin-admin/gin-admin-vue/tree/c3cc921)

## Windows 本地运行

平时与桌面客户端联调时，使用[远端 PostgreSQL 和 Redis 的本机启动入口](#使用远端-postgresql-和-redis-在本机运行)。该入口在本机监听 `127.0.0.1:8040`，读取项目原有卡密、设备绑定和授权会话。

### 隔离的 SQLite 实例

需要 Go 1.26 或以上，以及 Node.js 22 或 24。处理云端去字幕、语音识别等媒体作业时，后端的 PATH 还需包含 FFmpeg 套件中的 `ffprobe`，用于在派单前验证私有素材的时长。以下命令在 `admin-platform` 目录执行。

在第一个 PowerShell 窗口启动后端。首次生成的密钥需妥善保存，后续启动继续使用同一个值。

```powershell
Set-Location server
go build -o ginadmin.exe .

# 首次初始化，手机号请换成实际管理手机号
$env:GINADMIN_ROOT_PHONE = '13800138000'
$env:GINADMIN_AUTH_KEY = .\ginadmin.exe generate-key
$env:GINADMIN_ROOT_PASSWORD_HASH = .\ginadmin.exe hash-password

# 本地文件存储，无需配置 OSS
$env:GINADMIN_ASSET_STORAGE = 'local'
.\ginadmin.exe start
```

`hash-password` 在终端隐藏输入，密码至少 12 个字符且最多 72 字节。后端监听 `127.0.0.1:8040`，SQLite 数据库和会话撤销记录保存在 `server/data`。Windows 可以直接构建 SQLite 版本。

在第二个 PowerShell 窗口启动前端。

```powershell
Set-Location web
npm ci
npm run dev
```

浏览器打开 [本地管理平台](http://127.0.0.1:9211)。手机号支持中国大陆号码，可带 `+86`。输入手机号和密码后，首次登录用 Google Authenticator 扫码，再输入六位动态码。之后登录输入验证器当前显示的动态码。绑定密钥只在首次验证完成前显示。使用可信设备完成初次绑定。

## 管理员与权限

- 超级管理员从环境变量配置。添加其他管理员时，在 Gin-Admin 的用户管理页填写唯一手机号和初始密码，再分配角色。账号的用户名继续用于显示和搜索。
- 角色菜单来自 Gin-Admin 的 `/api/v1/current/menus`。后端对业务接口继续使用 Casbin 校验，权限变动按原有策略刷新。
- 动态码挑战五分钟有效，每个挑战最多尝试五次。已使用的时间步不可重放。验证通过才写入 HttpOnly 会话 Cookie，退出时撤销会话。
- 现有 Gin-Admin 数据若需迁入，先整理用户手机号，保证其唯一且有效，再为曾使用预设密码或前端 MD5 登录的账号重新设置明文输入的新密码。数据库迁移会为手机号建立唯一索引。

## 卡密与额度

1. 在「额度与套餐 → 授权套餐」填写授权天数、设备上限和每卡初始人民币 AI 余额。售价可独立记录，例如售价 ¥298.80、初始余额 ¥300.00。
2. 在「授权与设备 → 卡密批次」选择已生效版本，填写张数和激活截止时间。批次保存套餐规则的快照。卡赠余额在首次激活时到账，与卡密同时到期。
3. 在批次详情下载一次卡密 CSV。下载窗口为 30 分钟。具备「复制和补录完整卡密」权限的管理员可在卡密详情复制完整卡密。过去已导出的卡若缺少密文，可使用原始 CSV 补录。批次支持冻结和恢复，单卡还支持撤销。
4. 管理员可在设备详情代提交解绑申请，具备审核权限的管理员在「解绑申请」处理。批准会释放设备名额，原卡有效期和账本保留。
5. 「额度账本」支持按授权查看 AI 余额、资金批次和流水。换机和重复激活共用原余额。

在「角色管理」为运营、客服和财务分配业务菜单及按钮。批次生成、明文导出、状态变更、代提交解绑、解绑审核和流水导出各有权限点。敏感操作写入「授权审计」。

单张卡密使用独立随机盐派生 AES-256-GCM 密钥，每次加密生成随机 nonce，并绑定卡密记录 ID。运维备份需保留对应的 `GINADMIN_AUTH_KEY`，以便还原后验证和解密已有卡密。

管理业务接口使用 `/api/v1/admin`，桌面接口使用 `/api/v1/desktop`。桌面端通过 `GET /wallets`、`GET /ledger/entries` 和 `GET /ledger/entries/{entry_id}` 读取当前卡密的人民币 AI 账本。金额使用整数微元，¥1 等于 1,000,000 微元。冻结或授权到期时，已绑定设备可继续查询余额和流水。提交新 AI 作业仍需有效授权。

## 任务、AI 与经营配置

- 制作任务记录分集、输入指纹、配置版本、执行设备、阶段事件和产物摘要。桌面任务接口签发有效期 5 分钟的 Ed25519 分集执行许可，续约和事件上报沿用同一执行代次。管理端可按授权、批次、类型、状态和时间筛选，取消任务或记录分集复核。
- Go 服务的 `quoteCapability` 和 `submitCapability` 接收标准能力、业务输入和任务素材。报价保存标准价格、用量上限和预占额度。确认时根据能力、模型成本、优先级和当前并发负载分配供应商。作业与授权码额度预占同事务写入，产物和实际用量核验通过后结算并释放差额。
- 「AI 作业」展示预估扣费和成本上限、实扣金额、供应商实际成本与作业毛利。毛利按净扣费减去供应商成本，可按当前筛选汇总。账单核验会记录实际成本，失败和退款也保留已发生的成本。
- 「充值码批次」独立配置每码到账金额、到账后有效天数和兑换截止时间。兑换与记账同事务提交。到期先后决定扣费顺序。释放预占、退款回到原余额批次，已到期部分随即记为到期。预占中的作业按其原始分配结算。
- 公告从草稿发布，可定时生效并设置客户端版本和受众。客服工单支持桌面文字反馈、后台回复、补充与重开。管理系统可查看服务健康和操作审计。经营总览依据当前角色可读的业务资源返回快照，指标可打开相应状态筛选。
- 确认 [评审文档的 D07](../delivery/docs/10-待确认决策与风险.md) 后再定义人工订单与权益发放的付款、退款和审批流程。

### 系统管理 → 文件管理

在「存储配置」创建 S3 或 S3 兼容私有存储，填写存储桶、区域、访问凭证及可选的公网 HTTPS 节点。兼容节点需要时启用 Path Style。校验会检查对象版本管理、完整对象 SHA-256、签名读写及匿名访问限制。校验成功后设为默认，新文件实时使用该配置。历史文件及已有作业保留原文件记录，凭证可在原配置上测试并轮换。旧版环境变量存储仍可读取既有文件。

在「文件列表」可查询素材、AI 产物或管理员上传的文件。上传和签发下载链接分别分配权限，操作写入审计。管理员浏览器单次直传上限为 2 GiB，存储 CORS 需允许管理端源使用 `PUT` 及上传授权所列请求头。私有文件下载链接有效期为 5 分钟。为 `production/input/`、`production/result/` 和 `production/probe/` 配置符合保留要求的存储桶生命周期。

管理端、桌面端与 AI 调度共用 Go 的 `fileService`。文件服务负责登记、选择默认存储、签发短期传输授权和确认对象版本。业务模块负责权限校验和状态流转，AI 作业通过文件编号关联产物。

本地测试可设置 `GINADMIN_ASSET_STORAGE=local`。新文件写入 `server/data/local-assets`，可通过 `GINADMIN_LOCAL_ASSET_DIR` 自定义目录。已登记的 OSS 文件和 AI 作业继续使用原存储。切回 OSS 后，如需继续读取本地历史文件，将 `GINADMIN_LOCAL_ASSET_DIR` 指向原目录。

本地模式通过 API 签发单文件的限时上传和下载链接。链接只允许签发时指定的操作，持有者可在有效期内使用。上传时验证声明的大小和 SHA-256。默认使用服务的回环监听地址生成链接。反向代理或云端供应商需要访问文件时，通过 `GINADMIN_LOCAL_ASSET_BASE_URL` 配置调用方可访问的 HTTPS 源，并转发 `/api/v1/file-transfer`。存储目录应位于 Web 静态目录之外。

### AI 标准能力、定价与供应商

在「额度与套餐 → AI 标准能力与价格」发布人民币单价。视频去字幕与视频生成按秒，标题与简介可按次或按千 Token，语音识别可按次或按秒，海报和图片按单张。按量能力用实际毫秒或 Token 数结算，时长类最低计 1 秒。供应商费率根据模型配置分别核算。

在「任务与 AI → 供应商与模型」配置标准能力及模型，再用「配置模型成本」登记每个模型的费率或适配器承诺的单次成本上限。带参考图和不带参考图的火山海报模型分别计价。未配置成本、预计毛利不足或预算暂停的模型会被排除。免费调用只路由到已配置为零成本的模型。供应商回执缺少必要计量、成本异常或超预算时，作业进入对账，相关模型暂停参与新调度。核实原作业或释放预占可在后台处理。

升级前请为在售套餐和标准能力发布人民币版本，并补齐模型成本。原去字幕时长和 AI 点数保存在历史账本，原单位的充值码由发码方核对处理。升级前的未确认报价需要重新获取，已提交作业按原快照处理。

#### OpenDesign Go MAGI-2

在「任务与 AI → 供应商与模型」添加「OpenDesign Go · MAGI-2」，配置「视频生成 → MAGI-2」，登记按秒的供应商成本，通过连通性测试后启用。桌面端可提交 4 秒或 5 秒的 1080p 分镜视频。

Windows 开发机的代理如果为 OpenDesign 域名返回 `198.18.0.0/15` 合成地址，可在运行 `Start-RemoteLocal.ps1` 前设置 `$env:GINADMIN_OPEN_DESIGN_PUBLIC_DNS = '1'`。该设置仅在 OpenDesign 媒体连接收到此类地址时通过 Google Public DNS 查询 IPv4，服务端继续校验实际连接地址。 [Google Public DNS JSON API](https://developers.google.com/speed/public-dns/docs/doh/json)

#### 剧情解析

在火山引擎供应商的「配置能力与模型」中添加「剧情解析 → MediaKit 剧本还原」，并确认 API Key 有 AI MediaKit 调用权限。使用阿里云时新增「阿里云 ADB · 视频分镜」供应商，填写已开通的多模创作平台 HTTPS 服务域名及 API Key，配置该模型的实际成本后启用。若「剧情解析」使用手动路由，同时加入需要开放的模型。发布「剧情解析」的按秒价格，并确认后端的 `ffprobe` 可用、私有对象的签名 HTTPS 下载地址能被供应商访问。 [火山剧本还原 API](https://docs.volcengine.com/docs/intelligent-processing/drama-script?lang=zh) · [阿里云 ADB 视频分镜](https://help.aliyun.com/zh/analyticdb/analyticdb-for-mysql/1-capacity-overview)

桌面端在「剧本逆向工厂」的「反推剧本」选择解析方式。支持单集不超过 2 GiB 的 MP4 或 MOV。客户端先提交原片 SHA-256、文件大小和分析参数。已有可复用结果时直接取结果。需要重新分析时，优先使用该授权已通过校验的对象版本。原片首次传输由桌面直传公网 HTTPS 私有对象存储，服务端核验对象版本、大小和 SHA-256，并在派发前通过分段读取核验原片时长。火山完成后，服务端在供应商链接有效期内归档完整结果包。

原片 SHA-256、文件大小、解析服务和剧本格式均相同才复用历史结果。成功结果可复用六个月，以零费用交付。同一授权的重复提交会继续观察进行中的同源同配置作业。用指纹查重时可访问该授权已有的结果和服务端明确启用的联调样片。跨授权复用其他结果前，先核验该授权拥有相同原片。存储桶的 `production/result/` 当前和历史版本需至少保留六个月。

本地样片包含《灾年逆袭我靠穿越养全家》和《归墟》第 1 集。在 `admin-platform` 目录运行 `./Start-RemoteLocal.ps1 -DramaCacheSeeds ./drama-cache-seeds.json` 可将工作区 `output` 里的实测火山包加入本机服务的联调缓存。隔离 SQLite 实例也可通过 `GINADMIN_DRAMA_CACHE_SEEDS` 指定同一清单。使用相同原片和默认火山剧本格式时，联调无需传输原片。

派发尽量让同一路由下的不同卡密轮流获得空位，空闲容量可由单个客户使用。每个工作进程最多同时派发 8 项、轮询 12 项，已受理作业的轮询逐步降频并分散到不同时间。桌面等待云端期间释放本地制作名额，状态查询按账号合批，每次可查询 50 集。火山 MediaKit 同一供应商连接内的能力共用并发额度。配置时按账号实际配额填写，建议同一主账号使用同一条供应商连接。排队 30 分钟仍未派发时退回预占并允许客户端重试。供应商持续确认运行时任务会继续处理。连续无法确认状态 5 分钟后停止自动轮询，客户端可手动重查已取得任务号的原作业。无法确认是否提交或费用存在争议时，保留原账并进入对账。

解析结果按时间对应到原片分镜。同一原片调整切点时会复用已下载的解析包。原片分镜复核中可导出解析包，包含原始 JSON、任务回执和供应商实际提供的 Markdown、角色图片、场景截图及分离音轨。

#### 火山引擎模型配置

在「任务与 AI → 供应商与模型」选择「火山引擎」。连接信息中填写从火山引擎「访问控制 → API 访问密钥」取得的统一 API Key Secret。MediaKit、豆包语音、方舟和智能视觉共用这一凭证，按所选模型授予对应的服务权限。豆包语音适配器在提交和查询时通过 `X-Api-Key` 传递该凭证。第二步逐行选择标准能力与模型版本，并为各模型设置成本。 [火山引擎 API Key 产品支持列表](https://docs.volcengine.com/docs/iam/api-access-key-management?lang=zh) · [豆包录音识别鉴权](https://docs.volcengine.com/docs/doubao-voice/large-model-recording-file-recognition-standard-version-api?lang=zh)

| 标准能力 | 可配置的模型 | 私有适配器 |
| --- | --- | --- |
| 视频去字幕 | 标准版、精细化版本 | MediaKit |
| 语音识别 | MediaKit 语音转字幕、豆包录音文件识别 1.0 或 2.0 | MediaKit、豆包语音 |
| 标题生成、简介生成 | 豆包 Seed 2.1 Lite 或 Pro | 方舟 Responses |
| 海报生成、图片生成 | 通用 3.0 文生图、SeedEdit 3.0 图生图 | 智能视觉 |
| 图像特效 | 多风格图像特效 | 智能视觉 |

同一供应商的旧连接可直接使用「配置能力与模型」。去字幕精细化版本、文本模型、文生图和图生图可分开保存和计价。需要兼顾有参考图和无参考图的任务时，分别为图生图和文生图添加路由。模型更新后，已受理作业按保存的模型和适配器继续轮询。 [方舟 Responses 结构化输出](https://docs.volcengine.com/docs/ark/responses-api-structured-output?lang=zh)

如果使用阿里云语音识别，添加阿里云连接并选择录音文件识别模型。输入项目地域、AppKey、AccessKey ID 和 AccessKey Secret。凭证加密保存在服务端。「检查配置」核验本地配置，实际权限由真实作业核验。

```mermaid
flowchart LR
    A["业务调用 · 标准能力与素材"] --> B["Go AI 服务 · 报价并预占人民币"]
    C["管理配置 · 供应商凭证、能力、模型版本、成本"] --> D["调度 · 输入匹配、成本门槛和并发"]
    B --> D
    D --> E["作业快照 · 供应商、模型版本、执行适配器"]
    E --> F["私有适配器 · MediaKit / 豆包语音 / 方舟 / 智能视觉"]
    F --> G["标准化结果 · 产物、用量、成本"]
    G --> H["AI 钱包结算与财务对账"]
```

桌面端「补图 → 海报」可自动选择、文生图或图生图。无参考图时使用通用 3.0 文生图，有参考图时使用 SeedEdit 3.0。图生图会尽量保留参考图的宽高比。「补图 → 图像特效」可选毛毡 3D 拍立得、像素世界、泡罩人偶、毛绒玩偶或迷你世界玩偶。参考图优先使用已有海报，其次使用成片截帧。「检查配置」验证凭证格式，实际权限由生成作业验证。

「剧目管理」支持单部或批量生成候选剧名。已有手工录入的新剧名时，生成后可从候选中手动选择。「补图 → 简介」读取剧目文件夹中的剧情文本。设置了输出目录后，简介和文生海报可以在转码前保存到该目录的「制作材料」。

在「任务与 AI → 供应商与模型」填写适配器公网 HTTPS 地址和访问令牌，设置能力、模型版本、优先级、并发与超时，测试通过后启用，无需重启。令牌加密保存，查询不返回原始值。旧环境变量引用可继续运行，停用后可录入地址与令牌迁移为在线配置。实际供应商协议由适配器转换。服务端调用以下 POST 接口。

新增供应商的第二步可扫描模型列表，按名称或标识筛选，也可手动输入。自定义适配节点可通过 `GET /models` 返回 `{"data":[{"id":"model-id","display_name":"显示名称"}]}` 供后台读取，使用同一访问令牌。模型扫描用于读取候选模型，作业连通性仍由适配器测试确认。

| 适配器路径 | 合约 |
| --- | --- |
| `health` | 返回 `{"state":"healthy"}` 表示可用。 |
| `ensure` | 按 `attempt_id` 幂等受理，携带作业、模型版本、结构化输入和只读素材签名 URL。必须执行 `usage_limit`、`output_count` 和 `max_cost_micros` 预算限制。 |
| `status` | 查询同一 `attempt_id`，已有外部作业号时同时提供 `provider_job_id`。 |
| `cancel` | 请求停止同一尝试，返回供应商能够确认的当前状态。 |
| `stage-artifact` | 按 `attempt_id` 和 `artifact_ref` 幂等将指定产物上传到 `upload_grant`。按授权中的方法与签名头传输并返回 `accepted` 或 `uploaded`。 |

成功回执包括 `state`、`provider_job_id`、`artifact_ref`、`sha256` 和 `size_bytes`。文本按量结算时填写 `usage.input_tokens`、`usage.output_tokens`。视频生成和去字幕填写实际 `usage.duration_ms`，兼容原回执的顶层 `duration_ms`。回执结算须填写 `cost_micros`（人民币百万分之一元）和 `currency: "CNY"`，兼容人民币分字段 `cost_minor`。供应商失败或取消但有实际费用时也应返回成本。统一文件服务核验产物对象的版本、摘要和大小。结果待核实时保留原尝试。适配器仅使用服务端发放的素材地址，业务输入字段按数据处理。

客户端在同一任务下申请私有素材、调用 `/tasks/{id}/ai-quotes` 获取报价，再通过 `/tasks/{id}/ai-jobs` 提交报价编号及 `confirmed: true`。桌面端获得标准能力、预占额度、实际结算量和任务结果。图片生成请求使用 `image_generation` 及 `prompt`，视频生成使用 `video_generation`、`prompt` 和 `duration_ms`，可附一张参考图。图片和视频生成通过已配置的适配器模型提供。写请求沿用 UUID 格式的 `Idempotency-Key`。作业完成后使用 `/artifacts/{job_id}/download-grants` 领取产物的下载授权。

### 客户端版本发布

从文件列表上传安装包，在版本记录中关联文件编号。设置 `GINADMIN_RELEASE_PUBLIC_KEY` 为可信 Ed25519 公钥，编码为无填充的 Base64URL。签名对象使用 `ReleaseManifest` 的紧凑 UTF-8 JSON，字段按结构体定义顺序序列化。管理端校验签名、文件大小与 SHA-256 后发布到指定平台、架构和通道。桌面更新查询返回签名清单及对应文件的短期下载地址。已有版本仍支持通过 `GINADMIN_RELEASE_DIR` 和 `GINADMIN_RELEASE_BASE_URL` 分发。

### 设备码、主板与 IP 地区

设备详情展示最近一次授权验证的 IP 及地区、设备码及其来源、主板制造商、型号与版本，以及 CPU、逻辑处理器、内存、显卡、系统版本和架构。更新后的桌面端会在激活、换卡和恢复会话时上报设备摘要。既有设备绑定在下次恢复会话时补齐信息。主板序列号、硬件 UUID 和随机盐保留在桌面端。

IP 地区通过 [ip2region 离线库](https://github.com/lionsoul2014/ip2region/tree/v3.19.0/data) 查询。将 `ip2region_v4.xdb` 和 `ip2region_v6.xdb` 放入服务工作目录下的 `data/ip2region`，或通过 `GINADMIN_IP_REGION_DIR` 指定包含两个文件的目录。回环与内网地址按网络范围显示，公网地址的地区为估算。使用反向代理时，可用 `GINADMIN_TRUSTED_PROXIES` 指定受信代理的 CIDR，以空格分隔，由这些代理维护 `X-Forwarded-For`。

### 业务接口传输

网页和桌面通过 `POST /api/v1/secure` 调用业务接口，原业务路径的直连请求返回 426。`GET /api/v1/secure-key` 发布 HPKE 公钥，`/health` 提供健康检查。有效加密请求的业务状态、结果和错误均封装在密文里。登录 Cookie 使用浏览器的 HttpOnly 和 SameSite 机制，对外由 HTTPS 保护 Cookie、公钥发现与网页资源。

网关使用 RFC 9180 HPKE P-256/HKDF-SHA256/AES-256-GCM。桌面请求使用 Ed25519 签名绑定密文上下文、时间与请求内容。授权后，独立方向的 AES-256-GCM 密钥由 HPKE 导出器与设备码、设备公钥标识、授权、会话及短期访问凭证派生。刷新凭证继续绑定原设备公钥。网关使用时间窗口和数据库唯一约束拦截重放，并按来源 IP、已验证的设备公钥和激活请求类别限流。

升级时同时部署新版 Go 服务、管理网页和桌面客户端。对外入口使用 HTTPS。直接监听非回环地址时 Go 需要 TLS 证书和密钥，可将 Go 绑定回环地址并由 HTTPS 反向代理转发 `/api/`。

## 构建与部署

在 `web` 目录运行 `npm run build`。本机也可以直接用后端提供编译后的页面。在 `server` 目录持有同一组管理员环境变量，并运行以下命令。

```powershell
$env:GINADMIN_ORIGIN = 'http://127.0.0.1:8040'
.\ginadmin.exe start -s ../web/dist
```

对外部署使用同源 HTTPS，让反向代理转发 `/api/`，并将 `GINADMIN_ORIGIN` 设置为浏览器访问的完整源，末尾不加斜杠。密钥与密码哈希由部署环境注入。备份 SQLite 数据时一并保管原密钥，已绑定的 TOTP 密钥依赖它解密。默认配置适用于单实例。

在 `server` 目录运行 `go test ./...`。上游 Redis 测试需要通过 `GINADMIN_TEST_REDIS` 指定隔离的测试实例。

## 使用远端 PostgreSQL 和 Redis 在本机运行

本机这套配置使用 PostgreSQL 的 `post-workspace` 数据库及独立的 `drama_admin_local` schema，Redis 使用逻辑库 `15`。角色缓存、会话撤销和限流都使用这一个 Redis 逻辑库。本机监听 `127.0.0.1:8040`，远端数据库端口目前使用非 TLS 连接。

在 `admin-platform` 目录运行下面的命令启动。连接配置保存在 Windows 当前用户加密的 `.data/remote-runtime.local`，并由启动脚本注入子进程。

```powershell
.\Start-RemoteLocal.ps1
```

后端源码有更新时，先在 `server` 目录运行 `go build -o ginadmin.exe .`，再回到 `admin-platform` 执行脚本。脚本会显示所用的 PostgreSQL 数据库、schema 和 Redis 库号。桌面客户端在 `desktop-client` 目录运行 `npm run dev`，默认连接同一个 `8040` 端口。

此启动脚本默认启用本地文件存储。需要使用 OSS 时，可传入 `-AssetStorage oss` 或设置 `GINADMIN_ASSET_STORAGE=oss`。

本机首次登录可用以下命令读取已生成的管理员手机号和初始密码，然后在 [本地管理平台](http://127.0.0.1:8040) 完成 Google Authenticator 绑定。

```powershell
$settings = Import-Clixml .\.data\remote-runtime.local
$settings.RootPhone
[Net.NetworkCredential]::new('', $settings.RootLoginPassword).Password
```

如需在其他环境运行，设置 `GINADMIN_POSTGRES_DSN` 为 PostgreSQL URI，包含该应用已有的独立 schema，例如通过 `search_path=drama_admin_local` 指定。设置 `GINADMIN_REDIS_ADDR`、`GINADMIN_REDIS_DB` 和 `GINADMIN_REDIS_PASSWORD` 连接相应 Redis；使用 Redis ACL 用户名时可加 `GINADMIN_REDIS_USERNAME`。管理员配置仍使用前文的环境变量。
