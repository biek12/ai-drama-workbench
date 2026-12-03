package licensing

import (
	"slices"

	"github.com/gin-gonic/gin"
)

const (
	volcEngine       = "VOLC_ENGINE"
	volcArkResponses = "VOLC_ARK_RESPONSES"
)

type nativeModelOption struct {
	ProviderModel
	Label           string          `json:"label"`
	InputMode       string          `json:"input_mode,omitempty"`
	OfficialTariff  *officialTariff `json:"official_tariff,omitempty"`
	OfficialPricing bool            `json:"official_pricing,omitempty"`
}

func (o nativeModelOption) acceptsAssets(assets []CloudAsset) bool {
	switch o.InputMode {
	case "storyboard":
		return validArkStoryboardFrames(assets)
	case "reference":
		return len(assets) == 1 && assets[0].Purpose == "reference_image"
	case "text":
		return len(assets) == 0
	}
	if o.ExecutionAdapter == volcASR {
		return len(assets) == 1 && assets[0].Purpose == "source_audio" &&
			(assets[0].ContentType == "audio/mpeg" || assets[0].ContentType == "audio/wav")
	}
	return true
}

func unifiedVolcProvider(adapter string) bool {
	return adapter == volcEngine || adapter == volcMediaKit
}

func nativeModelOptions(provider string) []nativeModelOption {
	var options []nativeModelOption
	add := func(capability, model, version, adapter, label, inputMode string) {
		options = append(options, nativeModelOption{ProviderModel: ProviderModel{
			Capability: capability, Model: model, Version: version, ExecutionAdapter: adapter,
		}, Label: label, InputMode: inputMode})
	}
	if unifiedVolcProvider(provider) {
		add("erase", "standard", "v1", volcMediaKit, "MediaKit 标准版", "")
		for _, version := range []string{"v5", "v5.6", "v4"} {
			add("erase", "refined", version, volcMediaKit, "MediaKit 精细化 "+version, "")
		}
		add("speech_to_text", "asr-subtitles", "v1", volcMediaKit, "MediaKit 语音转字幕", "")
		add(dramaAnalysis, "drama-script", "v1", volcMediaKit, "MediaKit 剧本还原", "")
		for _, capability := range []string{"title", "synopsis"} {
			add(capability, arkLiteModel, "260915", volcArkResponses, "豆包 Seed 2.1 Lite", "")
			add(capability, arkProModel, "260915", volcArkResponses, "豆包 Seed 2.1 Pro", "")
		}
		add(assetPolish, arkLiteModel, "260915", volcArkResponses, "豆包 Seed 2.1 Lite", "text")
		add(assetPolish, arkProModel, "260915", volcArkResponses, "豆包 Seed 2.1 Pro", "text")
		add("storyboard", arkLiteModel, "260915", volcArkResponses, "豆包 Seed 2.1 Lite", "storyboard")
		add("image_generation", arkSeedreamModel, "260415", volcArkImages, "豆包 Seedream 4.0", "text_or_reference")
		add("image_generation", arkSeedream55, "261028", volcArkImages, "豆包 Seedream 5.5", "text_or_reference")
	}
	if unifiedVolcProvider(provider) || provider == volcASR {
		add("speech_to_text", "volc.seedasr.auc", "2.0", volcASR, "豆包录音文件识别 2.0", "")
		add("speech_to_text", "volc.bigasr.auc", "1.0", volcASR, "豆包录音文件识别 1.0", "")
	}
	if unifiedVolcProvider(provider) || provider == volcVisual {
		for _, capability := range []string{"poster", "image_generation"} {
			add(capability, volcTextToImage, volcVisualVersion, volcVisual, "通用 3.0 文生图", "text")
			add(capability, volcImageToImage, volcVisualVersion, volcVisual, "SeedEdit 3.0 图生图", "reference")
		}
		add("image_effects", volcImageEffects, volcVisualVersion, volcVisual, "多风格图像特效", "reference")
	}
	if provider == aliyunASR {
		add("speech_to_text", "nls-filetrans", "4.0", aliyunASR, "阿里云录音文件识别 4.0", "")
	}
	if provider == argoLink {
		add("video_generation", magi2Model, "v1", argoLink, "MAGI-2", "text_or_reference")
	}
	if provider == openDesign {
		add("video_generation", magi2Model, "v1", openDesign, "MAGI-2", "text_or_reference")
	}
	if provider == aliyunDrama {
		add(dramaAnalysis, "video-storyboards", "v1", aliyunDrama, "ADB 视频分镜", "")
	}
	return options
}

func (m ProviderModel) identity() ProviderModel {
	m.ExecutionAdapter = ""
	return m
}

func nativeModelRoute(provider string, model ProviderModel) (nativeModelOption, bool) {
	options := nativeModelOptions(provider)
	match := slices.IndexFunc(options, func(option nativeModelOption) bool {
		return option.ProviderModel.identity() == model.identity() &&
			(model.ExecutionAdapter == "" || option.ExecutionAdapter == model.ExecutionAdapter)
	})
	if match < 0 {
		return nativeModelOption{}, false
	}
	return options[match], true
}

func resolvedExecutionAdapter(provider string, model ProviderModel) string {
	if option, ok := nativeModelRoute(provider, model); ok {
		return option.ExecutionAdapter
	}
	return provider
}

func (j AIJob) executionAdapter(provider AIProvider) string {
	if j.ExecutionAdapter != "" {
		return j.ExecutionAdapter
	}
	return resolvedExecutionAdapter(provider.Adapter, ProviderModel{Capability: j.Capability, Model: j.Model, Version: j.ModelVersion})
}

func (s *Service) providerModelOptions(c *gin.Context) {
	options := nativeModelOptions(c.Query("adapter"))
	for i, option := range options {
		options[i] = s.withOfficialPricing(option)
	}
	complete(c, gin.H{"items": options}, nil)
}

func (s *Service) withOfficialPricing(option nativeModelOption) nativeModelOption {
	tariff, covered, fresh := s.officialModelTariff(option)
	option.OfficialPricing = covered
	if fresh {
		option.OfficialTariff = &tariff
	}
	return option
}

func (s *Service) readAIProvider(c *gin.Context) {
	provider, err := findRecord[AIProvider](s.db.WithContext(c.Request.Context()), c)
	if err != nil {
		complete(c, nil, err)
		return
	}
	if c.Query("view") == "finance" {
		s.readProviderFinance(c, provider)
		return
	}
	prices := make([]nativeModelOption, 0, len(provider.Models))
	for _, model := range providerCostModels(provider) {
		if option, ok := nativeModelRoute(provider.Adapter, model); ok {
			option = s.withOfficialPricing(option)
			if option.OfficialPricing {
				prices = append(prices, option)
			}
		}
	}
	complete(c, struct {
		AIProvider
		OfficialModelPrices []nativeModelOption `json:"official_model_prices,omitempty"`
	}{provider, prices}, nil)
}
