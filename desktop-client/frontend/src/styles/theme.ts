import type { ThemeConfig } from 'ant-design-vue/es/config-provider/context'

/**
 * CUT ROOM / 剪辑间 — 主题 Token
 *
 * 视觉语言取自短剧后期剪辑控制室：
 * - 机身墨色用于侧栏与标题，工位台面用于内容区
 * - 录制红 / 监看绿 / 警告琥珀对应「待处理 / 已完成 / 部分成功」状态语义
 *
 * 这是全局主题的唯一来源：antd 组件、全局样式与页面局部样式都从这里取值。
 */
export const colors = {
  ink900: '#151C21',
  ink850: '#1B242B',
  ink800: '#222D35',
  ink700: '#33414A',
  ink500: '#5D6B74',
  ink400: '#8B979E',
  paper: '#ECF0EE',
  surface: '#FFFFFF',
  surfaceAlt: '#F6F8F7',
  line: '#D9E0DC',
  lineStrong: '#C6D0CB',
  signal: '#D8402F',
  signalDark: '#C33425',
  signalSoft: '#FCEAE7',
  monitor: '#15805B',
  monitorSoft: '#E5F4ED',
  amber: '#B77A15',
  amberSoft: '#FCF1DE',
  info: '#2C6E9C',
  infoSoft: '#E7F0F7',
} as const

/**
 * 桌面客户端 CSP 限制 font-src 'self'，无法加载在线字体。
 * 因此使用本机字体栈：英文/数字优先 Inter，中文走系统黑体；
 * 等宽字体只用于时间码、任务 ID、时长等需要逐位对齐的场景。
 */
export const fontFamilySans =
  'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif'
export const fontFamilyMono =
  '"JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace'

/** 4px 基准的间距、字号与控件尺寸（px） */
export const metrics = {
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 },
  fontSize: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, heading1: 26, heading2: 20, heading3: 16 },
  control: { heightSM: 28, height: 34, heightLG: 40 },
  radius: { sm: 4, md: 6, lg: 10 },
  sidebarWidth: 224,
  headerHeight: 60,
  /** 无框窗口的自定义标题栏高度 */
  titleBarHeight: 34,
} as const

/**
 * 把 token 注入 antd-vue ConfigProvider。
 * 组件级配置只做「收敛尺寸 + 对齐语义色」，不改变任何组件的行为与结构。
 */
export const antdTheme: ThemeConfig = {
  token: {
    // 语义色：与 demo/tasks.ts 的 warning / error / success 一一对应
    colorPrimary: colors.signal,
    colorSuccess: colors.monitor,
    colorWarning: colors.amber,
    colorError: colors.signal,
    colorInfo: colors.info,

    // 中性色与文字
    colorTextBase: colors.ink900,
    colorText: colors.ink900,
    colorTextSecondary: colors.ink500,
    colorTextTertiary: colors.ink400,
    colorTextHeading: colors.ink900,
    colorTextDescription: colors.ink500,
    colorBgBase: colors.surface,
    colorBgLayout: colors.paper,
    colorBgContainer: colors.surface,
    colorBgElevated: colors.surface,
    colorFillAlter: colors.surfaceAlt,
    colorBorder: colors.line,
    colorBorderSecondary: colors.line,
    colorSplit: colors.line,

    // 字体与字阶
    fontFamily: fontFamilySans,
    fontSize: metrics.fontSize.md,
    fontSizeSM: metrics.fontSize.sm,
    fontSizeLG: metrics.fontSize.lg,
    fontSizeXL: metrics.fontSize.xl,
    fontSizeHeading1: metrics.fontSize.heading1,
    fontSizeHeading2: metrics.fontSize.heading2,
    fontSizeHeading3: metrics.fontSize.heading3,
    fontWeightStrong: 700,
    lineHeight: 1.55,
    lineHeightHeading1: 1.25,
    lineHeightHeading2: 1.3,
    lineHeightHeading3: 1.4,

    // 控件尺寸：比 antd 默认更紧凑，但保留可点击面积
    controlHeight: metrics.control.height,
    controlHeightSM: metrics.control.heightSM,
    controlHeightLG: metrics.control.heightLG,
    borderRadius: metrics.radius.md,
    borderRadiusSM: metrics.radius.sm,
    borderRadiusLG: metrics.radius.lg,

    // 极轻阴影：靠描边建立层级，而非通用 SaaS 灰阴影
    boxShadow: '0 1px 2px rgba(21,28,33,.05)',
    boxShadowSecondary: '0 2px 8px rgba(21,28,33,.06)',
  },
  /**
   * 组件级视觉（菜单底色/选中态、表格、标签、步骤、标签页）统一在
   * styles/layout.scss 与各组件 scoped 样式中用 CSS 覆盖实现。
   * 原因：当前 ant-design-vue 版本的组件级 ComponentToken 类型无法被 TS 正确展开，
   * 用 CSS 覆盖既保证类型安全，也让视觉更可控。
   */
}

export default antdTheme
