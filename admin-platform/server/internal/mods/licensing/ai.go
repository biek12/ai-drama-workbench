package licensing

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *Service) changePrice(c *gin.Context) {
	type payload struct {
		stateInput
		Capability  string     `json:"capability"`
		Meter       string     `json:"meter,omitempty"`
		PriceMicros *int64     `json:"price_micros"`
		EffectiveAt *time.Time `json:"effective_at"`
	}
	adminMutation(s, c, "price", func(tx *gorm.DB, actor string, input payload) (AIPriceVersion, error) {
		var item AIPriceVersion
		id := c.Param("id")
		reason := strings.TrimSpace(input.Reason)
		if id == "" {
			if !validCapability(input.Capability) {
				return item, bad("请选择有效的标准能力")
			}
			item = AIPriceVersion{ID: newID(), Capability: input.Capability, Version: newVersion(),
				Unit: aiMoneyUnit, Meter: input.Meter, PriceMicros: input.PriceMicros, State: "draft", Revision: 1}
			if item.Meter == "" {
				item.Meter = defaultAIMeter(item.Capability)
			}
			if !item.validBilling() {
				return item, bad("请配置标准计量方式和人民币单价")
			}
			created := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&item)
			if created.Error != nil {
				return item, created.Error
			}
			if created.RowsAffected == 0 {
				return item, &fault{409, "PRICE_VERSION_EXISTS", "该用途的价格版本已存在"}
			}
			return item, s.audit(c, tx, item.ID, actor, "create_price", "", "", item.State)
		}
		if !validReason(reason) {
			return item, bad("请填写价格变更原因")
		}
		item, err := findRecord[AIPriceVersion](lock(tx), c)
		if err != nil {
			return item, err
		}
		if item.Revision != input.Revision {
			return item, errConflict
		}
		before := item.State
		switch input.Action {
		case "edit":
			if item.State != "draft" || input.PriceMicros == nil {
				return item, errConflict
			}
			item.Unit, item.PriceMicros = aiMoneyUnit, input.PriceMicros
			if input.Meter != "" {
				item.Meter = input.Meter
			}
			if item.Meter == "" {
				item.Meter = defaultAIMeter(item.Capability)
			}
			if !item.validBilling() {
				return item, bad("请配置标准计量方式和人民币单价")
			}
		case "publish":
			if item.State != "draft" || !item.validBilling() {
				return item, errConflict
			}
			now := time.Now().UTC()
			if input.EffectiveAt != nil && input.EffectiveAt.After(now) {
				now = input.EffectiveAt.UTC()
			}
			item.State, item.EffectiveAt = "published", &now
		case "retire":
			if item.State != "published" {
				return item, errConflict
			}
			item.State = "retired"
		default:
			return item, bad("价格操作无效")
		}
		if err := saveRevision(tx, &item, item.Revision, map[string]any{"state": item.State, "effective_at": item.EffectiveAt, "unit": item.Unit,
			"meter": item.Meter, "price_micros": item.PriceMicros}); err != nil {
			return item, err
		}
		item.Revision++
		return item, s.audit(c, tx, item.ID, actor, input.Action+"_price", reason, before, item.State)
	})
}

type quoteInput struct {
	EpisodeID   string                  `json:"episode_id"`
	Capability  string                  `json:"capability"`
	Input       json.RawMessage         `json:"input"`
	AssetIDs    []string                `json:"asset_ids"`
	DramaSource *dramaSourceFingerprint `json:"drama_source,omitempty"`
}

type dramaSourceFingerprint struct {
	SHA256      string `json:"sha256"`
	SizeBytes   int64  `json:"size_bytes"`
	ContentType string `json:"content_type"`
}

var errDramaSourceMismatch = &fault{409, "DRAMA_SOURCE_MISMATCH", "本地原片与服务端登记的文件不一致，请重新扫描原片"}

func validDramaSourceFingerprint(source dramaSourceFingerprint) bool {
	return validSHA(source.SHA256) && source.SizeBytes > 0 && source.SizeBytes <= 2<<30 &&
		(source.ContentType == "video/mp4" || source.ContentType == "video/quicktime")
}

func (ep ProductionEpisode) matchesDramaSource(source dramaSourceFingerprint) bool {
	return validDramaSourceFingerprint(source) && source.SHA256 == ep.Fingerprint &&
		source.SizeBytes == ep.SourceSizeBytes && source.ContentType == ep.SourceContentType
}

func validateAIInput(input json.RawMessage) bool {
	var payload map[string]any
	return len(input) <= 64000 && json.Unmarshal(input, &payload) == nil && len(payload) > 0
}

func aiRequestDigest(input json.RawMessage, assetIDs []string) string {
	return requestFingerprint(gin.H{"input": input, "asset_ids": assetIDs})
}

func validateJobAssets(capability, fingerprint string, assets []CloudAsset) error {
	var required string
	switch capability {
	case "erase", "subtitle_detect", dramaAnalysis:
		required = "source_video"
	case "speech_to_text", "vocal_separation":
		required = "source_audio"
	case "storyboard":
		if len(assets) == 0 {
			return nil
		}
		required = "storyboard_frame"
	case "synopsis":
		required = "source_text"
	case "image_subtitle_erase", "image_effects":
		required = "reference_image"
	}
	if required == "" {
		return nil
	}
	if (required == "source_video" || required == "source_audio") && len(assets) != 1 {
		return bad("该能力需要一份媒体素材")
	}
	for _, asset := range assets {
		if asset.Purpose == required && (required != "source_video" || asset.SHA256 == fingerprint) {
			return nil
		}
	}
	return bad("当前用途缺少与任务相符且通过校验的输入素材")
}

func (s *Service) quoteAI(c *gin.Context) {
	desktopMutation(s, c, "quote_ai", func(tx *gorm.DB, p principal, input quoteInput) (AIQuote, error) {
		return s.quoteCapability(tx, p, c.Param("id"), input)
	})
}

func effectiveAIPrice(tx *gorm.DB, capability string, now time.Time) (AIPriceVersion, error) {
	var price AIPriceVersion
	if err := tx.Where("capability = ? AND state = ? AND effective_at <= ? AND unit = ?", capability, "published", now, aiMoneyUnit).
		Order("effective_at DESC, created_at DESC, id DESC").Take(&price).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return price, &fault{409, "PRICE_UNAVAILABLE", "该用途暂无生效价格"}
		}
		return price, err
	}
	if !price.validBilling() {
		return price, &fault{409, "PRICE_BILLING_REQUIRED", "此能力需要发布人民币计量价格"}
	}
	return price, nil
}

func (s *Service) desktopStoryboardPrice(c *gin.Context) {
	var amount int64
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		if _, err := requireActive(tx, p); err != nil {
			return err
		}
		price, err := effectiveAIPrice(tx, "storyboard", time.Now().UTC())
		if err != nil {
			return err
		}
		amount = *price.PriceMicros
		return nil
	})
	complete(c, gin.H{"amount_per_round": amount, "unit": aiMoneyUnit}, err)
}

// quoteCapability prices a standard capability without pinning a model.
func (s *Service) quoteCapability(tx *gorm.DB, p principal, taskID string, input quoteInput) (AIQuote, error) {
	var quote AIQuote
	p, err := requireActive(tx, p)
	if err != nil {
		return quote, err
	}
	task, err := loadTask(tx, taskID, p.card.ID, true)
	if err != nil {
		return quote, err
	}
	if !validID(input.EpisodeID) || !validCapability(input.Capability) || !validateAIInput(input.Input) {
		return quote, bad("请检查分集、用途和 AI 输入")
	}
	if task.DeviceID != p.device.ID || (task.State != "waiting" && task.State != "running") {
		return quote, errConflict
	}
	var ep ProductionEpisode
	if err := tx.Where("id = ? AND task_id = ?", input.EpisodeID, task.ID).Take(&ep).Error; err != nil {
		return quote, err
	}
	if ep.State != "waiting" && ep.State != "running" {
		return quote, errConflict
	}
	if task.Kind == "materials" && input.Capability != "title" && input.Capability != "synopsis" && input.Capability != assetPolish &&
		input.Capability != "poster" && input.Capability != "storyboard" && input.Capability != "image_effects" &&
		input.Capability != "image_generation" && input.Capability != "video_generation" && input.Capability != "speech_to_text" &&
		input.Capability != dramaAnalysis {
		return quote, bad("该材料任务不支持此 AI 用途")
	}
	if input.Capability == dramaAnalysis && task.Kind != "materials" {
		return quote, bad("剧情解析仅用于分集材料任务")
	}
	if task.ConfigVersion == dramaMaterialConfig && input.Capability != dramaAnalysis {
		return quote, bad("原片校验任务仅支持剧情解析")
	}
	if task.Kind == "draft" {
		if (input.Capability != "erase" && input.Capability != "speech_to_text") || len(input.AssetIDs) != 1 {
			return quote, bad("剪映草稿任务仅支持单集去字幕或语音识别")
		}
		// Draft models, vendor parameters and price limits come from server policy.
		input.Input = json.RawMessage(`{"workflow":"draft"}`)
	}
	input.Input = standardAIInput(input.Capability, input.Input)
	if input.DramaSource != nil {
		source := input.DramaSource
		if input.Capability != dramaAnalysis || len(input.AssetIDs) != 0 || !validDramaSourceFingerprint(*source) {
			return quote, bad("原片指纹无效")
		}
		if source.SHA256 != ep.Fingerprint || task.ConfigVersion == dramaMaterialConfig && !ep.matchesDramaSource(*source) {
			return quote, errDramaSourceMismatch
		}
		fingerprint := []CloudAsset{{Purpose: "source_video", SHA256: source.SHA256, SizeBytes: source.SizeBytes, ContentType: source.ContentType}}
		if err := validateCapabilityRequest(dramaAnalysis, input.Input, fingerprint); err != nil {
			return quote, err
		}
		now := time.Now().UTC()
		key := dramaCacheKey(dramaAnalysis, input.Input, fingerprint)
		choice, err := s.chooseDramaResult(tx, p.card.ID, key, now, true)
		if err != nil {
			return quote, err
		}
		if choice.active.ID == "" && choice.file.ID == "" {
			return quote, &fault{409, "DRAMA_SOURCE_UPLOAD_REQUIRED", "本次解析需要上传或复用原片"}
		}
		return saveDramaReuseQuote(tx, task, ep, input, choice, key, now)
	}
	if input.Capability != dramaAnalysis {
		if _, err := s.files.defaultStorage(tx); err != nil {
			return quote, err
		}
	}
	assets, err := s.files.readyInputs(tx, task.ID, p.card.ID, input.AssetIDs)
	if err != nil {
		return quote, err
	}
	if task.ConfigVersion == dramaMaterialConfig && (len(assets) != 1 ||
		!ep.matchesDramaSource(dramaSourceFingerprint{assets[0].SHA256, assets[0].SizeBytes, assets[0].ContentType})) {
		return quote, errDramaSourceMismatch
	}
	if err := validateJobAssets(input.Capability, ep.Fingerprint, assets); err != nil {
		return quote, err
	}
	if err := validateCapabilityRequest(input.Capability, input.Input, assets); err != nil {
		return quote, err
	}
	now := time.Now().UTC()
	choice, err := s.chooseDramaResult(tx, p.card.ID, dramaCacheKey(input.Capability, input.Input, assets), now, false)
	if err != nil {
		return quote, err
	}
	if choice.active.ID != "" || choice.file.ID != "" {
		return saveDramaReuseQuote(tx, task, ep, input, choice, "", now)
	}
	if input.Capability == dramaAnalysis {
		link, err := s.files.signedRead(tx, tx.Statement.Context, assets[0], time.Minute)
		if err != nil || assets[0].StorageBackend != "" || !validDramaSourceURL(link) {
			return quote, errDramaObjectStorage
		}
	}
	price, err := effectiveAIPrice(tx, input.Capability, now)
	if err != nil {
		return quote, err
	}
	budget, err := newAIBillingBudget(price, ep, input.Input, assets)
	if err != nil {
		return quote, err
	}
	if _, _, _, err := s.selectProvider(tx, input.Capability, aiRoutingRequest{
		budget: &budget, assets: assets, input: input.Input,
	}); err != nil {
		return quote, err
	}
	amount := budget.charge(budget.Limit)
	quote = AIQuote{ID: newID(), TaskID: task.ID, EpisodeID: ep.ID, LicenseID: p.card.ID, Capability: input.Capability,
		Meter: price.Meter, Billing: &budget, PriceID: price.ID, PriceVersion: price.Capability + "/" + price.Version,
		Unit: price.Unit, Amount: amount, Input: input.Input, AssetIDs: input.AssetIDs,
		InputDigest: aiRequestDigest(input.Input, input.AssetIDs), ExpiresAt: now.Add(10 * time.Minute)}
	return quote, tx.Create(&quote).Error
}

func saveDramaReuseQuote(tx *gorm.DB, task ProductionTask, ep ProductionEpisode, input quoteInput, choice dramaCacheChoice, lookupKey string, now time.Time) (AIQuote, error) {
	quote := AIQuote{ID: newID(), TaskID: task.ID, EpisodeID: ep.ID, LicenseID: task.LicenseID, Capability: dramaAnalysis,
		Unit: aiMoneyUnit, PriceVersion: "drama_analysis/cache", PriceID: uuid.Nil.String(), Input: input.Input, AssetIDs: input.AssetIDs,
		InputDigest: aiRequestDigest(input.Input, input.AssetIDs), ExpiresAt: now.Add(10 * time.Minute), DramaReuse: true, DramaLookupKey: lookupKey}
	if choice.active.ID != "" {
		quote.DramaJoinJobID = &choice.active.ID
	}
	return quote, tx.Create(&quote).Error
}

type aiRoutingRequest struct {
	budget   *AIBillingBudget
	assets   []CloudAsset
	input    json.RawMessage
	dispatch bool
}

func (s *Service) selectProvider(tx *gorm.DB, capability string, request aiRoutingRequest) (AIProvider, ProviderModel, AIModelCost, error) {
	policyQuery := tx
	if request.dispatch {
		policyQuery = lock(policyQuery)
	}
	policy, err := capabilityPolicy(policyQuery, capability)
	if err != nil {
		return AIProvider{}, ProviderModel{}, AIModelCost{}, err
	}
	manual := policy.ID != ""
	eligible := tx.Where("enabled = ?", true)
	if request.dispatch {
		eligible = lock(eligible)
	}
	if manual {
		ids := make([]string, 0, len(policy.Routes))
		for _, route := range policy.Routes {
			ids = append(ids, route.ProviderID)
		}
		eligible = eligible.Where("id IN ?", ids)
	}
	var providers []AIProvider
	if err := eligible.Order("id").Find(&providers).Error; err != nil {
		return AIProvider{}, ProviderModel{}, AIModelCost{}, err
	}
	var selected AIProvider
	var selectedModel ProviderModel
	var selectedCost AIModelCost
	var selectedLoad int64
	var available bool
	var incompatible error
	var openDesignReferences bool
	if capability == "video_generation" && request.budget != nil {
		var input openDesignVideoInput
		_ = json.Unmarshal(request.input, &input)
		openDesignReferences = len(request.assets) > 1 || len(input.ReferenceRoles) > 0
	}
	for _, provider := range providers {
		models := providerModelsFor(provider, capability)
		if len(models) == 0 || s.providerRoutingState(provider) != "ready" {
			continue
		}
		for _, model := range models {
			if manual && !slices.Contains(policy.Routes, routeForModel(provider, model)) {
				continue
			}
			if capability == dramaAnalysis && !acceptsDramaAnalysis(provider, model, request.input, request.assets) {
				continue
			}
			var cost AIModelCost
			if request.budget != nil {
				if resolvedExecutionAdapter(provider.Adapter, model) == volcArkImages {
					if _, err := parseArkImageInput(model.Model, request.input); err != nil {
						incompatible = err
						continue
					}
					if model.Model == arkSeedream55 && request.budget.Limit.InputImages != int64(len(request.assets)) {
						incompatible = &fault{409, "QUOTE_CHANGED", "方舟生图计价已更新，请重新报价"}
						continue
					}
				}
				if provider.Adapter == openDesign {
					if _, err := parseOpenDesignVideo(request.input, request.assets); err != nil {
						incompatible = err
						continue
					}
				} else if openDesignReferences {
					if incompatible == nil {
						incompatible = bad("多张参考图或指定参考图角色需要 OpenDesign MAGI-2 路线")
					}
					continue
				} else if provider.Adapter == argoLink {
					if _, err := newMagi2Request(request.input, request.assets); err != nil {
						incompatible = err
						continue
					}
				}
				if native, ok := nativeModelRoute(provider.Adapter, model); ok && !native.acceptsAssets(request.assets) {
					continue
				}
				available = true
				var ok bool
				cost, ok = s.modelCost(provider, model)
				if !ok || !request.budget.admits(cost) {
					continue
				}
			}
			var active int64
			if request.dispatch {
				queue := aiQueueKey{provider.ID, model.Capability, model.Model, model.Version}
				if err := queue.jobs(tx).Where("state IN ?", []string{"queued", "running", "canceling"}).Count(&active).Error; err != nil {
					return AIProvider{}, ProviderModel{}, AIModelCost{}, err
				}
			}
			if selected.ID == "" || betterAIRoute(provider, active, selected, selectedLoad, capability) ||
				(provider.ID == selected.ID && active == selectedLoad && request.budget != nil &&
					cost.compute(request.budget.Limit) < selectedCost.compute(request.budget.Limit)) {
				selected, selectedModel, selectedCost, selectedLoad = provider, model, cost, active
			}
		}
		if !request.dispatch && request.budget != nil && selected.ID != "" {
			break
		}
	}
	if selected.ID != "" {
		return selected, selectedModel, selectedCost, nil
	}
	if available {
		if manual {
			return AIProvider{}, ProviderModel{}, AIModelCost{}, &fault{503, "AI_BUDGET_UNAVAILABLE", "此能力手动指定的模型暂无符合成本条件的路线，请联系管理员检查配置"}
		}
		return AIProvider{}, ProviderModel{}, AIModelCost{}, &fault{503, "AI_BUDGET_UNAVAILABLE", "此能力暂无符合成本预算的模型"}
	}
	if incompatible != nil {
		return AIProvider{}, ProviderModel{}, AIModelCost{}, incompatible
	}
	if manual {
		return AIProvider{}, ProviderModel{}, AIModelCost{}, &fault{503, "PROVIDER_UNAVAILABLE", "此能力手动指定的供应商模型暂不可用，请联系管理员检查能力中心"}
	}
	return AIProvider{}, ProviderModel{}, AIModelCost{}, &fault{503, "PROVIDER_UNAVAILABLE", "此能力暂无可用模型"}
}

func betterAIRoute(candidate AIProvider, load int64, current AIProvider, currentLoad int64, capability string) bool {
	candidateLoad, selectedLoad := load*int64(current.Concurrency), currentLoad*int64(candidate.Concurrency)
	if candidateLoad != selectedLoad {
		return candidateLoad < selectedLoad
	}
	preferred, currentPreferred := preferredFor(candidate, capability), preferredFor(current, capability)
	if preferred != currentPreferred {
		return preferred
	}
	return candidate.Priority < current.Priority
}

func validateCapabilityRequest(capability string, raw json.RawMessage, assets []CloudAsset) error {
	switch capability {
	case dramaAnalysis:
		return validateDramaAnalysisInput(raw, assets)
	case "title", "synopsis", assetPolish:
		return validateArkQuote(capability, raw, assets)
	case "storyboard":
		if len(assets) == 0 {
			var input struct {
				Instruction string `json:"instruction"`
			}
			if json.Unmarshal(raw, &input) != nil || strings.TrimSpace(input.Instruction) == "" {
				return bad("分镜需要参考帧或明确的文本分析要求")
			}
		}
	case "poster", "image_effects", "image_generation":
		_, err := visualQuoteModel(ProviderModel{Capability: capability}, raw, assets)
		return err
	case "video_generation":
		var input openDesignVideoInput
		if json.Unmarshal(raw, &input) != nil || !boundedText(input.Prompt, 4000) || len(assets) > openDesignMaxImages ||
			slices.ContainsFunc(assets, func(asset CloudAsset) bool { return asset.Purpose != "reference_image" }) {
			return bad("请填写生成提示词，可附参考图，数量上限由生成路线决定")
		}
	}
	return nil
}

func standardAIInput(capability string, raw json.RawMessage) json.RawMessage {
	var input map[string]json.RawMessage
	_ = json.Unmarshal(raw, &input)
	keys := []string{"workflow"}
	switch capability {
	case "title":
		keys = []string{"original_title"}
	case "synopsis":
		keys = []string{"drama_name", "old_name", "instruction"}
	case assetPolish:
		keys = []string{"kind", "name", "description"}
	case "poster":
		keys = []string{"title", "synopsis", "aspect_ratio", "instruction"}
	case "image_effects":
		keys = []string{"template_id"}
	case "storyboard":
		keys = []string{"title", "episode", "timestamps", "instruction"}
	case dramaAnalysis:
		keys = []string{"provider", "script_format", "direct_result"}
	case "image_generation":
		keys = []string{"prompt", "aspect_ratio"}
	case "video_generation":
		keys = []string{"prompt", "duration_ms", "aspect_ratio", "generate_audio", "reference_roles"}
	}
	standard := make(map[string]json.RawMessage)
	for _, key := range keys {
		if value, ok := input[key]; ok {
			standard[key] = value
		}
	}
	if len(standard) == 0 {
		standard["workflow"] = json.RawMessage(`"production"`)
	}
	canonical, _ := json.Marshal(standard)
	return canonical
}

type createAIInput struct {
	QuoteID        string          `json:"quote_id"`
	AcceptedAmount *int64          `json:"accepted_amount"`
	Confirmed      bool            `json:"confirmed"`
	Input          json.RawMessage `json:"input"`
	AssetIDs       []string        `json:"asset_ids"`
}

// Marshal the public job view on both new mutations and replayed receipts.
type desktopAIJobReceipt AIJob

func (job desktopAIJobReceipt) MarshalJSON() ([]byte, error) {
	return json.Marshal(AIJob(job).desktopView())
}

func (s *Service) submitAI(c *gin.Context) {
	desktopMutation(s, c, "submit_ai", func(tx *gorm.DB, p principal, input createAIInput) (desktopAIJobReceipt, error) {
		job, err := s.submitCapability(tx, p, c.Param("id"), input)
		return desktopAIJobReceipt(job), err
	})
}

// submitCapability selects a compatible model and atomically reserves the quoted allowance.
func (s *Service) submitCapability(tx *gorm.DB, p principal, taskID string, input createAIInput) (AIJob, error) {
	var job AIJob
	p, err := requireActive(tx, p)
	if err != nil {
		return job, err
	}
	if !validID(input.QuoteID) {
		return job, bad("AI 作业需要有效报价和用户确认")
	}
	task, err := loadTask(tx, taskID, p.card.ID, true)
	if err != nil {
		return job, err
	}
	if task.DeviceID != p.device.ID || (task.State != "waiting" && task.State != "running") {
		return job, errConflict
	}
	confirmed := input.Confirmed && input.AcceptedAmount == nil && len(input.Input) == 0 && len(input.AssetIDs) == 0
	legacyConfirmed := task.Kind != "draft" && !input.Confirmed && input.AcceptedAmount != nil && validateAIInput(input.Input)
	if !confirmed && !legacyConfirmed {
		return job, bad("请确认服务端生成的报价")
	}
	var quote AIQuote
	if err := lock(tx).Where("id = ? AND task_id = ? AND license_id = ?", input.QuoteID, task.ID, p.card.ID).Take(&quote).Error; err != nil {
		return job, err
	}
	payload, assetIDs := input.Input, input.AssetIDs
	if confirmed {
		payload, assetIDs = quote.Input, quote.AssetIDs
	} else {
		payload = standardAIInput(quote.Capability, payload)
	}
	now := time.Now().UTC()
	if quote.Unit != aiMoneyUnit || quote.Billing == nil && !quote.DramaReuse || quote.JobID != nil || !now.Before(quote.ExpiresAt) || !validateAIInput(payload) || quote.InputDigest != aiRequestDigest(payload, assetIDs) ||
		(input.AcceptedAmount != nil && *input.AcceptedAmount != quote.Amount) {
		return job, &fault{409, "QUOTE_CHANGED", "报价已使用、已失效或与本次确认不符"}
	}
	var ep ProductionEpisode
	if err := tx.Where("id = ? AND task_id = ?", quote.EpisodeID, task.ID).Take(&ep).Error; err != nil {
		return job, err
	}
	if ep.State != "waiting" && ep.State != "running" {
		return job, errConflict
	}
	assets, err := s.files.readyInputs(tx, task.ID, p.card.ID, assetIDs)
	if err != nil {
		return job, err
	}
	var existing int64
	activeJobs := tx.Model(&AIJob{}).Where("episode_id = ? AND state NOT IN ?", ep.ID, []string{"failed", "canceled", "reconciling"})
	if task.Kind != "materials" {
		activeJobs = activeJobs.Where("capability = ?", quote.Capability)
	}
	if err := activeJobs.Count(&existing).Error; err != nil {
		return job, err
	}
	if existing != 0 {
		return job, &fault{409, "AI_ALREADY_EXISTS", "该分集已有同用途作业，请先查看原结果"}
	}
	cacheKey := dramaCacheKey(quote.Capability, payload, assets)
	if quote.DramaLookupKey != "" {
		if !confirmed || len(assets) != 0 {
			return job, errConflict
		}
		cacheKey = quote.DramaLookupKey
	}
	var choice dramaCacheChoice
	if cacheKey != "" && quote.DramaJoinJobID != nil {
		if err := tx.Where("id = ? AND license_id = ? AND drama_cache_key = ?", *quote.DramaJoinJobID, p.card.ID, cacheKey).
			Limit(1).Find(&choice.active).Error; err != nil {
			return job, err
		}
	}
	if choice.active.ID == "" {
		choice, err = s.chooseDramaResult(tx, p.card.ID, cacheKey, now, quote.DramaLookupKey != "")
		if err != nil {
			return job, err
		}
	}
	if choice.active.ID != "" && (choice.active.State == "queued" || choice.active.State == "running" || choice.active.State == "canceling") {
		if err := tx.Model(&quote).Update("job_id", choice.active.ID).Error; err != nil {
			return job, err
		}
		return choice.active, saveRevision(tx, &task, task.Revision, map[string]any{"state": "canceled"})
	}
	if choice.file.ID != "" {
		job = AIJob{ID: newID(), TaskID: task.ID, EpisodeID: ep.ID, LicenseID: p.card.ID, Capability: dramaAnalysis,
			ProviderID: uuid.Nil.String(), State: "queued", Unit: aiMoneyUnit, PriceID: quote.PriceID, PriceVersion: "drama_analysis/cache",
			Input: payload, AssetIDs: assetIDs, Revision: 1, DramaCacheKey: cacheKey}
		job, err = s.queueCachedDrama(tx, job, choice.file, now)
		if err != nil {
			return job, err
		}
		if err := tx.Model(&quote).Update("job_id", job.ID).Error; err != nil {
			return job, err
		}
		return job, refreshTask(tx, task)
	}
	if quote.DramaReuse {
		return job, &fault{409, "QUOTE_CHANGED", "剧情解析缓存已变化，请重新获取报价"}
	}
	provider, model, rate, err := s.selectProvider(tx, quote.Capability, aiRoutingRequest{
		budget: quote.Billing, assets: assets, input: payload, dispatch: true,
	})
	if err != nil {
		return job, err
	}
	file := CloudAsset{TaskID: &task.ID, LicenseID: &p.card.ID, Purpose: "ai_result", State: "reserved"}
	if quote.Capability == dramaAnalysis {
		if len(assets) != 1 || assets[0].StorageBackend != "" {
			return job, errDramaObjectStorage
		}
		// The archive uses the source's checked object-storage profile even if the default changes.
		file.StorageProfileID = assets[0].StorageProfileID
		file, err = createFileRecord(tx, file)
	} else {
		file, err = s.files.register(tx, file)
	}
	if err != nil {
		return job, err
	}
	revenue := quote.Amount
	cost := rate.compute(quote.Billing.Limit)
	job = AIJob{ID: newID(), TaskID: task.ID, EpisodeID: ep.ID, LicenseID: p.card.ID, ProviderID: provider.ID, ProviderRevision: provider.Revision,
		Capability: quote.Capability, Model: model.Model, ModelVersion: model.Version, Adapter: provider.Adapter,
		ExecutionAdapter: resolvedExecutionAdapter(provider.Adapter, model), State: "queued", Unit: quote.Unit,
		Amount: quote.Amount, PriceID: quote.PriceID, PriceVersion: quote.PriceVersion, Input: payload, AssetIDs: assetIDs, Revision: 1, ResultFileID: &file.ID,
		Billing: quote.Billing, CostRate: &rate, EstimatedCostMicros: &cost, EstimatedRevenueMicros: &revenue,
		DramaCacheKey: cacheKey, DramaRefresh: choice.refresh}
	if err := moveJobQuota(tx, &job, "reserve"); err != nil {
		return job, err
	}
	if err := tx.Create(&job).Error; err != nil {
		return job, err
	}
	attempt := AIAttempt{ID: newID(), JobID: job.ID, Number: 1, State: "queued", NextCheck: now, Deadline: now.Add(time.Duration(provider.TimeoutSeconds) * time.Second)}
	if err := tx.Create(&attempt).Error; err != nil {
		return job, err
	}
	if err := tx.Model(&quote).Update("job_id", job.ID).Error; err != nil {
		return job, err
	}
	return job, refreshTask(tx, task)
}

func moveJobQuota(tx *gorm.DB, job *AIJob, kind string) error {
	if job.Amount == 0 {
		return nil
	}
	var wallet LicenseWallet
	if job.Unit == aiMoneyUnit && kind == "reserve" {
		var err error
		wallet, err = aiWallet(tx, job.LicenseID)
		if err != nil {
			return err
		}
	} else if err := lock(tx).Where("license_id = ? AND unit = ?", job.LicenseID, job.Unit).Take(&wallet).Error; err != nil {
		return err
	}
	entry := LicenseLedgerEntry{ID: newID(), WalletID: wallet.ID, LicenseID: job.LicenseID, Unit: job.Unit, Kind: kind,
		TaskID: &job.TaskID, SubtaskID: &job.EpisodeID, SourceID: job.ID, PlanVersion: job.PriceVersion}
	switch kind {
	case "reserve":
		if job.Unit == aiMoneyUnit {
			if err := reserveAIBalance(tx, wallet, *job, time.Now().UTC()); err != nil {
				return err
			}
			entry.AvailableDelta, entry.ReservedDelta = -job.Amount, job.Amount
			job.ReservationID = &entry.ID
			break
		}
		var available int64
		if err := tx.Model(&LicenseLedgerEntry{}).Where("wallet_id = ?", wallet.ID).Select("COALESCE(SUM(available_delta), 0)").Scan(&available).Error; err != nil {
			return err
		}
		if available < job.Amount {
			return &fault{409, "INSUFFICIENT_QUOTA", "可用余额不足"}
		}
		entry.AvailableDelta, entry.ReservedDelta = -job.Amount, job.Amount
		job.ReservationID = &entry.ID
	case "settle":
		if job.SettledAmount == nil || *job.SettledAmount < 0 || *job.SettledAmount > job.Amount {
			return bad("结算量超过作业预占")
		}
		entry.ReservedDelta, entry.ConsumedDelta = -job.Amount, *job.SettledAmount
		entry.AvailableDelta = job.Amount - entry.ConsumedDelta
	case "release":
		entry.ReservedDelta, entry.AvailableDelta = -job.Amount, job.Amount
	}
	if job.Unit == aiMoneyUnit && kind != "reserve" {
		if err := finishAIBalance(tx, wallet, *job, entry.ConsumedDelta, false, time.Now().UTC()); err != nil {
			return err
		}
	}
	return tx.Create(&entry).Error
}

type jobDetails struct {
	AIJob
	CachedResult     bool         `json:"cached_result,omitempty"`
	Attempts         []AIAttempt  `json:"attempts"`
	ReconciliationID *string      `json:"case_id,omitempty"`
	Files            []CloudAsset `json:"files,omitempty"`
	InputFileBytes   int64        `json:"input_file_bytes,omitempty"`
}

func (s *Service) jobDetail(tx *gorm.DB, job AIJob) (jobDetails, error) {
	result := jobDetails{AIJob: job, CachedResult: job.DramaCacheReadyAt != nil}
	if job.ResultFileID != nil && job.State == "succeeded" {
		file, err := s.files.get(tx, *job.ResultFileID)
		if err != nil {
			return result, err
		}
		result.ArtifactSHA256, result.ArtifactBytes = file.SHA256, file.SizeBytes
	}
	if err := tx.Where("job_id = ?", job.ID).Order("number DESC").Find(&result.Attempts).Error; err != nil {
		return result, err
	}
	var dispute ReconciliationCase
	q := tx.Select("id").Where("job_id = ?", job.ID).Limit(1).Find(&dispute)
	if q.RowsAffected == 1 {
		result.ReconciliationID = &dispute.ID
	}
	return result, q.Error
}

func (s *Service) adminAIJob(c *gin.Context) {
	db := s.db.WithContext(c.Request.Context())
	job, err := findRecord[AIJob](db, c)
	if err != nil {
		fail(c, err)
		return
	}
	result, err := s.jobDetail(db, job)
	if err == nil && job.Capability == dramaAnalysis {
		ids := append([]string(nil), job.AssetIDs...)
		if job.ResultFileID != nil {
			ids = append(ids, *job.ResultFileID)
		}
		err = db.Where("id IN ? AND task_id = ? AND license_id = ?", ids, job.TaskID, job.LicenseID).
			Order("created_at, id").Find(&result.Files).Error
		for _, item := range result.Files {
			if item.Purpose == "source_video" && item.State == "ready" {
				result.InputFileBytes += item.SizeBytes
			}
		}
	}
	result.AIJob = result.AIJob.withCostEvidence()
	complete(c, result, err)
}

func (s *Service) desktopAIJob(c *gin.Context) {
	var result jobDetails
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		job, err := findRecord[AIJob](tx.Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return err
		}
		result, err = s.jobDetail(tx, job)
		result.AIJob = result.AIJob.desktopView()
		for i := range result.Attempts {
			result.Attempts[i].ProviderJobID = ""
			result.Attempts[i].ProviderDiagnostic = ""
			result.Attempts[i].ProviderHTTPStatus = 0
		}
		return err
	})
	complete(c, result, err)
}

func (s *Service) desktopAIJobStatuses(c *gin.Context) {
	var input struct {
		IDs []string `json:"job_ids"`
	}
	if !body(c, &input) {
		return
	}
	if len(input.IDs) == 0 || len(input.IDs) > 50 || slices.ContainsFunc(input.IDs, func(id string) bool { return !validID(id) }) {
		fail(c, bad("每次可查询 1 至 50 个有效的 AI 作业编号"))
		return
	}
	type jobStatus struct {
		JobID         string     `json:"job_id"`
		State         string     `json:"state"`
		Unit          string     `json:"unit"`
		SettledAmount *int64     `json:"settled_amount,omitempty"`
		LastError     *string    `json:"last_error,omitempty"`
		NextCheck     *time.Time `json:"next_check_at,omitempty"`
		ProviderState *string    `json:"provider_state,omitempty"`
		CachedResult  bool       `json:"cached_result,omitempty"`
	}
	items := []jobStatus{}
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		jobTable := tx.NamingStrategy.TableName("AIJob")
		attemptTable := tx.NamingStrategy.TableName("AIAttempt")
		return tx.Table(jobTable+" AS j").Select(`j.id AS job_id, j.state, j.unit, j.settled_amount, a.last_error, a.next_check,
			a.provider_state, (j.drama_cache_ready_at IS NOT NULL) AS cached_result`).
			Joins("LEFT JOIN "+attemptTable+" AS a ON a.job_id = j.id AND a.number = (SELECT MAX(n.number) FROM "+attemptTable+" AS n WHERE n.job_id = j.id)").
			Where("j.license_id = ? AND j.id IN ?", p.card.ID, input.IDs).Scan(&items).Error
	})
	complete(c, items, err)
}

func (s *Service) cancelAIJob(tx *gorm.DB, job AIJob) error {
	if job.State == "canceling" {
		return nil
	}
	if job.State != "queued" && job.State != "running" {
		return errConflict
	}
	// A running attempt may already have reached the provider.
	state := "canceling"
	if job.State == "queued" {
		state = "canceled"
		if err := moveJobQuota(tx, &job, "release"); err != nil {
			return err
		}
		if err := tx.Model(&AIAttempt{}).Where("job_id = ? AND state = ?", job.ID, "queued").Update("state", state).Error; err != nil {
			return err
		}
		if err := s.files.cancelResult(tx, job.ResultFileID); err != nil {
			return err
		}
	}
	updates := map[string]any{"state": state}
	if state == "canceled" && job.Billing != nil {
		zero := int64(0)
		job.applyAISettlement(aiSettlement{cost: &zero, costSource: "not_submitted"}, false)
		updates = job.financeUpdates()
		updates["state"] = state
	}
	return saveRevision(tx, &job, job.Revision, updates)
}

func (s *Service) desktopCancelAI(c *gin.Context) {
	desktopMutation(s, c, "cancel_ai", func(tx *gorm.DB, p principal, input stateInput) (desktopAIJobReceipt, error) {
		job, err := findRecord[AIJob](tx.Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return desktopAIJobReceipt{}, err
		}
		task, err := loadTask(tx, job.TaskID, p.card.ID, true)
		if err != nil {
			return desktopAIJobReceipt{}, err
		}
		job, err = findRecord[AIJob](tx, c)
		if err != nil {
			return desktopAIJobReceipt{}, err
		}
		if job.Revision != input.Revision {
			return desktopAIJobReceipt{}, errConflict
		}
		if err := s.cancelAIJob(tx, job); err != nil {
			return desktopAIJobReceipt{}, err
		}
		if err := refreshTask(tx, task); err != nil {
			return desktopAIJobReceipt{}, err
		}
		job, err = findRecord[AIJob](tx, c)
		return desktopAIJobReceipt(job), err
	})
}

func (s *Service) desktopResumeAIObservation(c *gin.Context) {
	desktopMutation(s, c, "resume_ai_observation", func(tx *gorm.DB, p principal, _ struct{}) (gin.H, error) {
		job, err := findRecord[AIJob](tx.Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return nil, err
		}
		task, err := loadTask(tx, job.TaskID, p.card.ID, true)
		if err != nil {
			return nil, err
		}
		if task.DeviceID != p.device.ID {
			return nil, errNotFound
		}
		job, err = findRecord[AIJob](tx.Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return nil, err
		}
		if job.State == "running" || job.State == "succeeded" {
			return gin.H{"state": job.State}, nil
		}
		if job.State != "reconciling" {
			return nil, errConflict
		}
		var attempt AIAttempt
		if err := tx.Where("job_id = ?", job.ID).Order("number DESC").Take(&attempt).Error; err != nil {
			return nil, err
		}
		switch attempt.LastError {
		case "provider_status_unknown", "provider_unreachable", "provider_http_error", "invalid_provider_response",
			"configuration_missing", "artifact_transfer_failed", "output_storage_unavailable":
		default:
			return nil, &fault{409, "AI_REQUIRES_RECONCILIATION", "该作业需要核对供应商状态或费用"}
		}
		if !artifactReference.MatchString(attempt.ProviderJobID) {
			return nil, &fault{409, "AI_RECEIPT_MISSING", "供应商受理状态不确定，请核对原作业"}
		}
		now := time.Now().UTC()
		// Give this existing receipt one observation. A positive heartbeat then
		// renews its window and the worker continues monitoring without a new submit.
		if err := tx.Model(&attempt).Updates(map[string]any{"state": "running", "next_check": now, "deadline": now, "poll_count": 0}).Error; err != nil {
			return nil, err
		}
		if err := saveRevision(tx, &job, job.Revision, map[string]any{"state": "running"}); err != nil {
			return nil, err
		}
		return gin.H{"state": "running"}, refreshTask(tx, task)
	})
}
