import { theme } from 'ant-design-vue'
import type { ThemeConfig } from 'ant-design-vue/es/config-provider/context'

const light = {
  '--ink-900': '#151c21',
  '--ink-800': '#222d35',
  '--ink-700': '#33414a',
  '--ink-500': '#53626c',
  '--ink-400': '#65747d',
  '--paper': '#ecf0ee',
  '--surface': '#ffffff',
  '--surface-alt': '#f6f8f7',
  '--line': '#d9e0dc',
  '--line-strong': '#b7c3be',
  '--signal': '#bd392a',
  '--signal-dark': '#a93124',
  '--signal-soft': '#fceae7',
  '--primary-fill': '#c63a2b',
  '--monitor': '#127451',
  '--monitor-soft': '#e5f4ed',
  '--amber': '#8c5a0e',
  '--amber-soft': '#fcf1de',
  '--info': '#24648f',
  '--info-soft': '#e7f0f7',
  '--chrome': '#1b242b',
  '--chrome-text': '#f5f8f7',
  '--chrome-muted': '#b7c0c4',
  '--chrome-hover': '#303b44',
  '--chrome-line': '#303b44',
  '--chrome-accent': '#ff826f',
  '--scrollbar-thumb': '#9ba9a4',
}

type Palette = typeof light
type ColorScheme = 'light' | 'dark'

const dark: Palette = {
  '--ink-900': '#e3eae8',
  '--ink-800': '#c8d3d1',
  '--ink-700': '#b7c5c3',
  '--ink-500': '#aebdbb',
  '--ink-400': '#8fa29f',
  '--paper': '#161d21',
  '--surface': '#202a30',
  '--surface-alt': '#263239',
  '--line': '#39474e',
  '--line-strong': '#56676d',
  '--signal': '#ff9c8b',
  '--signal-dark': '#ffb3a6',
  '--signal-soft': '#492e2c',
  '--primary-fill': '#bd392a',
  '--monitor': '#82d7b4',
  '--monitor-soft': '#253d36',
  '--amber': '#edc57c',
  '--amber-soft': '#433826',
  '--info': '#94c9ee',
  '--info-soft': '#253b4a',
  '--chrome': '#10171b',
  '--chrome-text': '#f0f6f5',
  '--chrome-muted': '#aabbb8',
  '--chrome-hover': '#25333a',
  '--chrome-line': '#2c3a40',
  '--chrome-accent': '#ff9c8b',
  '--scrollbar-thumb': '#586d73',
}

const warm: Palette = {
  '--ink-900': '#302823',
  '--ink-800': '#493b32',
  '--ink-700': '#594a40',
  '--ink-500': '#6b5a4d',
  '--ink-400': '#77665a',
  '--paper': '#efe7dc',
  '--surface': '#fffaf3',
  '--surface-alt': '#f7efe4',
  '--line': '#e2d4c6',
  '--line-strong': '#c9b6a5',
  '--signal': '#a14433',
  '--signal-dark': '#883728',
  '--signal-soft': '#f7e5dc',
  '--primary-fill': '#a14433',
  '--monitor': '#396a48',
  '--monitor-soft': '#e7efe1',
  '--amber': '#8a5717',
  '--amber-soft': '#f5e8d0',
  '--info': '#466383',
  '--info-soft': '#e8edf1',
  '--chrome': '#312823',
  '--chrome-text': '#fff5e9',
  '--chrome-muted': '#cdbcb0',
  '--chrome-hover': '#4b3d34',
  '--chrome-line': '#4b3d34',
  '--chrome-accent': '#ff957e',
  '--scrollbar-thumb': '#ad9684',
}

export const themes = {
  light: { label: '浅色', scheme: 'light', palette: light },
  dark: { label: '深色', scheme: 'dark', palette: dark },
  warm: { label: '暖色', scheme: 'light', palette: warm },
} satisfies Record<string, { label: string; scheme: ColorScheme; palette: Palette }>

export type ThemeName = keyof typeof themes
export type ThemePreference = ThemeName | 'system'

/** 桌面端使用本机字体。 */
const fontFamily =
  'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif'

export const metrics = {
  fontSize: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, heading1: 26, heading2: 20, heading3: 16 },
  control: { heightSM: 28, height: 34, heightLG: 40 },
  radius: { sm: 4, md: 6, lg: 10 },
  sidebarWidth: 224,
  headerHeight: 60,
  titleBarHeight: 34,
} as const

export function createAntdTheme(name: ThemeName): ThemeConfig {
  const { scheme, palette } = themes[name]
  return {
    algorithm: scheme === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: palette['--primary-fill'],
      colorPrimaryText: palette['--signal'],
      colorSuccess: palette['--monitor'],
      colorSuccessBg: palette['--monitor-soft'],
      colorWarning: palette['--amber'],
      colorWarningBg: palette['--amber-soft'],
      colorError: palette['--signal'],
      colorErrorBg: palette['--signal-soft'],
      colorInfo: palette['--info'],
      colorInfoBg: palette['--info-soft'],
      colorLink: palette['--info'],
      colorTextBase: palette['--ink-900'],
      colorText: palette['--ink-900'],
      colorTextSecondary: palette['--ink-500'],
      colorTextTertiary: palette['--ink-400'],
      colorTextHeading: palette['--ink-900'],
      colorTextDescription: palette['--ink-500'],
      colorTextPlaceholder: palette['--ink-400'],
      colorBgBase: palette['--surface'],
      colorBgLayout: palette['--paper'],
      colorBgContainer: palette['--surface'],
      colorBgElevated: palette['--surface'],
      colorFillAlter: palette['--surface-alt'],
      colorBorder: palette['--line-strong'],
      colorBorderSecondary: palette['--line'],
      colorSplit: palette['--line'],
      fontFamily,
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
      controlHeight: metrics.control.height,
      controlHeightSM: metrics.control.heightSM,
      controlHeightLG: metrics.control.heightLG,
      borderRadius: metrics.radius.md,
      borderRadiusSM: metrics.radius.sm,
      borderRadiusLG: metrics.radius.lg,
    },
  }
}
