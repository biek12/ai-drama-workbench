import { DashboardOutlined } from '@ant-design/icons-vue'

export default [{
    path: '/overview',
    name: 'home',
    component: 'home/index.vue',
    meta: { icon: DashboardOutlined, title: '经营总览', isMenu: true, keepAlive: false, permission: '*' },
}]
