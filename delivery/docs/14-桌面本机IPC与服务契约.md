# 桌面本机 IPC 与服务契约

2026-11-21 · 接口规划已审阅，补充浏览器预览约定

桌面沿用 ElectronEgg v5 模板、已确认的页面和路由。业务读取和修改由 Vue 通过 preload 调用具名 IPC，Electron 主进程按能力转发到本机 ee-go 或 [云端 API](06-接口与数据契约草案.md)。Go 与 SQLite 承接任务草稿、设置和恢复记录，Vue 管理界面临时状态。框架位置见 [ElectronEgg 开发参考](../../desktop-client/llms.txt)。

## 1 桌面调用方式

- 通道采用 ElectronEgg 约定的 `controller/{domain}/{action}`。表中“主进程”是系统对话框、凭证、云端 HTTPS 或系统资源，“Go”是本机队列、数据、文件与媒体能力，“编排”表示调用涉及两端。
- 仅对表内实际实现并授权的通道开放桥接。渲染层收到 `{data,request_id}` 或 `{error:{code,message,retryable,details?},request_id}`；接收事件时只转发业务 payload。读取和写入由对应会话、任务、目录授权范围和请求版本约束。
- 用不透明的 `directory_ref`、`file_ref`、`local_artifact_id` 等句柄携带用户已授权的资源。对话框取消返回 `cancelled`，不会清除原选择。文件打开前校验真实路径、权限、允许的操作和路径归属。显示路径仅用于界面。
- ee-go 私有传输候选为 `GET /local/v1/health` 与 `POST /local/v1/rpc/{domain}/{action}`。Electron 使用经握手确认的本机地址和认证材料。仅 Go 和编排中已登记的 Go 操作映射至私有 RPC。对话框、设备凭证和露出给界面的云端编排保留在主进程控制器。
- 长操作返回本机操作 ID，按事件提供进展，重启后可查询。状态来自 Go 的持久记录及已同步的云快照。签名许可和内部令牌保留在有权限的进程。

本地字段默认必填，`?` 标示可选。以下通道与字段均为拟定契约。

### 桌面前端的 Web 预览

从 `desktop-client` 运行 `npm run dev-frontend` 后，可以用普通浏览器打开桌面前端，在预览模式下测试页面和路由。页面通过同一个 `frontend/src/utils/ipcRenderer.js` 调用入口按运行环境选择传输。

| 环境 | 调用去向 |
| --- | --- |
| Electron 且 preload 已接入 | 通过实际 IPC 调用主进程，保留原始错误反馈。 |
| 普通浏览器 | 使用 `frontend/src/mock/ipc.js` 中按通道登记的 Mock。开发预览和页面元素测试采用相同的页面及路由。 |
| Electron 且 preload 未接入 | 显示桌面 IPC 未连接。 |

当前已接线的示例通道在两种可用环境返回相同数据。浏览器预览页使用现有演示数据，新增业务通道时同步登记对应的 Mock 输入与响应。未登记的 Mock 通道明确报错。这个入口供桌面渲染层测试使用，管理网页的服务端访问按云端 API 契约接入。 [浏览器与桌面验证入口](../../desktop-client/README.md) · [Electron preload 桥接](https://www.electronjs.org/docs/latest/api/context-bridge)

## 2 授权、系统与云端适配

| IPC 通道 | 归属 | 请求 → 返回或行为 |
| --- | --- | --- |
| `controller/app/bootstrap` | 编排 | 无 → 应用、设备脱敏摘要、Go 健康、路径/数据迁移状态、授权视图与可用范围。包含启动失败可重试情况。 |
| `controller/auth/activate` | 主进程 | `license_key` → 脱敏授权和设备摘要。挑战、签名及凭证保存在主进程。 |
| `controller/auth/refresh` | 主进程 | 无 → 最新授权、会话状态与允许操作。区分需重新输入卡密与服务暂不可用。 |
| `controller/auth/switchLicense` | 主进程 | `new_license_key` → 验证后切换新授权。新卡失败时继续使用原授权。 |
| `controller/auth/signOut` | 编排 | `expected_session_id` → 清理当前会话、取消尚未提交的交互并更新页面。保留有归属的本机任务及文件。 |
| `controller/app/checkUpdate` | 主进程 | `channel` → 当前/新版本、校验状态和可用动作。 |
| `controller/app/startUpdate` | 主进程 | `release_id, confirmed` → 下载、校验和安装进度，运行中的工作按升级流程处理。 |
| `controller/cloud/request` | 主进程 | `operation, params, client_request_id?` → 受限的云端读取/业务结果。仅映射已注册动作，如读公告、账单、解绑查询、工单及兑换。动作与字段逐项登记，真实 URL 由主进程配置。 |

| 云端动作组 | 允许的页面调用 |
| --- | --- |
| 公告 | 公告列表、公告详情。 |
| 授权与设备 | 授权摘要、设备列表、解绑规则、提交和读取解绑申请。 |
| 额度与订单 | 钱包、流水列表和详情、订单列表及详情、兑换提交和状态。 |
| 工单 | 列表、详情、消息事件、补充、重开、附件清单及下载授权。 |
| 操作状态 | 按原请求键查当前主体可访问的业务回执。 |

表中动作的参数和响应继承 [云端契约](06-接口与数据契约草案.md)，实现时采用固定操作枚举和对应校验。媒体传输、任务许可和 AI 调度仍由具名生产操作编排。

## 3 设置、文件与任务草稿

| IPC 通道 | 归属 | 请求 → 返回或行为 |
| --- | --- | --- |
| `controller/fs/pickDirectory` | 主进程 | `purpose, current_directory_ref?` → 授权目录句柄或取消。用途包括输入、成片、剪映及导出目录。 |
| `controller/fs/pickFiles` | 主进程 | `purpose, selection_mode` → 文件句柄、扩展名与大小提示或取消。用于媒体、签章、素材和附件。 |
| `controller/settings/get` | Go | 无 → 路径引用、默认预设、临时空间设置、并发和版本。缺目录时明确引导配置。 |
| `controller/settings/update` | Go | `expected_revision, patch` → 保存的字段、版本、作用范围。校验磁盘和白名单参数；对新任务生效。 |
| `controller/settings/getReportProfile` | Go | 无 → 主体名称与签章/签名本机素材摘要、预览句柄、版本。 |
| `controller/settings/updateReportProfile` | 编排 | `expected_revision, subject_name?, seal_file_ref?, signature_file_ref?, signature_drawing_ref?, remove_fields[]?` → 经验证的资料版本。取消手签或失败时保留已生效图片。 |
| `controller/settings/previewCleanup` | Go | `categories[]` → `cleanup_plan_id, estimated_bytes, affected_items[], protected_items[]`。涵盖缓存与过期临时数据。 |
| `controller/settings/executeCleanup` | Go | `cleanup_plan_id, confirmed` → 清理结果和受占用保护的项目，提交后再次核对当前任务引用。 |
| `controller/drafts/list` | Go | `kind?,cursor?,limit?` → 当前授权主体下可恢复草稿的摘要和版本。 |
| `controller/drafts/get` | Go | `draft_id` → 文件引用、顺序、目标名称、预设、材料和已保存步骤。 |
| `controller/drafts/update` | Go | `draft_id?, kind, expected_revision?, patch` → 草稿版本和校验问题。保存名称候选来源、选择集号和当前配置。 |
| `controller/drafts/discard` | Go | `draft_id,expected_revision` → 放弃草稿。任务提交映射和源文件按引用保护。 |

## 4 选片、转码、去字幕和剪映

| IPC 通道 | 归属 | 请求 → 返回或行为 |
| --- | --- | --- |
| `controller/media/scan` | Go | `directory_ref, scan_mode, rescan?` → 扫描操作 ID；分批产出剧目树、自然序列、媒体信息和目录级错误。 |
| `controller/media/getScan` | Go | `scan_id, cursor?, limit?` → 当前进度、源文件 ID、所见指纹及摘要。重扫后仍按新结果逐集校对。 |
| `controller/media/probe` | Go | `file_refs[]` → 时长、画质、轨道、编码、帧率、可解码性与硬编适配提示。 |
| `controller/media/previewTimeline` | Go | `draft_id, draft_revision` → 每集源片区间、裁头尾、时长/速率、尾集方案及警告。 |
| `controller/media/preflight` | Go | `draft_id, draft_revision` → `preflight_id, manifest_hash, config_hash, problems[]`，覆盖文件变化、权限、各盘空间、字体、编码器、草稿目录。 |
| `controller/media/preview` | 编排 | `file_ref 或 local_artifact_id, compare_to?` → 本机预览句柄及媒体信息。授权原片和结果可以对比。 |
| `controller/subtitles/listTracks` | Go | `file_ref` → 本机可见软字幕轨、语言与格式。硬字幕框选设置保存到草稿。 |
| `controller/production/generateTitles` | 编排 | `draft_id, draft_revision, item_ids[], client_request_id` → 云端候选任务及现有状态。点击直接发起，已有手填和候选来源分别保留。 |
| `controller/production/getQuote` | 编排 | `draft_id, preflight_id, draft_revision` → 云端报价。修改参数后原报价随哈希失效。 |
| `controller/production/submit` | 编排 | `draft_id,preflight_id,quote_id,consent,client_request_id` → `batch_id,task_ids[],state`。持久化原请求、将云端批次映射到本机计划，支持恢复提交响应丢失。 |
| `controller/jianying/findInputs` | Go | `task_id? 或 directory_ref?, episode_ids[]?` → 可用成片及元数据、引用问题和选集候选。 |
| `controller/jianying/checkTarget` | Go | `target_directory_ref, expected_version?` → 版本识别、写入权、素材引用及路径兼容诊断。创建剪映任务复用生产预检与提交。 |
| `controller/jianying/relink` | Go | `local_artifact_id, replacements[], expected_revision` → 新的素材映射、校验和待验收状态。 |

## 5 任务、产物和材料

| IPC 通道 | 归属 | 请求 → 返回或行为 |
| --- | --- | --- |
| `controller/tasks/list` | 编排 | `kind?,state?,batch_id?,cursor?,limit?` → 云端任务与本机位置对应的数据、缓存时间和同步健康。 |
| `controller/tasks/get` | 编排 | `task_id` → 快照、分集与阶段摘要、费用状态、可交付成果和本机恢复状态。 |
| `controller/tasks/getEpisodes` | 编排 | `task_id,state?,cursor?,limit?` → 逐集状态、失败点、产物及可用操作。 |
| `controller/tasks/getEvents` | 编排 | `task_id,after_local_seq?,after_cloud_seq?` → 增量状态、下一游标及需要重新读取快照的原因。 |
| `controller/tasks/pauseNewWork` | Go | `paused,expected_revision` → 本机领取开关及已在运行的集。保留服务端任务归属。 |
| `controller/tasks/cancel` | 编排 | `task_id,reason?,expected_revision,client_request_id` → 取消请求状态，本机在安全点停止并等待云端最终反馈。 |
| `controller/tasks/planRetry` | 编排 | `subtask_id,intent,expected_revision` → 可重试、可续传、待核实、可复用或需重新报价的方案。 |
| `controller/tasks/retry` | 编排 | `subtask_id,retry_plan_id,consent?,client_request_id` → 单项新尝试与 generation ID，复用符合条件的旧结果。 |
| `controller/subtitles/keepOriginal` | 编排 | `episode_id,failed_subtask_id,expected_revision,confirmed` → 独立去字幕人工跳过记录。批量转码回退由执行结果记录。 |
| `controller/artifacts/list` | 编排 | `task_id,episode_id?,kind?,cursor?,limit?` → 云端/本机产物版本、可用性和人工验收。 |
| `controller/artifacts/open` | 主进程 | `local_artifact_id, mode` → 可预览、打开所在目录或交给已允许的系统应用。文件找不到时提供重新定位。 |
| `controller/artifacts/download` | 编排 | `artifact_id,output_directory_ref,client_request_id` → 拉取下载授权、下载与校验，成功后返回本机产物 ID。 |
| `controller/artifacts/review` | 编排 | `artifact_id 或 local_artifact_id,decision,expected_revision,note?` → 质量验收状态和新版本号。 |
| `controller/artifacts/relink` | Go | `local_artifact_id,replacement_file_ref,expected_revision` → 更新引用；指纹或文件类型不符时显示冲突。 |
| `controller/materials/get` | 编排 | `task_id,material_kind` → 简介、海报、分镜分析、成本等的输入、版本及处理状态。 |
| `controller/materials/save` | Go | `task_id,material_kind,expected_revision,content_or_input_refs` → 校验后的编辑版本。如需云端记录，通过任务同步提交版本摘要。 |
| `controller/materials/import` | Go | `task_id,material_kind,file_ref,expected_revision` → 校验后导入的版本与来源。 |
| `controller/materials/generateReport` | Go | `task_id,report_profile_revision,actual_items,format,output_directory_ref` → 本地报表操作 ID。用真实填写的数据和确认过的签章，生成 DOCX 及已启用的预览格式。 |
| `controller/materials/export` | Go | `task_id,material_revision_id,format,output_directory_ref` → 导出操作与产物句柄。覆盖已有产物前提示冲突并确认。 |
| `controller/materials/exportTemplate` | Go | `template_kind,output_directory_ref` → 已支持的简介输入或成本填报模板。模板版本随客户端或已启用的规则下发。 |
| `controller/subtitles/saveEdits` | Go | `local_artifact_id,expected_revision,segments[]` → 校对版本，检查时间轴、重叠及文本。 |
| `controller/subtitles/export` | Go | `subtitle_revision_id,format,output_directory_ref` → SRT/ASS 或启用的导出格式产物。 |

对于 AI 补材料，页面通过 `planRetry` 和 `retry` 提交失败重试或主动重做。本机需要生成的产物由 Go 任务执行器处理。FFmpeg 参数由结构化方案、本机能力及许可校验编译，控制器提供业务操作和允许的文件范围。

## 6 反馈准备、事件和恢复

| IPC 通道或事件 | 请求 → 返回或行为 |
| --- | --- |
| `controller/support/prepareDiagnostics` | `task_id?,subtask_id?,scope,include_log` → 诊断摘要、脱敏日志预览句柄、错误阶段和可带入的 `trace_id`。 |
| `controller/support/uploadAttachment` | `file_ref 或 diagnostics_ref,purpose,consent,client_request_id` → 经选择确认的截图或脱敏日志资产 ID。上传失败时保留表单和可重传结果。 |
| `controller/operations/get` | `operation_id 或 client_request_id` → 本机或已同步的操作进度、回执、失败原因与关联对象。 |
| `desktop/events` | `{event_id,entity_id,operation_id?,seq,revision,type,occurred_at,payload}`。供已授权页面订阅启动、扫描、下载、进度、授权及错误事件，退出页面注销监听。 |

- SQLite 写入时保存操作 ID、云请求键、任务来源、版本和事件游标。重启先读取本机快照再同步云端事件，从已校验检查点恢复。晚到的旧 generation 事件保留诊断价值，状态以当前尝试为准。
- 缓存、FFmpeg 临时文件和可恢复产物分目录。操作完成后的取消、档案打开、版本替换与错误反馈使用既有任务和来源页的上下文。
- UI 可读状态覆盖等待本机服务、选择被取消、文件变化、权限不足、预检/报价过期、SQLite 写入失败、网络中断、费用待核实和部分成功。错误详情附可复制诊断标识及下一步。
