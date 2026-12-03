import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Checkbox,
  ConfigProvider,
  Descriptions,
  Divider,
  Empty,
  Form,
  Input,
  InputNumber,
  Layout,
  List,
  Modal,
  Progress,
  Radio,
  Result,
  Segmented,
  Select,
  Space,
  Spin,
  Statistic,
  Steps,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'ant-design-vue'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import 'ant-design-vue/dist/reset.css'
import './assets/global.css'
import 'virtual:uno.css'
import './styles/utilities.css'
import './styles/layout.scss'
import './styles/_glass.scss'
import App from './App.vue'
import globalComponents from './components/global/index.js'
import { createAppRouter } from './router/index.js'
import { useAppearanceStore } from './stores/appearance'

// 桌面端：禁止用鼠标选中文本。CSS（global.css 的 user-select: none）为主，
// 这里在事件层兜底，避免第三方组件内联样式意外覆盖；表单/可编辑区域照常放行。
const SELECTABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), code, pre, .selectable, .ant-alert-message, .ant-alert-description, .notice-body, .issue-message, .pipeline-script'
document.addEventListener('selectstart', (event) => {
  const target = event.target
  if (target instanceof Element && target.closest(SELECTABLE)) return
  event.preventDefault()
})

const app = createApp(App)
const pinia = createPinia()
const router = createAppRouter(pinia)

app.use(pinia)
useAppearanceStore(pinia)
app.use(router)

const antComponents = [
  Alert, AntApp, Button, Card, Checkbox, ConfigProvider, Descriptions, Divider, Empty,
  Form, Input, InputNumber, Layout, List, Modal, Progress, Radio, Result, Segmented, Select, Space, Spin,
  Statistic, Steps, Table, Tabs, Tag, Typography,
]

for (const component of antComponents) app.use(component)
for (const [name, component] of Object.entries(globalComponents)) app.component(name, component)

void router.isReady().then(() => app.mount('#app'))
