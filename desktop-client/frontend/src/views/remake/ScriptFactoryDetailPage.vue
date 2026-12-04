<script setup lang="ts">
import { ArrowLeftOutlined, ArrowRightOutlined, DownloadOutlined, FileTextOutlined, MinusOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons-vue'
import { Drawer as ADrawer, Image as AImage } from 'ant-design-vue'
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { workflowLabels, type PipelineAsset, type PipelineProject, type WorkflowShot, type WorkflowSummary } from '../../../../shared/storyboard-workflow'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import { formatMediaSize } from '../../stores/production'
import ProjectAssetPanel from './ProjectAssetPanel.vue'
import ProjectSourceAssets from './ProjectSourceAssets.vue'
import EpisodeStoryboardReview from './EpisodeStoryboardReview.vue'
import EpisodeReverseDrawer from './EpisodeReverseDrawer.vue'
import { useScriptFactoryDetailPage } from './useScriptFactoryDetailPage'

const {
  adaptationSuggestions,
  adding,
  addEpisodes,
  appendAdaptation,
  assetPanel,
  budget,
  canExport,
  chooseRoleAsset,
  closeScript,
  closesTarget,
  compactHeader,
  control,
  currentGenre,
  demo,
  download,
  draft,
  draftStyleKey,
  drama,
  dramaId,
  eligible,
  episodeLabel,
  episodeRuns,
  episodes,
  error,
  exportEpisode,
  exportFinal,
  exportOpen,
  exportOptions,
  exportOriginal,
  formatsByEpisode,
  formatsLoading,
  fullAdaptation,
  fullOriginal,
  genreOrigin,
  header,
  image,
  imported,
  infoOpen,
  labels,
  logOpen,
  minBudget,
  openExport,
  openInfo,
  openReverse,
  openStage,
  outputPanel,
  positionVideo,
  previewScriptShot,
  previewSource,
  product,
  productOpen,
  productPending,
  productTab,
  production,
  project,
  projectStyle,
  ratioOptions,
  readError,
  readerCanSave,
  reading,
  readProduct,
  readScript,
  refresh,
  refreshing,
  repeat,
  reverseEpisode,
  reverseOpen,
  reverseView,
  runs,
  running,
  runReverse,
  runStage,
  saveInfo,
  saveScript,
  saving,
  scriptChanges,
  scriptEpisode,
  scriptOpen,
  scriptShot,
  scriptShotOptions,
  scriptRevision,
  scriptText,
  scriptTitle,
  selectedEpisodes,
  shareOpen,
  shareProject,
  showProjectAssets,
  sourceFormatLabel,
  sourceLook,
  sourceOpen,
  stageStatus,
  stageStyles,
  statusText,
  styleOptions,
  stylesError,
  stylesLoading,
  suggestedGenre,
  tab,
  target,
  targetOptions,
  title,
  totals,
  updateProduct,
  updateVideo,
  video,
  videoPresets,
  working,
} = useScriptFactoryDetailPage()

const outputAssetId = ref<string>()
const outputAsset = computed<PipelineAsset | undefined>(() => product.value?.pipeline?.assets.find(({ id }) => id === outputAssetId.value))
const route = useRoute()
const generateOpen = ref(route.query.tab === 'source-assets')
const requestedJob = computed(() => typeof route.query.job === 'string' ? route.query.job : undefined)
const sourceGeneration = ref<InstanceType<typeof ProjectSourceAssets>>()
const automaticAssetsRunning = computed(() => runs.value.some((run) => run.through === 'script' && run.autoSourceAssets && working(run)))

const cloudStatusText: Record<NonNullable<WorkflowSummary['cloudState']>, string> = {
  verifying_source: '校验原片', matching: '查找已有解析', uploading: '上传原片',
  queued: '云端排队', running: '等待云端反馈', cached: '正在读取历史解析结果', volc_queued: '火山排队中',
  volc_running: '火山解析中', volc_archiving: '火山解析完成，正在保存结果', downloading: '正在下载解析结果',
}

const queueRuns = computed(() => runs.value.filter(({ through }) => through !== 'whiteModel' && through !== 'cuts').sort((a, b) => {
  const rank = (run: typeof a) => run.queuePosition ?? (working(run) ? 0 : Number.MAX_SAFE_INTEGER)
  return rank(a) - rank(b)
}))

function playSourceShot(shot: WorkflowShot) {
  if (!product.value) return
  if (shot.sourceClip) {
    const index = product.value.shots.findIndex(({ id }) => id === shot.id)
    video.value = { title: episodeLabel(product.value.episode) + ' · 原片第 ' + (index + 1) + ' 镜', url: shot.sourceClip }
  } else void previewSource(product.value.episode, shot.beginSeconds)
}
</script>

<template>
  <div class="pipeline-page">
    <a-alert v-if="error || readError || production.error" type="warning" show-icon closable :message="error || readError || production.error" @close="error = ''" />
    <a-spin v-if="reading && !drama" class="pipeline-loading" />
    <a-empty v-else-if="!drama?.available" class="workbench-panel" description="找不到这个剧目，请回到剧目列表重新扫描">
      <RouteButton :to="{ name: RouteName.scriptFactory }">返回剧目列表</RouteButton>
    </a-empty>
    <template v-else>
      <header ref="header" class="pipeline-header" :class="{ 'pipeline-header--compact': compactHeader }">
        <RouteButton class="pipeline-back" aria-label="返回剧目列表" :to="{ name: RouteName.scriptFactory }"><ArrowLeftOutlined /></RouteButton>
        <div class="pipeline-heading">
          <div v-if="!compactHeader" class="pipeline-kicker"><span>STUDIO PIPELINE</span>
            <button class="pipeline-genre" type="button" title="查看和修改题材" @click="openInfo">题材 · {{ currentGenre || '待识别' }}</button>
            <button class="pipeline-genre" type="button" title="查看原片规格" @click="sourceOpen = true">{{ sourceFormatLabel }}</button>
            <a-tag v-if="demo" color="warning">演示模式</a-tag>
          </div>
          <h1>{{ project.title || title }}</h1>
        </div>
        <a-space class="pipeline-actions" wrap>
          <a-button type="text" @click="openInfo">项目信息</a-button>
          <a-button type="text" @click="showProjectAssets">项目资产</a-button>
          <a-button type="text" @click="logOpen = true"><FileTextOutlined /> 任务队列</a-button>
          <a-button type="text" @click="shareOpen = true">分享</a-button>
          <a-button :loading="refreshing || reading" @click="refresh(true)"><ReloadOutlined /> 刷新</a-button>
          <a-button type="primary" :disabled="!canExport" @click="openExport">导出成片</a-button>
        </a-space>
      </header>

      <div class="pipeline-grid" aria-label="生产流水线">
        <article class="pipeline-card">
          <div class="pipeline-card-meta"><span>01</span><b :data-status="episodes.length ? 'done' : 'pending'">{{ episodes.length ? '完成' : '待操作' }}</b></div>
          <h2>剧集上传</h2>
          <p>{{ episodes.length ? episodes.length + ' 集已就绪' : '请添加原片分集' }}</p>
          <div class="pipeline-card-actions"><a-button size="small" @click="sourceOpen = true">上传剧集</a-button></div>
        </article>
        <article class="pipeline-card">
          <div class="pipeline-card-meta"><span>02</span><b :data-status="stageStatus('script')">{{ statusText[stageStatus('script')] }}</b></div>
          <h2>剧本反推与角色提取</h2>
          <p>剧本 {{ totals.original }}/{{ episodes.length }} 集 · 首版素材 {{ runs.filter((run) => run.stageStates?.sourceAssets === 'done').length }}/{{ episodes.length }} 集</p>
          <div class="pipeline-card-actions"><a-button type="primary" size="small" @click="openReverse()">反推剧本</a-button></div>
        </article>
        <article class="pipeline-card">
          <div class="pipeline-card-meta"><span>03</span><b :data-status="automaticAssetsRunning ? 'running' : 'pending'">{{ automaticAssetsRunning ? '生成中' : totals.original ? '查验结果' : '待反推' }}</b></div>
          <h2>人物 / 道具 / 场景</h2>
          <div class="pipeline-card-actions"><a-button size="small" type="primary" @click="generateOpen = true">查看与验收素材</a-button></div>
        </article>
        <article class="pipeline-card">
          <div class="pipeline-card-meta"><span>04</span><b :data-status="stageStatus('adaptation')">{{ statusText[stageStatus('adaptation')] }}</b></div>
          <h2>改编剧本与分镜</h2>
          <div class="pipeline-card-actions">
            <a-button size="small" @click="openInfo">改编要求</a-button>
            <a-button type="primary" size="small" :disabled="!runs.some((run) => eligible('adaptation', run)) || running"
              @click="openStage('adaptation')">生成改编分镜</a-button>
          </div>
        </article>
        <article class="pipeline-card pipeline-render">
          <div class="pipeline-card-meta"><span>05</span><b :data-status="stageStatus('stills', 'pipelineVideo')">{{ statusText[stageStatus('stills', 'pipelineVideo')] }}</b></div>
          <h2>分镜画面 + 视频</h2>
          <p>{{ totals.images }}/{{ totals.boards }} 画面 · {{ totals.videos }}/{{ totals.boards }} 视频</p>
          <p class="pipeline-source-look" :title="sourceLook">原片风格 · {{ sourceLook || '待识别' }}</p>
          <a-button class="pipeline-style-button" type="link" size="small" @click="openInfo">重制风格 · {{ projectStyle.name }} · v{{ projectStyle.version }}</a-button>
          <div class="pipeline-render-options">
            <a-select :value="project.video.preset" size="small" :options="videoPresets" aria-label="分镜生成方案"
              @change="(value) => updateVideo({ preset: value as PipelineProject['video']['preset'] })" />
            <div class="pipeline-inline">
              <a-space-compact class="pipeline-duration">
                <a-button aria-label="减少视频时长" size="small" :disabled="project.video.duration <= 2" @click="updateVideo({ duration: project.video.duration - 1 })"><MinusOutlined /></a-button>
                <a-input-number :value="project.video.duration" :min="2" :max="12" :precision="0" :controls="false" size="small" aria-label="每镜视频时长（秒）"
                  @change="(value) => { if (typeof value === 'number' && value >= 2 && value <= 12) updateVideo({ duration: value }) }" />
                <a-button aria-label="增加视频时长" size="small" :disabled="project.video.duration >= 12" @click="updateVideo({ duration: project.video.duration + 1 })"><PlusOutlined /></a-button>
              </a-space-compact>
              <a-checkbox :checked="project.video.dialogue" @change="updateVideo({ dialogue: $event.target.checked })">台词</a-checkbox>
              <a-checkbox :checked="project.video.continuity" @change="updateVideo({ continuity: $event.target.checked })">连贯</a-checkbox>
            </div>
          </div>
          <div class="pipeline-card-actions">
            <a-button size="small" :disabled="!runs.some((run) => eligible('stills', run)) || running" @click="openStage('stills')">画面 {{ totals.images }}/{{ totals.boards }}</a-button>
            <a-button size="small" type="primary" :disabled="!runs.some((run) => eligible('pipelineVideo', run)) || running" @click="openStage('pipelineVideo')">视频 {{ totals.videos }}/{{ totals.boards }}</a-button>
          </div>
        </article>
        <article class="pipeline-card">
          <div class="pipeline-card-meta"><span>06</span><b :data-status="stageStatus('pipelineExport')">{{ statusText[stageStatus('pipelineExport')] }}</b></div>
          <h2>成片导出</h2>
          <div class="pipeline-card-actions"><a-button size="small" :disabled="!canExport" @click="openExport">导出成片</a-button></div>
        </article>
      </div>

      <section ref="outputPanel" class="pipeline-output workbench-panel" aria-labelledby="pipeline-output-title">
        <header>
          <div><div class="pipeline-kicker">OUTPUT</div><h2 id="pipeline-output-title">生产产物</h2></div>
          <div class="pipeline-totals"><a-tag>{{ totals.original + totals.adapted + Number(fullOriginal) + Number(fullAdaptation) }} 份剧本</a-tag><a-tag>{{ totals.boards }} 镜</a-tag><a-tag>{{ totals.videos }} 条视频</a-tag><a-tag>{{ totals.exports }} 次导出</a-tag></div>
        </header>
        <a-tabs v-model:active-key="tab" size="small">
          <a-tab-pane key="script" tab="剧本">
            <a-empty v-if="!totals.original && !totals.adapted" description="剧本反推完成后可在这里阅读" />
            <div v-if="fullAdaptation" class="pipeline-row">
              <a-tag color="warning">改编剧本</a-tag><div><strong>{{ project.title || title }} · 改编剧本</strong><small>{{ totals.adapted }} 集</small></div>
              <a-button type="link" size="small" @click="readScript('adapted')">阅读 <ArrowRightOutlined /></a-button>
            </div>
            <div v-if="fullOriginal" class="pipeline-row">
              <a-tag>原版反推</a-tag><div><strong>全剧剧本反推</strong><small>{{ totals.original }} 集</small></div>
              <a-button type="link" size="small" @click="openReverse()">查看分镜 <ArrowRightOutlined /></a-button>
            </div>
            <template v-for="run in runs" :key="run.episode">
              <div v-if="run.pipeline?.adapted" class="pipeline-row">
                <a-tag color="warning">改编剧本</a-tag><div><strong>{{ episodeLabel(run.episode) }} · 改编剧本</strong><small>{{ run.pipeline.scriptLength ?? 0 }} 字 · {{ new Date(run.updatedAt).toLocaleString('zh-CN') }}</small></div>
                <a-button type="link" size="small" @click="readScript('adapted', run)">阅读 <ArrowRightOutlined /></a-button>
              </div>
              <div v-if="run.scriptReady" class="pipeline-row">
                <a-tag>原版反推</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.reverseShotCount ?? run.shotCount }} 个原片镜头</small></div>
                <a-button type="link" size="small" @click="openReverse('script', run.episode)">查看分镜 <ArrowRightOutlined /></a-button>
              </div>
            </template>
          </a-tab-pane>
          <a-tab-pane key="shots" tab="分镜">
            <a-empty v-if="!totals.boards && !totals.original" description="暂无分镜" />
            <div v-for="run in runs.filter((item) => item.scriptReady)" :key="'source-' + run.episode" class="pipeline-row">
              <a-tag>原片分镜</a-tag>
              <div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.shotCount }} 镜</small></div>
              <RouteButton v-if="run.analysisImport?.sourceCatalog" type="link" size="small" :to="{ name: RouteName.storyboardCanvas, params: { canvasId: run.analysisImport.canvasId } }">打开分镜画布</RouteButton>
              <a-button v-else type="link" size="small" @click="openReverse('script', run.episode)">查看本集</a-button>
            </div>
            <div v-for="run in runs.filter((item) => item.pipeline?.boards)" :key="run.episode" class="pipeline-row">
              <a-tag>改编分镜</a-tag>
              <div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.pipeline?.boards }} 镜<template v-if="run.pipeline?.adaptationReview"> · {{ run.pipeline.adaptationReview.confirmed ? '已确认' : '待审核' }}</template><template v-if="run.pipeline?.videos"> · {{ run.pipeline.videos }} 条视频</template></small></div>
              <a-button type="link" size="small" @click="readProduct('shots', run.episode)">{{ run.pipeline?.adaptationReview ? '查看分镜表' : '查看' }} <ArrowRightOutlined /></a-button>
            </div>
          </a-tab-pane>
          <a-tab-pane key="assets" tab="素材">
            <ProjectAssetPanel v-if="tab === 'assets'" ref="assetPanel" :drama-id="dramaId" />
            <a-button v-if="runs.some((run) => eligible('artwork', run))" size="small" @click="openStage('artwork')">生成改编素材</a-button>
            <div v-for="run in runs.filter((item) => item.pipeline?.assets)" :key="run.episode" class="pipeline-row">
              <a-tag>剧内素材</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.pipeline?.artwork }}/{{ run.pipeline?.assets }} 已出图</small></div>
              <a-button type="link" size="small" @click="outputAssetId = undefined; readProduct('assets', run.episode)">查看本集素材 <ArrowRightOutlined /></a-button>
            </div>
          </a-tab-pane>
          <a-tab-pane key="final" tab="成片">
            <a-empty v-if="!totals.previews" description="合成完成后可预览和保存 MP4" />
            <div v-for="run in runs.filter((item) => item.pipeline?.preview)" :key="run.episode" class="pipeline-row">
              <a-tag>成片</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>已导出 {{ run.pipeline?.exports }} 次</small></div>
              <a-space wrap><a-button type="link" size="small" @click="readProduct('final', run.episode)">预览</a-button>
                <a-button type="link" size="small" :loading="saving" :disabled="demo" @click="exportFinal(run.episode)">保存 MP4</a-button></a-space>
            </div>
          </a-tab-pane>
        </a-tabs>
      </section>
    </template>
  </div>

  <a-modal v-model:open="sourceOpen" title="上传剧集" width="720px" :footer="null">
    <div class="dialog-toolbar">
      <span class="pipeline-muted">{{ imported ? '添加到本机导入项目' : '添加到工作目录的原剧文件夹' }}</span>
      <a-space wrap>
        <a-button :loading="reading" @click="refresh(true)">重新扫描</a-button>
        <a-button type="primary" :loading="adding" :disabled="demo" @click="addEpisodes">添加剧集</a-button>
      </a-space>
    </div>
    <a-list size="small" :data-source="episodes" :loading="formatsLoading">
      <template #renderItem="{ item }">
        <a-list-item>
          <a-list-item-meta :title="episodeLabel(item.name)">
            <template #description>
              <template v-if="formatsByEpisode.has(item.name)">
                {{ formatsByEpisode.get(item.name)?.ratio }} · 实际像素 {{ formatsByEpisode.get(item.name)?.width }} × {{ formatsByEpisode.get(item.name)?.height }}
                <template v-if="formatsByEpisode.get(item.name)?.fps"> · {{ Number(formatsByEpisode.get(item.name)?.fps?.toFixed(2)) }} fps</template>
                · {{ formatsByEpisode.get(item.name)?.seconds.toFixed(1) }} 秒
                <template v-if="formatsByEpisode.get(item.name)?.codec"> · {{ formatsByEpisode.get(item.name)?.codec }}</template>
              </template>
              <template v-else>{{ formatsLoading ? '正在读取规格' : '未读取到规格' }}</template>
              · {{ formatMediaSize(item.bytes || 0) }}
            </template>
          </a-list-item-meta>
          <template #actions>
            <a-button type="link" size="small" :disabled="demo" @click="previewSource(item.name)">预览原片</a-button>
          </template>
        </a-list-item>
      </template>
    </a-list>
  </a-modal>

  <a-modal v-model:open="infoOpen" title="项目信息" ok-text="保存" cancel-text="取消" :confirm-loading="saving"
    :ok-button-props="{ disabled: !draft?.title.trim() }" @ok="saveInfo">
    <a-form v-if="draft" layout="vertical">
      <a-form-item label="项目名称" required><a-input v-model:value="draft.title" aria-label="项目名称" :maxlength="120" /></a-form-item>
      <a-form-item label="题材" :extra="genreOrigin ? '当前依据 · ' + genreOrigin : '原片反推完成后查看识别结果'">
        <a-input v-model:value="draft.genre" aria-label="题材" :maxlength="30" :placeholder="suggestedGenre || '等待自动识别'" allow-clear />
      </a-form-item>
      <a-form-item label="成片画幅" :extra="sourceFormatLabel"><a-select v-model:value="draft.ratio" :options="ratioOptions" aria-label="成片画幅" /></a-form-item>
      <a-form-item label="重制风格" html-for="pipeline-style" :extra="'原片风格 · ' + (sourceLook || '待识别')">
        <a-select id="pipeline-style" v-model:value="draftStyleKey" :options="styleOptions" :loading="stylesLoading" />
        <a-alert v-if="stylesError" type="warning" show-icon :message="stylesError" />
        <RouteButton type="link" class="pipeline-style-button" :to="{ name: RouteName.stylePresets }">管理风格预设</RouteButton>
      </a-form-item>
      <a-form-item label="改编要求">
        <a-space class="pipeline-suggestions" wrap>
          <a-popover v-for="{ title, notes } in adaptationSuggestions" :key="title" :content="notes">
            <a-button size="small" :disabled="draft.adaptationNotes.includes(notes) || draft.adaptationNotes.trim().length + notes.length + Number(!!draft.adaptationNotes.trim()) > 2500"
              @click="appendAdaptation(notes)">采用 · {{ title }}</a-button>
          </a-popover>
        </a-space>
        <a-textarea v-model:value="draft.adaptationNotes" :rows="4" aria-label="改编要求" :maxlength="2500" />
      </a-form-item>
    </a-form>
  </a-modal>

  <a-modal v-model:open="shareOpen" title="分享项目" ok-text="下载项目资料" cancel-text="取消" :confirm-loading="saving" @ok="shareProject">
    <p>下载项目资料 JSON，包含剧本、分镜、资产描述和项目信息。视频可在「成片」中另存。</p>
  </a-modal>

  <EpisodeReverseDrawer v-model:open="reverseOpen" :view="reverseView" :rows="episodeRuns" :initial-episode="reverseEpisode" :busy="running" :demo="demo" :script-revision="scriptRevision"
    @run="runReverse" @control="control" @edit="(run) => readScript('original', run)" @export="exportOriginal" />

  <a-drawer v-model:open="generateOpen" title="人物、道具与场景验收" width="min(760px, 100%)"
    :body-style="{ overflow: 'hidden' }" :closable="!sourceGeneration?.busy" :mask-closable="!sourceGeneration?.busy"
    :keyboard="!sourceGeneration?.busy" destroy-on-close>
    <ProjectSourceAssets ref="sourceGeneration" :drama-id="dramaId" :initial-job-id="requestedJob"
      :automatic-running="automaticAssetsRunning" @accepted="assetPanel?.load()" />
  </a-drawer>

  <a-modal :open="!!target" :title="target ? labels[target] : ''" ok-text="开始处理" cancel-text="取消"
    :confirm-loading="running" :closable="!running" :mask-closable="!running" :keyboard="!running"
    :cancel-button-props="{ disabled: running }"
    :ok-button-props="{ disabled: !selectedEpisodes.length || !budget || budget < minBudget || budget > 10000 }"
    @update:open="closesTarget" @ok="runStage">
    <a-form layout="vertical">
      <a-form-item label="处理分集"><a-select v-model:value="selectedEpisodes" aria-label="处理分集" mode="multiple" :max-tag-count="4" :options="targetOptions" /></a-form-item>
      <a-form-item label="每集累计报价预算（元）">
        <a-input-number v-model:value="budget" aria-label="每集累计报价预算（元）" :min="minBudget" :max="10000" :precision="2" />
      </a-form-item>
      <a-checkbox v-if="target && !['adaptation', 'pipelineExport'].includes(target)" v-model:checked="repeat">重新处理已完成分集</a-checkbox>
    </a-form>
    <p v-if="stageStyles.length" class="pipeline-muted">{{ stageStyles.join('、') }}</p>
  </a-modal>

  <a-modal v-model:open="exportOpen" title="导出成片" :ok-text="runs.find(({ episode }) => episode === exportEpisode)?.pipeline?.preview ? '保存 MP4' : '合成成片'"
    cancel-text="取消" :confirm-loading="saving" :ok-button-props="{ disabled: !exportEpisode || demo && !!runs.find(({ episode }) => episode === exportEpisode)?.pipeline?.preview }"
    @ok="exportEpisode && exportFinal(exportEpisode)">
    <a-select v-model:value="exportEpisode" class="dialog-select" :options="exportOptions" aria-label="导出分集" placeholder="选择分集" />
  </a-modal>

  <a-modal :open="scriptOpen" :title="scriptTitle" width="820px" :mask-closable="false" @cancel="closeScript">
    <a-space v-if="scriptShotOptions.length && !demo" wrap>
      <a-select v-model:value="scriptShot" placeholder="选择原片镜头" aria-label="选择原片镜头"
        :options="scriptShotOptions" :dropdown-match-select-width="false" />
      <a-button :disabled="!scriptShot" @click="previewScriptShot">定位原片</a-button>
    </a-space>
    <a-textarea v-if="scriptEpisode" v-model:value="scriptText" :auto-size="{ minRows: 12, maxRows: 22 }" aria-label="分集剧本" />
    <pre v-else class="pipeline-script">{{ scriptText }}</pre>
    <details v-if="scriptChanges?.changes.length">
      <summary>逐场改动 · {{ scriptChanges.edited ? '源自已编辑剧本' : '源自原版反推' }}</summary>
      <ul><li v-for="(change, index) in scriptChanges.changes" :key="index">{{ change }}</li></ul>
    </details>
    <p v-if="scriptEpisode && scriptText.length > 50000" class="pipeline-muted">编辑后的剧本须控制在 50,000 字以内才能保存。</p>
    <template #footer>
      <a-button @click="download(title + '-' + scriptTitle + '.txt', scriptText)"><DownloadOutlined /> 导出 TXT</a-button>
      <a-button v-if="scriptEpisode" type="primary" :disabled="!readerCanSave" :loading="saving" @click="saveScript">保存剧本</a-button>
      <a-button @click="closeScript">关闭</a-button>
    </template>
  </a-modal>

  <a-modal :open="productOpen && productTab !== 'assets'" :title="(product ? episodeLabel(product.episode) + ' · ' : '') + (productTab === 'shots' ? '改编分镜' : '成片')"
    :width="productTab === 'shots' ? 'min(1120px, 94vw)' : '880px'" :footer="null" @cancel="productOpen = false">
    <a-spin :spinning="productPending">
      <p v-if="product?.pipeline?.stylePreset && productTab !== 'final'" class="pipeline-muted">
        分集风格 · {{ product.pipeline.stylePreset.name }} · v{{ product.pipeline.stylePreset.version }}
      </p>
      <EpisodeStoryboardReview v-if="product && productTab === 'shots' && product.pipeline?.adaptationReview"
        :key="product.id + ':' + product.revision + ':' + productTab" :workflow="product" mode="adaptation"
        @updated="updateProduct" @play="playSourceShot" @image="(url, title) => image = { url, title }" />
      <div v-if="productTab === 'shots' && (!product?.pipeline?.adaptationReview || product.pipeline.boards.some(({ image, video }) => image || video))" class="pipeline-gallery">
        <article v-for="(board, index) in product?.pipeline?.boards" v-show="!product?.pipeline?.adaptationReview || board.image || board.video" :key="board.id">
          <button v-if="board.image" class="pipeline-thumb" type="button" @click="image = { title: '分镜 ' + (index + 1), url: board.image }">
            <img :src="board.image" :alt="'分镜 ' + (index + 1)" />
          </button>
          <strong>镜头 {{ index + 1 }}</strong><p>{{ board.description }}</p>
          <small v-if="board.dialogue">对白 · {{ board.dialogue }}</small>
          <details v-if="board.videoPrompt" class="pipeline-prompt">
            <summary>视频生成提示词</summary>
            <pre>{{ board.videoPrompt }}</pre>
          </details>
          <a-button v-if="board.video" size="small" @click="video = { title: '分镜 ' + (index + 1), url: board.video }">播放视频</a-button>
        </article>
      </div>
      <video v-else-if="product?.pipeline?.preview" controls playsinline :src="product.pipeline.preview" class="pipeline-player" />
      <a-empty v-else-if="!productPending && !product" description="暂无产物" />
    </a-spin>
  </a-modal>

  <a-drawer :open="productOpen && productTab === 'assets'"
    :title="outputAsset?.name || (product ? episodeLabel(product.episode) + ' · 剧内素材' : '剧内素材')"
    width="min(620px, 100%)" @close="productOpen = false; outputAssetId = undefined">
    <template #extra>
      <a-space v-if="outputAsset" wrap>
        <a-button size="small" @click="outputAssetId = undefined">返回列表</a-button>
        <a-button v-if="outputAsset.kind === '人物'" size="small" @click="chooseRoleAsset(outputAsset.name); outputAssetId = undefined">为此角色选用资产</a-button>
      </a-space>
    </template>
    <a-spin :spinning="productPending">
      <template v-if="outputAsset">
        <a-descriptions :column="1" size="small">
          <a-descriptions-item label="类型">{{ outputAsset.kind }}</a-descriptions-item>
          <a-descriptions-item v-if="product" label="分集">{{ episodeLabel(product.episode) }}</a-descriptions-item>
          <a-descriptions-item v-if="outputAsset.originName" label="原片名称">{{ outputAsset.originName }}</a-descriptions-item>
          <a-descriptions-item label="设定"><span class="pipeline-asset-description">{{ outputAsset.description || '暂无设定' }}</span></a-descriptions-item>
        </a-descriptions>
        <div v-if="outputAsset.image || outputAsset.sourceImage" class="pipeline-gallery">
          <article v-if="outputAsset.image"><strong>生成图</strong><AImage :src="outputAsset.image" alt="生成图" /></article>
          <article v-if="outputAsset.sourceImage"><strong>原片参考</strong><AImage :src="outputAsset.sourceImage" alt="原片参考" /></article>
        </div>
      </template>
      <template v-else>
        <a-empty v-if="!productPending && !product?.pipeline?.assets.length" description="暂无素材" />
        <div class="pipeline-gallery">
          <article v-for="asset in product?.pipeline?.assets" :key="asset.id">
            <button v-if="asset.image || asset.sourceImage" class="pipeline-thumb" type="button" @click="outputAssetId = asset.id">
              <img :src="asset.image || asset.sourceImage" :alt="asset.name" />
            </button>
            <strong>{{ asset.kind }} · {{ asset.name }}</strong>
            <a-button size="small" @click="outputAssetId = asset.id">查看详情</a-button>
          </article>
        </div>
      </template>
    </a-spin>
  </a-drawer>

  <a-modal :open="!!video" :title="video?.title" width="780px" :footer="null" @cancel="video = undefined">
    <video v-if="video" :key="video.url + String(video.at)" controls playsinline :src="video.url" class="pipeline-player" @loadedmetadata="positionVideo" />
  </a-modal>
  <a-modal :open="!!image" :title="image?.title" width="780px" :footer="null" @cancel="image = undefined">
    <img v-if="image" :src="image.url" :alt="image.title" class="pipeline-player" />
  </a-modal>

  <a-drawer v-model:open="logOpen" title="任务队列" width="min(540px, 100%)">
    <a-empty v-if="!queueRuns.length" description="还没有处理任务" />
    <div v-for="run in queueRuns" :key="run.episode" class="pipeline-log-row">
      <strong>{{ episodeLabel(run.episode) }}</strong>
      <p>{{ run.stage || (run.through && labels[run.through]) || '逆向流水线' }} · {{ run.state === 'paused' && run.scriptReady && run.through === 'script' && !run.autoSourceAssets ? '已完成' : workflowLabels[run.state] }}
        <template v-if="run.queuePosition"> · 总队列第 {{ run.queuePosition }} 位</template>
        <template v-if="run.state === 'running' && run.cloudState"> · {{ cloudStatusText[run.cloudState] }}</template>
      </p>
      <small>{{ new Date(run.updatedAt).toLocaleString('zh-CN') }}</small>
      <a-alert v-if="run.error" type="error" show-icon :message="run.error" />
      <a-space v-if="run.through" wrap>
        <a-button v-if="working(run)" size="small" :disabled="run.state === 'pausing' || running" @click="control(run, 'pause')">{{ run.state === 'queued' ? '暂停本机排队' : run.cloudState ? '暂停本机等待' : '暂停' }}</a-button>
        <a-button v-if="run.state === 'paused' && !(run.scriptReady && run.through === 'script' && !run.autoSourceAssets)" size="small" :disabled="running" @click="control(run, 'resume')">继续</a-button>
        <a-button v-if="run.state === 'failed'" size="small" :disabled="running" @click="control(run, 'retry')">重试当前步骤</a-button>
      </a-space>
    </div>
  </a-drawer>
</template>

<style scoped lang="scss" src="./ScriptFactoryDetailPage.scss"></style>
