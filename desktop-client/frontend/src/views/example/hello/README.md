# ElectronEgg IPC 示例

保留官方模板的示例目录和 `/example` 路由。进入原型预览后，可在当前窗口导航至 `#/example`。此页用于验证桌面 IPC 和浏览器 Mock。

- 在 Electron 中点击「调用主进程」。ElectronEgg 将 `controller/example/test` 分发到 `electron/controller/example.ts`，成功显示 `hello electron-egg`，失败显示可读错误。
- 在普通浏览器中点击「调用 Mock」。调用通过同一个前端 IPC 入口，返回该通道已登记的同结构数据。
- Electron 桥接异常时，页面显示「桌面 IPC 未连接」并禁用调用。
