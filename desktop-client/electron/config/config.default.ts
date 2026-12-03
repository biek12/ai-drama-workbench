// Adapted from ElectronEgg v5.0.0 for the workbench.
import path from 'node:path';
import { getBaseDir, getElectronDir } from 'ee-core/ps';
import type { Config } from 'ee-core';

/**
 * 默认配置
 */
export default (): Partial<Config> => {
  return {
    openDevTools: false,
    singleLock: true,
    windowsOption: {
      title: '短剧制作工作台',
      width: 1360,
      height: 900,
      minWidth: 900,
      minHeight: 650,
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: path.join(getElectronDir(), 'preload', 'bridge.js'),
      },
      // 无系统标题栏：改由渲染进程提供自定义头部（最小化/最大化/关闭）
      frame: false,
      // Windows 下配合自定义标题栏保留圆角与阴影的更安全做法：不透明窗口
      transparent: false,
      backgroundColor: '#dfe7f1',
      show: false,
      icon: path.join(getBaseDir(), 'public', 'images', 'logo-32.png'),
    },
    logger: {
      level: 'info', // 'fatal', 'error', 'warn', 'info', 'debug', 'trace' or 'silent'
      rotator: 'daily', // daily, hourly
      dateFormat: 'yyyy-MM-dd',
      maxSize: '100m',
      redact: [],
      redactCensor: '[Redacted]',
      timestamp: true,
      depthLimit: 5,
      timezone: 'Asia/Shanghai',
      name: 'ee',
      appLogName: 'ee.log',
      coreLogName: 'ee-core.log',
      errorLogName: 'ee-error.log'
    },
    remote: {
      enable: false,
      url: ''
    },
    socketServer: {
      enable: false,
      port: 7070,
      path: "/socket.io/",
      connectTimeout: 45000,
      pingTimeout: 30000,
      pingInterval: 25000,
      maxHttpBufferSize: 1e8,
      transports: ["polling", "websocket"],
      cors: {
        origin: true,
      },
      channel: 'socket-channel'
    },
    httpServer: {
      enable: false,
      https: {
        enable: false,
        key: '/public/ssl/localhost+1.key',
        cert: '/public/ssl/localhost+1.pem'
      },
      protocol: 'http://',
      host: '127.0.0.1',
      port: 8040,
      cors: { origin: '*' },
      body: {
        multipart: false,
        formidable: { keepExtensions: false }
      },
      filterRequest: {
        uris: [],
        returnData: ''
      },
    },
    mainServer: {
      protocol: 'file://',
      indexPath: '/public/dist/index.html',
      channelSeparator: '/',
    }
  }
}
