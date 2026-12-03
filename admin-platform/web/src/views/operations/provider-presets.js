export const customProvider = 'custom'
export const azureResourcePlaceholder = '{resource}'

export const providerPresets = [
    { label: '火山引擎', value: 'VOLC_ENGINE', native: true },
    { label: '火山引擎', value: 'VOLC_MEDIAKIT', native: true, legacy: true },
    { label: '火山引擎智能绘图 · 独立连接（旧配置）', value: 'VOLC_VISUAL', native: true, legacy: true },
    { label: '火山引擎豆包语音 · 独立连接（旧配置）', value: 'VOLC_ASR', native: true, legacy: true },
    { label: '阿里云 · 语音识别（可选）', value: 'ALIYUN_FILETRANS', native: true },
    { label: '阿里云 ADB · 视频分镜', value: 'ALIYUN_DRAMA', native: true },
    { label: 'ArgoLink · MAGI-2', value: 'ARGOLINK', native: true },
    { label: 'OpenDesign Go · MAGI-2', value: 'OPEN_DESIGN', native: true },
    { label: 'OpenAI', value: 'OPENAI', endpoint: 'https://api.openai.com/v1' },
    { label: 'Azure OpenAI', value: 'AZURE_OPENAI', endpoint: `https://${azureResourcePlaceholder}.openai.azure.com/openai/v1` },
    { label: 'Anthropic Claude', value: 'ANTHROPIC', endpoint: 'https://api.anthropic.com/v1' },
    { label: 'Google Gemini', value: 'GEMINI', endpoint: 'https://generativelanguage.googleapis.com/v1beta' },
    { label: '阿里云百炼（通义千问）', value: 'ALIBABA', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { label: 'DeepSeek', value: 'DEEPSEEK', endpoint: 'https://api.deepseek.com' },
    { label: '火山引擎方舟 · 旧自建适配器', value: 'BYTEDANCE', endpoint: 'https://ark.cn-beijing.volces.com/api/v3', legacy: true },
    { label: '腾讯混元', value: 'TENCENT', endpoint: 'https://api.hunyuan.cloud.tencent.com/v1' },
    { label: '百度千帆（文心一言）', value: 'BAIDU', endpoint: 'https://qianfan.baidubce.com/v2' },
    { label: '智谱 GLM', value: 'ZHIPU', endpoint: 'https://open.bigmodel.cn/api/paas/v4' },
    { label: '月之暗面 Kimi', value: 'MOONSHOT', endpoint: 'https://api.moonshot.cn/v1' },
    { label: 'MiniMax', value: 'MINIMAX', endpoint: 'https://api.minimaxi.com/v1' },
    { label: '硅基流动', value: 'SILICONFLOW', endpoint: 'https://api.siliconflow.cn/v1' },
    { label: '快手可灵', value: 'KLING', endpoint: 'https://api-beijing.klingai.com' },
    { label: 'Ollama', value: 'OLLAMA', endpoint: 'https://ollama.com/api' },
]

export function findProviderPreset(adapter) {
    return providerPresets.find(preset => preset.value === adapter)
}

export const isVolcProvider = adapter => ['VOLC_ENGINE', 'VOLC_MEDIAKIT'].includes(adapter)
export const executionAdapterNames = {
    VOLC_MEDIAKIT: 'AI MediaKit',
    VOLC_ASR: '豆包语音',
    VOLC_ARK_RESPONSES: '火山方舟 Responses',
    VOLC_ARK_IMAGES: '火山方舟 Seedream',
    VOLC_VISUAL: '火山智能视觉',
    ALIYUN_FILETRANS: '阿里云录音文件识别',
    ALIYUN_DRAMA: '阿里云 ADB 视频分镜',
    ARGOLINK: 'ArgoLink',
    OPEN_DESIGN: 'OpenDesign Go',
}

export function providerCapabilities(record) {
    return [...new Set(providerCostModels(record).map(model => model.capability))]
}

export function providerCostModels(record) {
    const models = [...(record?.models ?? [])]
    if (record?.explicit_models) return models
    if (record?.adapter === 'VOLC_MEDIAKIT' && !record.explicit_capabilities &&
        !models.some(model => model.capability === 'speech_to_text')) {
        models.push({ capability: 'speech_to_text', model: 'asr-subtitles', version: 'v1' })
    }
    if (['VOLC_MEDIAKIT', 'VOLC_VISUAL'].includes(record?.adapter)) {
        const poster = models.find(model => model.capability === 'poster')
        if (poster) models.push({ ...poster, model: 'seededit_v3.0' })
    }
    return models
}
