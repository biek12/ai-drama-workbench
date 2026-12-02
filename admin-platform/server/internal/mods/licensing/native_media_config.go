package licensing

import (
	"net/url"
	"slices"
	"strings"
)

const (
	volcMediaKit = "VOLC_MEDIAKIT"
	volcASR      = "VOLC_ASR"
	aliyunASR    = "ALIYUN_FILETRANS"
	volcVisual   = "VOLC_VISUAL"
)

type nativeCredentials struct {
	APIKey    string                  `json:"api_key,omitempty"`
	AppKey    string                  `json:"app_key,omitempty"`
	AccessKey string                  `json:"access_key,omitempty"`
	SecretKey string                  `json:"secret_key,omitempty"`
	Billing   *volcBillingCredentials `json:"billing,omitempty"`
}

func nativeAdapter(adapter string) bool {
	return unifiedVolcProvider(adapter) || adapter == volcASR || adapter == aliyunASR || adapter == volcVisual ||
		adapter == argoLink || adapter == openDesign || adapter == aliyunDrama
}

func providerModelFor(provider AIProvider, capability string) (ProviderModel, bool) {
	models := providerModelsFor(provider, capability)
	if len(models) != 0 {
		return models[0], true
	}
	return ProviderModel{}, false
}

func providerModelsFor(provider AIProvider, capability string) []ProviderModel {
	var models []ProviderModel
	for _, model := range provider.Models {
		if model.Capability == capability {
			models = append(models, model)
		}
	}
	if len(models) == 0 && provider.Adapter == volcMediaKit && !provider.ExplicitCapabilities && !provider.ExplicitModels && capability == "speech_to_text" {
		models = append(models, ProviderModel{Capability: capability, Model: "asr-subtitles", Version: "v1"})
	}
	if !provider.ExplicitModels && capability == "poster" && len(models) == 1 &&
		(unifiedVolcProvider(provider.Adapter) || provider.Adapter == volcVisual) && models[0].Model == volcTextToImage {
		edit := models[0]
		edit.Model = volcImageToImage
		models = append(models, edit)
	}
	return models
}

func nativePolicyModels(input providerInput) ([]ProviderModel, error) {
	if input.Adapter != volcMediaKit || input.Capabilities == nil {
		model, ok := nativeModelForPolicy(input.Adapter, input.EraseMode)
		if !ok || input.Capabilities != nil {
			return nil, bad("请选择此服务支持的能力和档位")
		}
		return []ProviderModel{model}, nil
	}
	if len(input.Capabilities) == 0 {
		return nil, bad("请选择至少一项火山 AI MediaKit 能力")
	}
	if len(input.Capabilities) > 7 {
		return nil, bad("火山引擎供应商最多可配置七项能力")
	}
	models := make([]ProviderModel, 0, len(input.Capabilities))
	seen := map[string]bool{}
	for _, capability := range input.Capabilities {
		if seen[capability] {
			return nil, bad("每项能力只能添加一次")
		}
		seen[capability] = true
		switch capability {
		case "erase":
			model, ok := nativeModelForPolicy(input.Adapter, input.EraseMode)
			if !ok {
				return nil, bad("请选择去字幕档位：标准版或精细化版")
			}
			models = append(models, model)
		case "speech_to_text":
			models = append(models, ProviderModel{Capability: capability, Model: "asr-subtitles", Version: "v1"})
		case "poster", "image_effects":
			models = append(models, visualPolicyModel(capability))
		case "title", "synopsis", assetPolish:
			models = append(models, arkPolicyModel(capability))
		default:
			return nil, bad("请选择供应商支持的媒体处理、文本生成或智能绘图能力")
		}
	}
	return models, nil
}

func preferredFor(provider AIProvider, capability string) bool {
	if capability == "speech_to_text" {
		return provider.PreferredSpeech || !unifiedVolcProvider(provider.Adapter) && provider.Preferred
	}
	return provider.Preferred
}

func nativeCapabilitiesSummary(provider AIProvider) string {
	var configured []string
	for _, capability := range []string{"erase", "speech_to_text", "title", "synopsis", assetPolish, "poster", "image_effects"} {
		if _, ok := providerModelFor(provider, capability); ok {
			configured = append(configured, capability)
		}
	}
	return strings.Join(configured, ",")
}

func nativeModelForPolicy(adapter, eraseMode string) (ProviderModel, bool) {
	switch adapter {
	case volcMediaKit:
		switch eraseMode {
		case "standard":
			return ProviderModel{Capability: "erase", Model: "standard", Version: "v1"}, true
		case "refined":
			return ProviderModel{Capability: "erase", Model: "refined", Version: "v5"}, true
		}
	case volcASR:
		return ProviderModel{Capability: "speech_to_text", Model: "volc.seedasr.auc", Version: "2.0"}, eraseMode == ""
	case aliyunASR:
		return ProviderModel{Capability: "speech_to_text", Model: "nls-filetrans", Version: "4.0"}, eraseMode == ""
	}
	return ProviderModel{}, false
}

func nativeModelValid(adapter string, model ProviderModel) bool {
	_, ok := nativeModelRoute(adapter, model)
	return ok
}

func nativeEndpoint(adapter, region string) *url.URL {
	switch adapter {
	case argoLink:
		return &url.URL{Scheme: "https", Host: "argolink.io", Path: "/v1"}
	case openDesign:
		return &url.URL{Scheme: "https", Host: "amr-link.open-design.ai", Path: "/api/v1/media"}
	case volcVisual:
		return &url.URL{Scheme: "https", Host: "openapi.cv.volces.com"}
	case volcEngine, volcMediaKit:
		return &url.URL{Scheme: "https", Host: "mediakit.cn-beijing.volces.com"}
	case volcASR:
		return &url.URL{Scheme: "https", Host: "openspeech.bytedance.com"}
	case aliyunASR:
		if slices.Contains([]string{"cn-shanghai", "cn-beijing", "cn-shenzhen"}, region) {
			return &url.URL{Scheme: "https", Host: "filetrans." + region + ".aliyuncs.com", Path: "/"}
		}
	}
	return nil
}

func (s *Service) readNativeCredentials(item AIProvider) (nativeCredentials, error) {
	var saved struct {
		nativeCredentials
		LegacyVoiceKey string `json:"voice_api_key"`
	}
	err := s.openConnection("ai-provider-native", item.ID, item.SealedToken, &saved)
	if err == nil && unifiedVolcProvider(item.Adapter) && saved.APIKey == "" {
		saved.APIKey = saved.LegacyVoiceKey
	}
	return saved.nativeCredentials, err
}

func (s *Service) nativeSettings(item AIProvider) (*url.URL, nativeCredentials, bool) {
	endpoint := nativeEndpoint(item.Adapter, item.Region)
	if item.Adapter == aliyunDrama {
		endpoint = dramaAliyunEndpoint(item.Endpoint)
	}
	if endpoint == nil || len(item.Models) == 0 {
		return nil, nativeCredentials{}, false
	}
	credentials, err := s.readNativeCredentials(item)
	if err != nil || !credentials.valid(item.Adapter) || slices.ContainsFunc(item.Models, func(model ProviderModel) bool {
		return !nativeModelValid(item.Adapter, model)
	}) {
		return nil, credentials, false
	}
	if item.Adapter == volcVisual && credentials.APIKey == "" {
		// Keep saved Access Key connections usable.
		endpoint = &url.URL{Scheme: "https", Host: "visual.volcengineapi.com", Path: "/"}
	}
	return endpoint, credentials, true
}

func (c nativeCredentials) valid(adapter string) bool {
	if unifiedVolcProvider(adapter) || adapter == argoLink || adapter == openDesign || adapter == aliyunDrama {
		return validConnectionCredential(c.APIKey, 1024) &&
			c.AccessKey == "" && c.SecretKey == "" && c.AppKey == ""
	}
	if adapter == volcVisual {
		if c.APIKey != "" {
			return validConnectionCredential(c.APIKey, 1024) && c.AccessKey == "" && c.SecretKey == "" && c.AppKey == ""
		}
		return validConnectionCredential(c.AccessKey, 180) && validConnectionCredential(c.SecretKey, 1024) &&
			!strings.ContainsAny(c.AccessKey, "/,=") && c.AppKey == ""
	}
	if adapter == aliyunASR {
		return validConnectionCredential(c.AppKey, 180) && validConnectionCredential(c.AccessKey, 180) && validConnectionCredential(c.SecretKey, 1024)
	}
	return validConnectionCredential(c.APIKey, 1024)
}

func applyNativeModelRoutes(item *AIProvider, models []ProviderModel) error {
	if len(models) == 0 || len(models) > 20 {
		return bad("请添加 1 至 20 项标准能力与模型")
	}
	seen := map[ProviderModel]bool{}
	configured := make([]ProviderModel, 0, len(models))
	for _, model := range models {
		option, ok := nativeModelRoute(item.Adapter, model)
		if !ok || seen[model.identity()] {
			return bad("标准能力、模型版本或私有适配器不匹配，且路由不能重复")
		}
		seen[model.identity()] = true
		configured = append(configured, option.ProviderModel)
	}
	item.Models, item.ExplicitCapabilities, item.ExplicitModels, item.EraseMode = configured, true, true, ""
	if _, ok := providerModelFor(*item, "erase"); !ok {
		item.Preferred = false
	}
	if _, ok := providerModelFor(*item, "speech_to_text"); !ok {
		item.PreferredSpeech = false
	}
	return nil
}

func applyNativePolicy(item *AIProvider, input providerInput) error {
	item.ExplicitModels = false
	if item.Adapter == volcVisual {
		if input.Capabilities != nil || input.EraseMode != "" {
			return bad("火山智能绘图的文生图、图生图和图像特效由服务端配置")
		}
		item.Models = []ProviderModel{
			visualPolicyModel("poster"),
			visualPolicyModel("image_effects"),
		}
		item.ExplicitCapabilities, item.EraseMode = true, ""
		item.Preferred, item.PreferredSpeech = false, false
		return nil
	}
	input.Adapter = item.Adapter
	models, err := nativePolicyModels(input)
	if err != nil {
		return err
	}
	item.Models, item.ExplicitCapabilities = models, input.Capabilities != nil
	item.EraseMode = ""
	if _, hasErase := providerModelFor(*item, "erase"); hasErase {
		item.EraseMode = input.EraseMode
	} else {
		item.Preferred = false
	}
	if _, hasSpeech := providerModelFor(*item, "speech_to_text"); !hasSpeech {
		item.PreferredSpeech = false
	}
	return nil
}

func (s *Service) configureNativeProvider(item *AIProvider, previous AIProvider, input providerInput) error {
	if input.SecretRef != "" || input.Endpoint != "" && item.Adapter != aliyunDrama {
		return bad("直连云服务使用内置适配器地址")
	}
	if input.Models != nil || item.Adapter == volcEngine || item.Adapter == argoLink || item.Adapter == openDesign || item.Adapter == aliyunDrama {
		if input.Capabilities != nil || input.EraseMode != "" {
			return bad("请使用标准能力与模型路由配置")
		}
		if err := applyNativeModelRoutes(item, input.Models); err != nil {
			return err
		}
	} else if err := applyNativePolicy(item, input); err != nil {
		return err
	}
	item.Endpoint, item.SecretRef, item.Region = "", "", strings.TrimSpace(input.Region)
	if item.Adapter != aliyunASR {
		item.Region = ""
	}
	if item.Adapter == aliyunDrama {
		endpoint := dramaAliyunEndpoint(input.Endpoint)
		if endpoint == nil {
			return bad("请填写阿里云 ADB 多模创作平台的公网 HTTPS 服务域名")
		}
		item.Endpoint = endpoint.String()
	} else if nativeEndpoint(item.Adapter, item.Region) == nil {
		return bad("请选择阿里云录音文件识别项目所在地域")
	}
	credentials := nativeCredentials{APIKey: strings.TrimSpace(input.Token), AppKey: strings.TrimSpace(input.AppKey),
		AccessKey: strings.TrimSpace(input.AccessKey), SecretKey: strings.TrimSpace(input.SecretKey)}
	if credentials == (nativeCredentials{}) && previous.Adapter == item.Adapter && previous.Region == item.Region &&
		previous.Endpoint == item.Endpoint && len(previous.SealedToken) != 0 {
		var err error
		credentials, err = s.readNativeCredentials(previous)
		if err != nil {
			return bad("现有凭证无法读取，请重新填写")
		}
	}
	if !credentials.valid(item.Adapter) {
		if item.Adapter == volcVisual {
			return bad("请填写具备智能视觉权限的 IAM API Key Secret")
		}
		if unifiedVolcProvider(item.Adapter) {
			return bad("请填写火山引擎统一 API Key Secret，密钥中不能带空格或换行")
		}
		return bad("请填写该云服务的完整凭证，变更服务商或地域时须重新填写")
	}
	var err error
	item.SealedToken, err = s.sealConnection("ai-provider-native", item.ID, credentials)
	return err
}
