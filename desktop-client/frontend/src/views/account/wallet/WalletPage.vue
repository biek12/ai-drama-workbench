<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { App } from 'ant-design-vue'
import type { LedgerEntry, Wallet } from '../../../../../shared/licensing'
import { displayDate, formatAIBalance, licenseRequest } from '../../../api/licensing'
import { errorMessage } from '../../../api/settings'
import { useLicenseStore } from '../../../stores/license'
import { usePreviewStore } from '../../../stores/preview'

const auth = useLicenseStore()
const { message } = App.useApp()
const preview = usePreviewStore()
const wallets = ref<Wallet[]>([])
const entries = ref<LedgerEntry[]>([])
const cursor = ref<string | null>(null)
const selected = ref<LedgerEntry | null>(null)
const loading = ref(false)
const walletError = ref('')
const ledgerError = ref('')
const detailError = ref('')
const redeemOpen = ref(false)
const redeemCode = ref('')
const redeemError = ref('')
const redeeming = ref(false)
const creditLabels: Record<string, string> = {
  activation_grant: '激活赠送', redemption: '充值兑换', reserve: '作业预占', settle: '作业结算',
  batch_gift: '运营赠金', batch_compensation: '异常补偿',
  release: '释放预占', refund: '退回余额', expire: '余额到期',
}
let lastCode = ''
let redeemRequest = ''
let ledgerGeneration = 0
let walletGeneration = 0
let detailGeneration = 0

async function loadWallets(): Promise<void> {
  const current = ++walletGeneration
  walletError.value = ''
  try {
    const result = await licenseRequest('controller/quota/wallets')
    if (current === walletGeneration) wallets.value = result
  } catch (error) {
    if (current === walletGeneration) {
      wallets.value = []
      walletError.value = errorMessage(error)
    }
  }
}

async function loadLedger(append = false): Promise<void> {
  if (append && (!cursor.value || loading.value)) return
  const current = ++ledgerGeneration
  loading.value = true
  ledgerError.value = ''
  if (!append) {
    entries.value = []
    cursor.value = null
  }
  try {
    const page = await licenseRequest('controller/quota/ledger', { cursor: cursor.value ?? undefined })
    if (current !== ledgerGeneration) return
    entries.value = append ? [...entries.value, ...page.list] : page.list
    cursor.value = page.cursor
  } catch (error) {
    if (current === ledgerGeneration) ledgerError.value = errorMessage(error)
  } finally {
    if (current === ledgerGeneration) loading.value = false
  }
}

async function showEntry(entry: LedgerEntry): Promise<void> {
  const current = ++detailGeneration
  selected.value = entry
  detailError.value = ''
  try {
    const result = await licenseRequest('controller/quota/entry', { entry_id: entry.entry_id })
    if (current === detailGeneration) selected.value = result
  } catch (error) {
    if (current === detailGeneration) detailError.value = errorMessage(error)
  }
}

function reload(): void {
  if (preview.active || !auth.authorization) return
  void loadWallets()
  void loadLedger()
}

async function redeem(): Promise<void> {
  if (redeeming.value) return
  const code = redeemCode.value.trim().toUpperCase()
  if (!/^RC-[A-Z2-7]{32}$/.test(code)) {
    redeemError.value = '请输入有效的充值码'
    return
  }
  if (code !== lastCode) {
    lastCode = code
    redeemRequest = crypto.randomUUID()
  }
  redeemError.value = ''
  redeeming.value = true
  const license = auth.authorization?.license.license_id
  try {
    await licenseRequest('controller/quota/redeem', { redemption_code: code, request_id: redeemRequest })
    if (license !== auth.authorization?.license.license_id) return
    redeemOpen.value = false
    redeemCode.value = ''
    lastCode = ''
    message.success('充值余额已到账')
    reload()
  } catch (error) {
    if (license === auth.authorization?.license.license_id) redeemError.value = errorMessage(error)
  } finally {
    redeeming.value = false
  }
}

onMounted(reload)
watch(() => auth.authorization?.license.license_id, () => {
  walletGeneration++
  ledgerGeneration++
  wallets.value = []
  entries.value = []
  cursor.value = null
  redeemOpen.value = false
  redeemCode.value = ''
  lastCode = ''
  reload()
})
</script>

<template>
  <a-card v-if="preview.active" title="AI 余额与账单" class="workbench-panel">
    <a-empty description="请在桌面端激活后查询余额与流水" />
  </a-card>
  <div v-else class="section-space">
    <a-alert v-if="walletError" type="error" show-icon :message="'暂时无法获取余额 · ' + walletError" />
    <div class="workbench-grid">
      <a-card v-for="wallet in wallets" :key="wallet.wallet_id" title="AI 余额" class="workbench-panel">
        <a-statistic :value="formatAIBalance(wallet.available)" title="可用" />
        <a-descriptions size="small" :column="1" class="mt-3">
          <a-descriptions-item label="预占">{{ formatAIBalance(wallet.reserved) }}</a-descriptions-item>
          <a-descriptions-item label="净扣费">{{ formatAIBalance(wallet.consumed_net) }}</a-descriptions-item>
          <a-descriptions-item label="更新时间">{{ displayDate(wallet.updated_at) }}</a-descriptions-item>
        </a-descriptions>
        <a-list v-if="wallet.grants?.length" size="small" :data-source="wallet.grants">
          <template #renderItem="{ item }">
            <a-list-item>
              <a-list-item-meta :title="creditLabels[item.kind] || item.kind" :description="'有效至 ' + displayDate(item.expires_at)" />
              {{ formatAIBalance(item.available) }}
            </a-list-item>
          </template>
        </a-list>
      </a-card>
    </div>
    <a-card title="AI 余额流水" class="workbench-panel">
      <template #extra>
        <a-space>
          <a-button :loading="loading" @click="reload">刷新</a-button>
          <a-button v-if="auth.active" type="primary" @click="redeemError = ''; redeemOpen = true">兑换充值码</a-button>
        </a-space>
      </template>
      <a-alert v-if="ledgerError" class="mb-3" type="error" show-icon :message="ledgerError" />
      <a-list :data-source="entries" :loading="loading && !entries.length"
        :locale="{ emptyText: ledgerError ? '读取失败' : '暂无余额流水' }">
        <template #renderItem="{ item }">
          <a-list-item>
            <a-list-item-meta :title="creditLabels[item.kind] || item.kind" :description="displayDate(item.created_at)" />
            <a-space>{{ formatAIBalance(item.available_delta) }}<a-button type="link" @click="showEntry(item)">详情</a-button></a-space>
          </a-list-item>
        </template>
        <template v-if="cursor" #loadMore><a-button :loading="loading" @click="loadLedger(true)">加载更多</a-button></template>
      </a-list>
    </a-card>
  </div>
  <a-modal :open="redeemOpen" title="兑换充值码" :confirm-loading="redeeming" :closable="!redeeming" :mask-closable="false"
    ok-text="兑换" cancel-text="取消" @ok="redeem" @cancel="!redeeming && (redeemOpen = false)">
    <a-alert v-if="redeemError" class="mb-3" type="error" show-icon :message="redeemError" />
    <a-input-password v-model:value="redeemCode" :maxlength="35" :disabled="redeeming" placeholder="输入 RC- 开头的充值码" autocomplete="off" />
  </a-modal>
  <a-modal :open="!!selected" title="余额流水详情" :footer="null" @cancel="detailGeneration++; selected = null">
    <a-alert v-if="detailError" class="mb-3" type="error" show-icon :message="detailError" />
    <a-descriptions v-if="selected" size="small" :column="1">
      <a-descriptions-item label="流水编号">{{ selected.entry_id }}</a-descriptions-item>
      <a-descriptions-item v-if="selected.plan_version" label="来源">{{ selected.plan_version }}</a-descriptions-item>
      <a-descriptions-item label="可用变动">{{ formatAIBalance(selected.available_delta) }}</a-descriptions-item>
      <a-descriptions-item label="预占变动">{{ formatAIBalance(selected.reserved_delta) }}</a-descriptions-item>
      <a-descriptions-item label="净扣费变动">{{ formatAIBalance(selected.consumed_delta) }}</a-descriptions-item>
      <a-descriptions-item label="时间">{{ displayDate(selected.created_at) }}</a-descriptions-item>
    </a-descriptions>
  </a-modal>
</template>

