import { RouteName } from './names'

/** @type {import('vue-router').RouteRecordRaw[]} */
const routerMap = [
  {
    path: '/production/dramas/:dramaId/storyboard',
    name: RouteName.storyboardWorkbench,
    component: () => import('../views/production/storyboard/StoryboardWorkbench.vue'),
    meta: { title: '分镜演算台', section: 'production' },
  },
  {
    path: '/activation',
    name: RouteName.activation,
    component: () => import('../views/activation/ActivationPage.vue'),
    meta: { title: '激活工作台' },
  },
  {
    path: '/',
    component: () => import('../layouts/WorkbenchLayout.vue'),
    children: [
      {
        path: '',
        name: RouteName.home,
        component: () => import('../views/home/HomePage.vue'),
        meta: { title: '首页', section: 'home' },
      },
      {
        path: 'production',
        redirect: { name: RouteName.transcode },
        meta: { section: 'production' },
        children: [
          {
            path: 'transcode',
            name: RouteName.transcode,
            component: () => import('../views/production/transcode/DramaLibraryPage.vue'),
            meta: { title: '剧目管理' },
          },
          {
            path: 'dramas/:dramaId',
            name: RouteName.dramaDetail,
            component: () => import('../views/production/transcode/DramaDetailPage.vue'),
            meta: { title: '剧目详情' },
          },
          {
            path: 'transcode/new',
            name: RouteName.transcodeNew,
            redirect: { name: RouteName.tasks, query: { kind: 'transcode' } },
          },
          {
            path: 'erase',
            name: RouteName.erase,
            component: () => import('../views/production/erase/ErasePage.vue'),
            meta: { title: '独立去字幕' },
          },
          {
            path: 'draft',
            name: RouteName.draft,
            component: () => import('../views/production/draft/DraftPage.vue'),
            meta: { title: '制作工程图' },
          },
        ],
      },
      {
        path: 'tasks',
        name: RouteName.tasks,
        component: () => import('../views/tasks/list/TaskListPage.vue'),
        meta: { title: '任务中心', section: 'tasks' },
      },
      {
        path: 'tasks/:taskId',
        component: () => import('../layouts/TaskDetailLayout.vue'),
        redirect: (to) => ({ name: RouteName.taskProgress, params: to.params, query: to.query }),
        meta: { section: 'tasks' },
        children: [
          {
            path: 'progress',
            name: RouteName.taskProgress,
            component: () => import('../views/tasks/progress/TaskProgressPage.vue'),
            meta: { title: '进度与分集' },
          },
          {
            path: 'output',
            name: RouteName.taskOutput,
            component: () => import('../views/tasks/output/TaskOutputPage.vue'),
            meta: { title: '处理结果' },
          },
          {
            path: 'materials',
            name: RouteName.taskMaterials,
            component: () => import('../views/tasks/materials/TaskMaterialsPage.vue'),
            meta: { title: '制作材料' },
          },
        ],
      },
      {
        path: 'settings',
        component: () => import('../layouts/SettingsLayout.vue'),
        redirect: { name: RouteName.settingsPaths },
        meta: { section: 'settings' },
        children: [
          {
            path: 'paths',
            name: RouteName.settingsPaths,
            component: () => import('../views/settings/paths/PathsPage.vue'),
            meta: { title: '转码设置' },
          },
          {
            path: 'ai',
            name: RouteName.settingsAi,
            component: () => import('../views/settings/AiSettingsPage.vue'),
            meta: { title: 'AI 设置' },
          },
          {
            path: 'materials',
            name: RouteName.settingsMaterials,
            component: () => import('../views/settings/materials/MaterialSettingsPage.vue'),
            meta: { title: '成本报表' },
          },
          {
            path: 'system',
            name: RouteName.settingsSystem,
            component: () => import('../views/settings/system/SystemPage.vue'),
            meta: { title: '存储清理' },
          },
          {
            path: 'about',
            name: RouteName.settingsAbout,
            component: () => import('../views/settings/AboutSettingsPage.vue'),
            meta: { title: '关于工作台' },
          },
        ],
      },
      {
        path: 'account',
        component: () => import('../layouts/AccountLayout.vue'),
        redirect: { name: RouteName.accountLicense },
        meta: { section: 'account' },
        children: [
          {
            path: 'license',
            name: RouteName.accountLicense,
            component: () => import('../views/account/license/LicensePage.vue'),
            meta: { title: '授权与设备' },
          },
          {
            path: 'wallet',
            name: RouteName.accountWallet,
            component: () => import('../views/account/wallet/WalletPage.vue'),
            meta: { title: '额度与账单' },
          },
        ],
      },
      {
        path: 'feedback',
        meta: { section: 'feedback' },
        children: [
          {
            path: '',
            name: RouteName.feedbackList,
            component: () => import('../views/feedback/list/FeedbackListPage.vue'),
            meta: { title: '帮助与反馈' },
          },
          {
            path: 'new',
            name: RouteName.feedbackCreate,
            component: () => import('../views/feedback/create/FeedbackCreatePage.vue'),
            meta: { title: '提交反馈' },
          },
          {
            path: ':issueId',
            name: RouteName.feedbackDetail,
            component: () => import('../views/feedback/detail/FeedbackDetailPage.vue'),
            meta: { title: '工单详情' },
          },
        ],
      },
      {
        path: 'example',
        name: RouteName.example,
        component: () => import('../views/example/hello/Index.vue'),
        meta: { title: 'IPC 示例' },
      },
      {
        path: ':pathMatch(.*)*',
        name: RouteName.notFound,
        component: () => import('../views/not-found/NotFoundPage.vue'),
        meta: { title: '页面不存在' },
      },
    ],
  },
]

export default routerMap
