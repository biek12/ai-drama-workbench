import { SafetyCertificateOutlined, WalletOutlined } from '@ant-design/icons-vue'
import { operationsPage } from './operations'

const page = (name, path, title) => ({
    name,
    path: path + '/:recordId?',
    component: 'licensing/index.vue',
    meta: { title, isMenu: true, keepAlive: false },
})

export default [
    {
        path: '/licenses',
        name: 'licensing',
        component: 'RouteViewLayout',
        meta: { icon: SafetyCertificateOutlined, isMenu: true },
        children: [
            page('license-batches', '/licenses/batches', '卡密批次'),
            page('license-cards', '/licenses/cards', '卡密列表'),
            page('license-devices', '/devices', '设备绑定'),
            page('license-unbinds', '/devices/unbind-requests', '解绑申请'),
            page('license-events', '/licenses/events', '授权审计'),
        ],
    },
    {
        path: '/billing',
        name: 'license-billing',
        component: 'RouteViewLayout',
        meta: { icon: WalletOutlined, isMenu: true },
        children: [
            page('license-ledger', '/billing/ledger', '额度账本'),
            operationsPage('billing-redemptions', '/billing/redemption-batches', '充值码批次'),
            operationsPage('billing-reconciliation', '/billing/reconciliation', '对账与补偿'),
            page('license-plans', '/billing/plans', '授权套餐'),
            operationsPage('billing-prices', '/billing/prices', 'AI 标准能力与价格'),
        ],
    },
]

