import { ApartmentOutlined, PlayCircleOutlined } from '@ant-design/icons-vue'

export const operationsPage = (name, path, title, component = 'operations/index.vue') => ({
    name, path: component === 'operations/index.vue' ? path + '/:recordId?' : path, component,
    meta: { title, isMenu: true, keepAlive: false },
})

export default [
    {
        path: '/production', name: 'production', component: 'RouteViewLayout',
        meta: { title: '任务与 AI', icon: PlayCircleOutlined, isMenu: true },
        children: [
            operationsPage('production-tasks', '/tasks', '制作任务'),
            operationsPage('ai-jobs', '/ai/jobs', 'AI 作业'),
            operationsPage('ai-capabilities', '/ai/capabilities', '能力中心', 'operations/CapabilityCenter.vue'),
            operationsPage('ai-providers', '/ai/providers', '供应商与模型'),
        ],
    },
    {
        path: '/support', name: 'support', component: 'RouteViewLayout',
        meta: { title: '客服工单', icon: ApartmentOutlined, isMenu: true },
        children: [operationsPage('support-issues', '/support/issues', '工单列表')],
    },
]
