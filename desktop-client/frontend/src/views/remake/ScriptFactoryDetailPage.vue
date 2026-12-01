<script setup lang="ts">
import { ArrowLeftOutlined, ArrowRightOutlined, DownloadOutlined, FileTextOutlined, MinusOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons-vue'
import { Drawer as ADrawer } from 'ant-design-vue'
import { computed } from 'vue'
import { workflowLabels, type PipelineProject, type WorkflowShot, type WorkflowSummary } from '../../../../shared/storyboard-workflow'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import { formatMediaSize } from '../../stores/production'
import ProjectAssetPanel from './ProjectAssetPanel.vue'
import EpisodeStoryboardReview from './EpisodeStoryboardReview.vue'
import { useScriptFactoryDetailPage } from './useScriptFactoryDetailPage'

const {
  analysisSettings,
  adding,
  addEpisodes,
  assetPanel,
  budget,
  canExport,
  chooseRoleAsset,
  closeScript,
  closesTarget,
  compactHeader,
  complete,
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
  episodes,
  error,
  exportEpisode,
  exportFinal,
  exportOpen,
  exportOptions,
  fullAdaptation,
  fullOriginal,
  header,
  image,
  imported,
  infoOpen,
  labels,
  loadWhiteModelRuntime,
  logOpen,
  manageWhiteModel,
  minBudget,
  needsStageBudget,
  openExport,
  openInfo,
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
  rerunWhiteModel,
  runs,
  running,
  runStage,
  saveInfo,
  saveScript,
  saving,
  scriptChanges,
  scriptEpisode,
  scriptOpen,
  scriptShot,
  scriptShotOptions,
  scriptText,
  scriptTitle,
  selectedEpisodes,
  shareOpen,
  shareProject,
  showProjectAssets,
  sourceOpen,
  stageNotes,
  stageStatus,
  stageStyles,
  stages,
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
  transcribe,
  updateProduct,
  updateVideo,
  video,
  videoPresets,
  working,
  whiteModelEstimate,
  whiteModelMode,
  whiteModelPriceError,
  whiteModelPricePending,
  whiteModelRuntime,
  whiteModelRuntimeError,
  whiteModelRuntimePending,
  whiteModelShot,
} = useScriptFactoryDetailPage()

const cloudStatusText: Record<NonNullable<WorkflowSummary['cloudState']>, string> = {
  queued: '云端排队', running: '等待云端反馈', cached: '正在读取历史解析结果', volc_queued: '火山排队中',
  volc_running: '火山解析中', volc_archiving: '火山解析完成，正在保存结果', downloading: '正在下载解析结果',
}

const queueRuns = computed(() => [...runs.value].sort((a, b) => {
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
            <button class="pipeline-genre" type="button" title="修改题材" @click="openInfo">题材 · {{ currentGenre || '待识别' }}</button>
            <a-tag>{{ project.ratio }}</a-tag><a-tag v-if="demo" color="gold">演示模式</a-tag>
          </div>
          <h1>{{ project.title || title }}</h1>
        </div>
        <a-space class="pipeline-actions" wrap>
          <a-button type="text" @click="openInfo">项目信息</a-button>
          <a-button type="text" @click="showProjectAssets">剧本素材</a-button>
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
        <article v-for="(stage, index) in stages" :key="stage.key" class="pipeline-card">
          <div class="pipeline-card-meta"><span>0{{ index + 2 }}</span><b :data-status="stageStatus(stage.key)">{{ statusText[stageStatus(stage.key)] }}</b></div>
          <h2>{{ stage.title }}</h2>
          <p>{{ stageNotes[stage.key as keyof typeof stageNotes] }}</p>
          <div class="pipeline-card-actions">
            <a-button size="small" type="primary" :disabled="!episodes.some(({ name }) => eligible(stage.key, runs.find(({ episode }) => episode === name))) || running"
              @click="openStage(stage.key)">{{ complete(stage.key) ? stage.again : stage.start }}</a-button>
          </div>
        </article>
        <article class="pipeline-card pipeline-render">
          <div class="pipeline-card-meta"><span>07</span><b :data-status="stageStatus('stills', 'pipelineVideo')">{{ statusText[stageStatus('stills', 'pipelineVideo')] }}</b></div>
          <h2>分镜画面 + 视频</h2>
          <p>{{ totals.images }}/{{ totals.boards }} 画面 · {{ totals.videos }}/{{ totals.boards }} 视频</p>
          <a-button class="pipeline-style-button" type="link" size="small" @click="openInfo">剧目风格 · {{ projectStyle.name }} · v{{ projectStyle.version }}</a-button>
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
          <div class="pipeline-card-meta"><span>08</span><b :data-status="stageStatus('pipelineExport')">{{ statusText[stageStatus('pipelineExport')] }}</b></div>
          <h2>成片导出</h2>
          <p>FFmpeg 合成分镜、音轨与字幕</p>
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
              <a-tag color="gold">改编剧本</a-tag><div><strong>{{ project.title || title }} · 改编剧本</strong><small>{{ totals.adapted }} 集</small></div>
              <a-button type="link" size="small" @click="readScript('adapted')">阅读 <ArrowRightOutlined /></a-button>
            </div>
            <div v-if="fullOriginal" class="pipeline-row">
              <a-tag>原版反推</a-tag><div><strong>全剧剧本反推</strong><small>{{ totals.original }} 集</small></div>
              <a-button type="link" size="small" @click="readScript('original')">阅读 <ArrowRightOutlined /></a-button>
            </div>
            <template v-for="run in runs" :key="run.episode">
              <div v-if="run.pipeline?.adapted" class="pipeline-row">
                <a-tag color="gold">改编剧本</a-tag><div><strong>{{ episodeLabel(run.episode) }} · 改编剧本</strong><small>{{ run.pipeline.scriptLength ?? 0 }} 字 · {{ new Date(run.updatedAt).toLocaleString('zh-CN') }}</small></div>
                <a-button type="link" size="small" @click="readScript('adapted', run)">阅读 <ArrowRightOutlined /></a-button>
              </div>
              <div v-if="run.scriptReady" class="pipeline-row">
                <a-tag>原版反推</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.scriptLength ?? 0 }} 字 · {{ run.shotCount }} 个原片镜头</small></div>
                <a-button type="link" size="small" @click="readScript('original', run)">阅读 <ArrowRightOutlined /></a-button>
              </div>
            </template>
          </a-tab-pane>
          <a-tab-pane key="shots" tab="分镜">
            <a-empty v-if="!totals.boards && !runs.some((run) => run.physicalCuts)" description="本地切镜完成后可回看片段并确认切点" />
            <div v-for="run in runs.filter((item) => item.physicalCuts)" :key="'source-' + run.episode" class="pipeline-row">
              <a-tag>原片分镜</a-tag>
              <div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.shotCount }} 镜 · {{ run.stageStates?.cuts === 'failed' ? '切割失败' : run.physicalCuts?.confirmed ? '已确认切点' : '待确认切点' }}<template v-if="run.characterCount"> · {{ run.characterCount }} 个角色</template></small></div>
              <a-button type="link" size="small" @click="readProduct('source', run.episode)">查看片段与角色 <ArrowRightOutlined /></a-button>
            </div>
            <div v-for="run in runs.filter((item) => item.pipeline?.boards)" :key="run.episode" class="pipeline-row">
              <a-tag>改编分镜</a-tag>
              <div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.pipeline?.boards }} 镜<template v-if="run.pipeline?.adaptationReview"> · {{ run.pipeline.adaptationReview.confirmed ? '已确认' : '待审核' }}</template><template v-if="run.pipeline?.videos"> · {{ run.pipeline.videos }} 条视频</template></small></div>
              <a-button type="link" size="small" @click="readProduct('shots', run.episode)">{{ run.pipeline?.adaptationReview ? '查看分镜表' : '查看' }} <ArrowRightOutlined /></a-button>
            </div>
            <div v-for="run in runs.filter((item) => item.whiteModels?.generated || item.through === 'whiteModel')" :key="'white-' + run.episode" class="pipeline-row">
              <a-tag>白模</a-tag>
              <div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.whiteModels?.generated ?? 0 }}/{{ run.shotCount }} 镜已生成 · {{ run.whiteModels?.reviewed ?? 0 }} 镜已确认</small></div>
              <a-button type="link" size="small" @click="readProduct('whiteModel', run.episode)">校对白模 <ArrowRightOutlined /></a-button>
            </div>
          </a-tab-pane>
          <a-tab-pane key="assets" tab="素材">
            <ProjectAssetPanel v-if="tab === 'assets'" ref="assetPanel" :drama-id="dramaId" />
            <a-empty v-if="!totals.assets" description="分镜拆解后可在这里查看本剧提取的人物、场景和道具" />
            <div v-for="run in runs.filter((item) => item.pipeline?.assets)" :key="run.episode" class="pipeline-row">
              <a-tag>剧内素材</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.pipeline?.artwork }}/{{ run.pipeline?.assets }} 已出图</small></div>
              <a-button type="link" size="small" @click="readProduct('assets', run.episode)">查看 <ArrowRightOutlined /></a-button>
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
    <a-list size="small" :data-source="episodes">
      <template #renderItem="{ item }">
        <a-list-item>
          <a-list-item-meta :title="episodeLabel(item.name)" :description="formatMediaSize(item.bytes || 0)" />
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
      <a-form-item label="题材" extra="留空时使用自动识别的题材">
        <a-input v-model:value="draft.genre" aria-label="题材" :maxlength="30" :placeholder="suggestedGenre || '等待自动识别'" allow-clear />
      </a-form-item>
      <a-form-item label="画幅"><a-select v-model:value="draft.ratio" :options="ratioOptions" aria-label="画幅" /></a-form-item>
      <a-form-item label="剧目风格" html-for="pipeline-style" extra="新拆解的分集使用所选版本。已拆解的分集重新拆解后应用。">
        <a-select id="pipeline-style" v-model:value="draftStyleKey" :options="styleOptions" :loading="stylesLoading" />
        <a-alert v-if="stylesError" type="warning" show-icon :message="stylesError" />
        <RouteButton type="link" class="pipeline-style-button" :to="{ name: RouteName.stylePresets }">管理风格预设</RouteButton>
      </a-form-item>
      <a-form-item label="改编要求"><a-textarea v-model:value="draft.adaptationNotes" :rows="4" aria-label="改编要求" :maxlength="2500" /></a-form-item>
    </a-form>
  </a-modal>

  <a-modal v-model:open="shareOpen" title="分享项目" ok-text="下载项目资料" cancel-text="取消" :confirm-loading="saving" @ok="shareProject">
    <p>下载项目资料 JSON，包含剧本、分镜、资产描述和项目信息。视频可在「成片」中另存。</p>
  </a-modal>

  <a-modal :open="!!target" :title="target ? labels[target] : ''" ok-text="开始处理" cancel-text="取消"
    :confirm-loading="running" :closable="!running" :mask-closable="!running" :keyboard="!running"
    :cancel-button-props="{ disabled: running }"
    :ok-button-props="{ disabled: !selectedEpisodes.length || needsStageBudget && (!budget || budget < minBudget || budget > 10000)
      || target === 'whiteModel' && (whiteModelRuntimePending || !whiteModelRuntime?.analyzer || !whiteModelRuntime?.blender) }"
    @update:open="closesTarget" @ok="runStage">
    <a-form layout="vertical">
      <a-form-item v-if="whiteModelShot && target === 'whiteModel'" label="处理镜头">{{ episodeLabel(whiteModelShot.episode) }} · 第 {{ whiteModelShot.number }} 镜</a-form-item>
      <a-form-item v-else label="处理分集"><a-select v-model:value="selectedEpisodes" aria-label="处理分集" mode="multiple" :max-tag-count="4" :options="targetOptions" /></a-form-item>
      <template v-if="target === 'whiteModel'">
        <a-form-item label="处理方式">
          <a-radio-group v-model:value="whiteModelMode" :disabled="running" aria-label="白模处理方式">
            <a-radio-button value="local">本地算法处理</a-radio-button>
            <a-radio-button value="ai">AI Agent 辅助处理</a-radio-button>
          </a-radio-group>
        </a-form-item>
        <p v-if="whiteModelMode === 'ai'" class="pipeline-muted">每镜最多分析三轮，每轮最多发送五张带时间戳的关键帧和必要轨迹摘要到工作台 AI 服务。渲染在本机执行。</p>
        <p v-else class="pipeline-muted">运行组件就绪后可离线生成。原片、抽帧和白模均保存在本机。</p>
        <p v-if="whiteModelMode === 'ai'" class="pipeline-muted" role="status">
          {{ whiteModelPricePending ? '正在读取分镜单价' : whiteModelPriceError ? '暂时无法预估费用，提交时以服务端报价为准。' : whiteModelEstimate }}
        </p>
        <a-alert v-if="whiteModelRuntimeError" class="dialog-alert" type="error" show-icon :message="whiteModelRuntimeError" />
        <a-alert v-if="whiteModelRuntime && !whiteModelRuntime.analyzer" class="dialog-alert" type="warning" show-icon
          :message="whiteModelRuntime.supported ? '缺少本地白模分析组件，请安装完整版本' : '白模生成目前支持 Windows x64'" />
        <div v-if="whiteModelRuntime?.analyzer && !whiteModelRuntime.blender" class="white-model-runtime">
          <p>需要 Blender {{ whiteModelRuntime.version }} 便携组件，下载约 380 MB。</p>
          <a-space wrap>
            <a-button :disabled="whiteModelRuntimePending" @click="loadWhiteModelRuntime('download')">下载 Blender 组件</a-button>
            <a-button :disabled="whiteModelRuntimePending" @click="loadWhiteModelRuntime('archive')">导入官方 ZIP</a-button>
          </a-space>
        </div>
        <p v-if="whiteModelRuntimePending" class="pipeline-muted" role="status"><a-spin size="small" /> 正在检查或准备运行组件</p>
      </template>
      <a-form-item v-if="target !== 'pipelineExport' && needsStageBudget" label="每集累计报价预算（元）">
        <a-input-number v-model:value="budget" aria-label="每集累计报价预算（元）" :min="minBudget" :max="10000" :precision="2" />
      </a-form-item>
      <template v-if="target === 'script' && !demo">
        <a-form-item label="剧情解析方式">
          <a-select v-model:value="analysisSettings.mode" aria-label="剧情解析方式" :disabled="running"
            :options="[{ value: 'previous', label: '沿用各集的上次选择' }, { value: 'frames', label: '逐镜画面分析' },
              { value: 'volc', label: '火山 AI MediaKit · 剧本还原' }, { value: 'aliyun', label: '阿里云 ADB · 视频分镜' }]" />
        </a-form-item>
        <template v-if="analysisSettings.mode === 'volc' || analysisSettings.mode === 'aliyun'">
          <p class="pipeline-muted">启动后将上传所选分集的完整 MP4 或 MOV 原片，按视频时长报价。解析未覆盖的镜头会补做逐镜画面分析，费用计入同一预算。</p>
          <p v-if="analysisSettings.mode === 'volc'" class="pipeline-muted">火山剧本还原适用于真人实拍原片，画面须带清晰的硬字幕。</p>
          <details v-if="analysisSettings.mode === 'volc'">
            <summary>自定义火山 Markdown 剧本格式</summary>
            <a-form-item label="排版要求">
              <a-textarea v-model:value="analysisSettings.instructions" :maxlength="4096" :rows="2" aria-label="排版要求" />
            </a-form-item>
            <a-form-item label="版式样例">
              <a-textarea v-model:value="analysisSettings.example" :maxlength="16384" :rows="3" aria-label="版式样例" />
            </a-form-item>
          </details>
        </template>
        <p v-else-if="analysisSettings.mode === 'previous'" class="pipeline-muted">已选择云端服务的分集会沿用该服务，首次处理的分集使用逐镜画面分析。</p>
        <a-form-item v-if="analysisSettings.mode === 'frames'">
          <a-checkbox v-model:checked="transcribe">本地未取得对白时，允许上传音轨进行云端转写</a-checkbox>
        </a-form-item>
      </template>
      <a-checkbox v-if="target && !whiteModelShot && !['cuts', 'adaptation', 'pipelineExport'].includes(target)" v-model:checked="repeat">重新处理已完成分集</a-checkbox>
    </a-form>
    <p v-if="target === 'cuts'" class="pipeline-muted">在本机生成 MP4 片段。已有反推结果的分集切割后需要重新反推。</p>
    <a-alert v-if="repeat && ['script', 'adaptation', 'boards', 'pipelineVideo'].includes(target ?? '')" class="dialog-alert" type="warning" show-icon
      message="重新处理会更新当前结果，依赖这些结果的下游阶段需要重新生成。" />
    <p v-if="stageStyles.length" class="pipeline-muted">本次使用风格 · {{ stageStyles.join('、') }}</p>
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

  <a-modal v-model:open="productOpen" :title="(product ? episodeLabel(product.episode) + ' · ' : '') + ({ source: '原片分镜', shots: '改编分镜', whiteModel: '白模校对', assets: '素材', final: '成片' }[productTab])"
    :width="productTab === 'shots' || productTab === 'whiteModel' ? 'min(1120px, 94vw)' : '880px'" :footer="null">
    <a-spin :spinning="productPending">
      <p v-if="product?.pipeline?.stylePreset && productTab !== 'final' && productTab !== 'whiteModel'" class="pipeline-muted">
        分集风格 · {{ product.pipeline.stylePreset.name }} · v{{ product.pipeline.stylePreset.version }}
      </p>
      <EpisodeStoryboardReview v-if="product && (productTab === 'source' || productTab === 'shots' && product.pipeline?.adaptationReview)"
        :key="product.id + ':' + product.revision + ':' + productTab" :workflow="product" :mode="productTab === 'source' ? 'source' : 'adaptation'"
        @updated="updateProduct" @play="playSourceShot" @image="(url, title) => image = { url, title }" />
      <section v-if="productTab === 'whiteModel' && product" class="white-model-results" aria-label="白模镜头列表">
        <a-alert v-if="product.error && product.through === 'whiteModel'" type="warning" show-icon :message="product.error" />
        <a-collapse :bordered="false">
          <a-collapse-panel v-for="(shot, index) in product.shots" :key="shot.id">
            <template #header>
              <a-space wrap>
                <strong>第 {{ index + 1 }} 镜</strong>
                <span>{{ shot.beginSeconds?.toFixed(2) }}–{{ shot.endSeconds?.toFixed(2) }} 秒</span>
                <a-tag v-if="shot.whiteModelError" color="red">处理失败</a-tag>
                <a-tag v-if="shot.whiteModel" :color="shot.whiteModel.reviewed ? 'green' : 'orange'">{{ shot.whiteModel.reviewed ? '已确认' : '待校对' }}</a-tag>
                <a-tag v-else-if="!shot.whiteModelError">待生成</a-tag>
              </a-space>
            </template>
            <a-alert v-if="shot.whiteModelError" class="dialog-alert" type="error" show-icon :message="shot.whiteModelError" />
            <template v-if="shot.whiteModel">
              <div class="white-model-media">
                <figure><figcaption>原片片段</figcaption><video :src="shot.sourceClip" controls preload="none" playsinline /></figure>
                <figure><figcaption>灰白模 · {{ shot.whiteModel.mode === 'ai' ? 'AI Agent 辅助' : '本地算法' }}</figcaption>
                  <video :src="shot.whiteModel.video" controls preload="none" playsinline />
                </figure>
              </div>
              <p>运镜 · {{ shot.whiteModel.camera }}<br>走位 · {{ shot.whiteModel.blocking }}</p>
              <ul v-if="shot.whiteModel.warnings.length"><li v-for="warning in shot.whiteModel.warnings" :key="warning">{{ warning }}</li></ul>
              <details v-if="shot.whiteModel.comparison" class="white-model-comparison">
                <summary>查看起幅、中段和落幅对照</summary>
                <img :src="shot.whiteModel.comparison" alt="左侧原片画面，右侧白模画面" loading="lazy" />
              </details>
            </template>
            <a-space wrap>
              <a-button :disabled="working(product) || saving" @click="rerunWhiteModel(shot, index)">{{ shot.whiteModel || shot.whiteModelError ? '重新处理本镜' : '生成本镜' }}</a-button>
              <a-button v-if="shot.whiteModel && !shot.whiteModel.reviewed" type="primary"
                :disabled="working(product) || saving" @click="manageWhiteModel(shot, 'review')">校对完成，锁定版本</a-button>
              <a-button v-if="shot.whiteModel?.reviewed" type="primary" :disabled="saving" @click="manageWhiteModel(shot, 'export')">导出白模交付包</a-button>
            </a-space>
          </a-collapse-panel>
        </a-collapse>
      </section>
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
      <div v-else-if="productTab === 'assets'" class="pipeline-gallery">
        <article v-for="asset in product?.pipeline?.assets" :key="asset.id">
          <button v-if="asset.image" class="pipeline-thumb" type="button" @click="image = { title: asset.name, url: asset.image }">
            <img :src="asset.image" :alt="asset.name" />
          </button>
          <strong>{{ asset.kind }} · {{ asset.name }}</strong><p>{{ asset.description }}</p>
          <a-button v-if="asset.kind === '人物'" size="small" @click="chooseRoleAsset(asset.name)">为此角色选用资产</a-button>
        </article>
      </div>
      <video v-else-if="product?.pipeline?.preview" controls playsinline :src="product.pipeline.preview" class="pipeline-player" />
      <a-empty v-else-if="!productPending && !product" description="暂无产物" />
    </a-spin>
  </a-modal>

  <a-modal :open="!!video" :title="video?.title" width="780px" :footer="null" @cancel="video = undefined">
    <video v-if="video" :key="video.url + String(video.at)" controls playsinline :src="video.url" class="pipeline-player" @loadedmetadata="positionVideo" />
  </a-modal>
  <a-modal :open="!!image" :title="image?.title" width="780px" :footer="null" @cancel="image = undefined">
    <img v-if="image" :src="image.url" :alt="image.title" class="pipeline-player" />
  </a-modal>

  <a-drawer v-model:open="logOpen" title="任务队列" width="min(540px, 100%)">
    <a-empty v-if="!runs.length" description="还没有分镜任务" />
    <div v-for="run in queueRuns" :key="run.episode" class="pipeline-log-row">
      <strong>{{ episodeLabel(run.episode) }}</strong>
      <p>{{ run.stage || (run.through && labels[run.through]) || '逆向流水线' }} · {{ run.state === 'paused' && run.scriptReady && run.through === 'script' ? '已完成' : workflowLabels[run.state] }}
        <template v-if="run.queuePosition"> · 总队列第 {{ run.queuePosition }} 位</template>
        <template v-if="run.state === 'running' && run.cloudState"> · {{ cloudStatusText[run.cloudState] }}</template>
      </p>
      <small>{{ new Date(run.updatedAt).toLocaleString('zh-CN') }}</small>
      <a-alert v-if="run.error" type="error" show-icon :message="run.error" />
      <a-space v-if="run.through" wrap>
        <a-button v-if="working(run)" size="small" :disabled="run.state === 'pausing' || running" @click="control(run, 'pause')">{{ run.state === 'queued' ? '暂停本机排队' : run.cloudState ? '暂停本机等待' : '暂停' }}</a-button>
        <a-button v-if="run.state === 'paused' && !(run.scriptReady && run.through === 'script')" size="small" :disabled="running" @click="control(run, 'resume')">继续</a-button>
        <a-button v-if="run.state === 'failed'" size="small" :disabled="running" @click="control(run, 'retry')">重试当前步骤</a-button>
      </a-space>
    </div>
  </a-drawer>
</template>

<style scoped lang="scss" src="./ScriptFactoryDetailPage.scss"></style>
