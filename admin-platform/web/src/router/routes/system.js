import { SettingOutlined } from '@ant-design/icons-vue'
import { operationsPage } from './operations'

export default [
    {
        path: 'system',
        name: 'system',
        component: 'RouteViewLayout',
        meta: {
            icon: SettingOutlined,
            title: '系统管理',
            isMenu: true,
            keepAlive: true,
            permission: '*',
        },
        children: [
            operationsPage('system-notices', '/system/notices', '公告'),
            operationsPage('system-releases', '/system/releases', '客户端版本'),
            operationsPage('system-health', '/system/health', '服务健康', 'operations/Health.vue'),
            {
                path: '/system/file-management',
                name: 'system-file-management',
                component: 'RouteViewLayout',
                meta: { title: '文件管理', isMenu: true },
                children: [
                    operationsPage('system-files', '/system/files', '文件列表'),
                    operationsPage('system-storage', '/system/file-storage', '存储配置'),
                ],
            },
            operationsPage('system-audit', '/system/audit', '操作审计'),
            {
                path: 'user',
                name: 'user',
                component: 'system/user/index.vue',
                meta: {
                    title: '成员与部门',
                    isMenu: true,
                    keepAlive: true,
                    permission: '*',
                },
            },
            {
                path: 'role',
                name: 'role',
                component: 'system/role/index.vue',
                meta: {
                    title: '角色管理',
                    isMenu: true,
                    keepAlive: true,
                    permission: '*',
                },
            },
            {
                path: 'menu',
                name: 'menu',
                component: 'system/menu/index.vue',
                meta: {
                    title: '菜单管理',
                    isMenu: true,
                    keepAlive: true,
                    permission: '*',
                },
            },
            {
                path: 'logger',
                name: 'logger',
                component: 'system/logger/index.vue',
                meta: {
                    title: '日志管理',
                    isMenu: true,
                    keepAlive: true,
                    permission: '*',
                },
            },
        ],
    },
]
