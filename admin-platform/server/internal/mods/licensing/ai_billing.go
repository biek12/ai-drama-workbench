package licensing

import (
	"encoding/json"
	"slices"

	"gorm.io/gorm"
)

const (
	aiRequestMeter  = "request"
	aiTokenMeter    = "tokens"
	aiDurationMeter = "duration"
	aiReceiptMeter  = "receipt"
	aiCurrency      = "CNY"
	aiMeterBlock    = int64(1000)
	aiMaxRate       = int64(1000000000)
	aiMaxCost       = int64(1000000000000)
	aiMaxDuration   = int64(24 * 60 * 60 * 1000)
	aiMaxVideo      = int64(120000)
	aiOutputTokens  = int64(512)
)

type AIUsage struct {
	DurationMS        int64 `json:"duration_ms,omitempty"`
	InputTokens       int64 `json:"input_tokens,omitempty"`
	OutputTokens      int64 `json:"output_tokens,omitempty"`
	CachedInputTokens int64 `json:"cached_input_tokens,omitempty"`
	InputImages       int64 `json:"input_images,omitempty"`
}

type AIBillingBudget struct {
	Meter       string
	PriceMicros int64
	Limit       AIUsage
}

type AIModelCost struct {
	ProviderModel
	Meter                string `json:"meter"`
	RateMicros           int64  `json:"rate_micros"`
	InputImageRateMicros int64  `json:"input_image_rate_micros,omitempty"`
	OutputRateMicros     int64  `json:"output_rate_micros,omitempty"`
	CachedRateMicros     int64  `json:"cached_rate_micros,omitempty"`
	MaximumCostMicros    int64  `json:"maximum_cost_micros,omitempty"`
	BlockedReason        string `json:"blocked_reason,omitempty"`
	RateUnit             string `json:"rate_unit,omitempty"`
	SourceURL            string `json:"source_url,omitempty"`
}

func (c *AIModelCost) clearManagedFields() {
	c.BlockedReason, c.RateUnit, c.SourceURL, c.CachedRateMicros = "", "", "", 0
	c.InputImageRateMicros = 0
}

func defaultAIMeter(capability string) string {
	switch capability {
	case "erase", "video_generation", dramaAnalysis:
		return aiDurationMeter
	default:
		return aiRequestMeter
	}
}

func validAIMeter(capability, meter string) bool {
	if meter == defaultAIMeter(capability) {
		return true
	}
	switch meter {
	case aiTokenMeter:
		return capability == "title" || capability == "synopsis" || capability == assetPolish
	case aiDurationMeter:
		return capability == "speech_to_text" || capability == "vocal_separation" || capability == "subtitle_detect"
	}
	return false
}

func (p AIPriceVersion) validBilling() bool {
	return p.Unit == aiMoneyUnit && p.PriceMicros != nil && *p.PriceMicros >= 0 && *p.PriceMicros <= aiMaxRate &&
		validAIMeter(p.Capability, p.Meter)
}

func newAIBillingBudget(price AIPriceVersion, episode ProductionEpisode, raw json.RawMessage, assets []CloudAsset) (AIBillingBudget, error) {
	budget := AIBillingBudget{Meter: price.Meter, PriceMicros: *price.PriceMicros}
	switch price.Capability {
	case "erase", "subtitle_detect":
		budget.Limit.DurationMS = episode.DurationMS
	case dramaAnalysis:
		// Format and video stream duration may differ by a fraction of a second.
		if episode.DurationMS <= 0 || episode.DurationMS > maxDramaDurationMS {
			return budget, bad("剧情解析单集原片最长 120 分钟")
		}
		budget.Limit.DurationMS = min(episode.DurationMS+1000, maxDramaDurationMS)
	case "speech_to_text", "vocal_separation":
		// Allow for encoder padding when the desktop extracts an audio track.
		budget.Limit.DurationMS = min(episode.DurationMS+500, aiMaxDuration)
	case "video_generation":
		var input struct {
			DurationMS int64 `json:"duration_ms"`
		}
		if json.Unmarshal(raw, &input) != nil || input.DurationMS <= 0 || input.DurationMS > aiMaxVideo {
			return budget, bad("视频生成需要指定 1 至 120000 毫秒的时长上限")
		}
		budget.Limit.DurationMS = input.DurationMS
	case "title", "synopsis", assetPolish:
		// Bound prompt bytes, JSON escaping, system instructions and completion separately.
		size := int64(len(raw))
		for _, asset := range assets {
			if asset.Purpose == "source_text" {
				size += asset.SizeBytes
			}
		}
		budget.Limit.InputTokens = size*6 + 4096
		budget.Limit.OutputTokens = arkOutputTokens(price.Capability)
	case "storyboard":
		budget.Limit.InputTokens = int64(len(raw))*6 + 4096 + int64(len(assets))*arkStoryboardImageTokens
		budget.Limit.OutputTokens = arkOutputTokens(price.Capability)
	case "image_generation":
		budget.Limit.InputImages = int64(len(assets))
	}
	return budget, nil
}

func billingBlocks(units int64) int64 { return (units + aiMeterBlock - 1) / aiMeterBlock }

func (b AIBillingBudget) charge(usage AIUsage) int64 {
	switch b.Meter {
	case aiDurationMeter:
		return billingBlocks(b.PriceMicros * max(usage.DurationMS, aiMeterBlock))
	case aiTokenMeter:
		return billingBlocks(b.PriceMicros * (usage.InputTokens + usage.OutputTokens))
	default:
		return b.PriceMicros
	}
}

func providerCostModels(provider AIProvider) []ProviderModel {
	if provider.ExplicitModels {
		return provider.Models
	}
	models := append([]ProviderModel(nil), provider.Models...)
	if provider.Adapter == volcMediaKit && !provider.ExplicitCapabilities {
		if speech, ok := providerModelFor(provider, "speech_to_text"); ok {
			if !slices.Contains(models, speech) {
				models = append(models, speech)
			}
		}
	}
	for _, model := range models {
		if model.Capability == "poster" && (unifiedVolcProvider(provider.Adapter) || provider.Adapter == volcVisual) {
			routes := providerModelsFor(provider, "poster")
			if len(routes) > 1 && !slices.Contains(models, routes[1]) {
				models = append(models, routes[1])
			}
			break
		}
	}
	return models
}

func validAIModelCosts(provider AIProvider, costs []AIModelCost) bool {
	if len(costs) > 20 {
		return false
	}
	allowed := make(map[ProviderModel]bool)
	for _, model := range providerCostModels(provider) {
		allowed[model.identity()] = true
	}
	for _, cost := range costs {
		if !allowed[cost.ProviderModel.identity()] || cost.RateMicros < 0 || cost.RateMicros > aiMaxRate ||
			cost.OutputRateMicros < 0 || cost.OutputRateMicros > aiMaxRate ||
			cost.MaximumCostMicros < 0 || cost.MaximumCostMicros > aiMaxCost ||
			(provider.Adapter == argoLink || provider.Adapter == openDesign) && (cost.Meter != aiDurationMeter || cost.RateMicros == 0) {
			return false
		}
		delete(allowed, cost.ProviderModel.identity())
		switch cost.Meter {
		case aiRequestMeter:
			if cost.OutputRateMicros != 0 || cost.MaximumCostMicros != 0 {
				return false
			}
		case aiDurationMeter, aiTokenMeter:
			if !validAIMeter(cost.Capability, cost.Meter) || cost.MaximumCostMicros != 0 ||
				cost.Meter == aiDurationMeter && cost.OutputRateMicros != 0 {
				return false
			}
		case aiReceiptMeter:
			if nativeAdapter(provider.Adapter) || cost.RateMicros != 0 || cost.OutputRateMicros != 0 {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func (c AIModelCost) compute(usage AIUsage) int64 {
	switch c.Meter {
	case aiTokenMeter:
		discount := int64(0)
		if c.CachedRateMicros > 0 {
			discount = (c.RateMicros - c.CachedRateMicros) * usage.CachedInputTokens
		}
		return billingBlocks(c.RateMicros*usage.InputTokens + c.OutputRateMicros*usage.OutputTokens - discount)
	case aiDurationMeter:
		unit := c.rateDurationMS()
		return (c.RateMicros*usage.DurationMS + unit - 1) / unit
	case aiReceiptMeter:
		return c.MaximumCostMicros
	default:
		return c.RateMicros + c.InputImageRateMicros*usage.InputImages
	}
}

func (c AIModelCost) rateDurationMS() int64 {
	switch c.RateUnit {
	case "minute":
		return 60000
	case "hour":
		return 3600000
	default:
		return 1000
	}
}

func profitableAI(revenue, cost int64) bool {
	return revenue > cost || revenue == 0 && cost == 0
}

func (b AIBillingBudget) admits(cost AIModelCost) bool {
	if cost.BlockedReason != "" {
		return false
	}
	maxCost := cost.compute(b.Limit)
	if maxCost > aiMaxCost {
		return false
	}
	// Prove the rate is profitable across all accepted quantities. Fixed or
	// differently metered costs must fit the smallest possible retail charge.
	price, costCeiling := b.PriceMicros, maxCost
	if b.Meter == cost.Meter && b.Meter != aiRequestMeter {
		costCeiling = max(cost.RateMicros, cost.OutputRateMicros)
		if cost.Meter == aiDurationMeter {
			unit := cost.rateDurationMS()
			costCeiling = (cost.RateMicros*1000 + unit - 1) / unit
		}
	} else if b.Meter == aiTokenMeter {
		price = billingBlocks(price)
	}
	return profitableAI(price, costCeiling)
}

func (b AIBillingBudget) validUsage(usage AIUsage, meter string) bool {
	if usage.DurationMS < 0 || usage.InputTokens < 0 || usage.OutputTokens < 0 ||
		usage.CachedInputTokens < 0 || usage.CachedInputTokens > usage.InputTokens ||
		usage.DurationMS > b.Limit.DurationMS || usage.InputTokens > b.Limit.InputTokens ||
		usage.OutputTokens > b.Limit.OutputTokens || usage.InputImages < 0 || usage.InputImages > b.Limit.InputImages {
		return false
	}
	return (meter != aiDurationMeter || usage.DurationMS > 0) &&
		(meter != aiTokenMeter || usage.InputTokens > 0)
}

func (j *AIJob) updateMargin() {
	j.MarginMicros = nil
	if j.RevenueMicros != nil && j.hasActualCost() {
		margin := *j.RevenueMicros - *j.CostMicros
		j.MarginMicros = &margin
	}
}

const actualAICostSQL = "(cost_micros IS NOT NULL AND COALESCE(cost_source, '') IN ('receipt', 'invoice', 'not_submitted'))"

func (j AIJob) hasActualCost() bool {
	return j.CostMicros != nil && (j.CostSource == "receipt" || j.CostSource == "invoice" || j.CostSource == "not_submitted")
}

func (j AIJob) withCostEvidence() AIJob {
	if j.CostSource == "tariff" && j.UsageCostMicros == nil {
		j.UsageCostMicros = j.CostMicros
	}
	if !j.hasActualCost() {
		j.CostMicros, j.MarginMicros, j.CostSource = nil, nil, ""
	}
	return j
}

type aiSettlement struct {
	usage      *AIUsage
	usageCost  *int64
	cost       *int64
	costSource string
	amount     int64
	diagnostic string
}

func measureAIResult(job AIJob, reply providerReply) aiSettlement {
	var result aiSettlement
	if job.Billing == nil || job.CostRate == nil {
		return result
	}
	budget, rate := *job.Billing, *job.CostRate
	success := reply.State == "succeeded"
	var usage AIUsage
	if reply.Usage != nil {
		usage = *reply.Usage
	}
	if usage.DurationMS == 0 {
		usage.DurationMS = reply.DurationMS
	}
	if usage.DurationMS == 0 && job.Capability != "erase" && job.Capability != "video_generation" {
		usage.DurationMS = job.InputDurationMS
	}
	if usage != (AIUsage{}) {
		result.usage = &usage
	}

	if (success || rate.Meter == aiTokenMeter && usage.InputTokens > 0) &&
		rate.Meter != aiReceiptMeter && budget.validUsage(usage, rate.Meter) {
		cost := rate.compute(usage)
		result.usageCost = &cost
	}

	switch {
	case job.CostSource == "invoice":
		result.cost, result.costSource = job.CostMicros, job.CostSource
	case reply.notSubmitted:
		zero := int64(0)
		result.cost, result.costSource = &zero, "not_submitted"
	case reply.CostMicros != nil || reply.CostMinor != nil:
		if reply.Currency != aiCurrency || reply.CostMinor != nil && (*reply.CostMinor < 0 || *reply.CostMinor > aiMaxCost/10000) ||
			reply.CostMicros != nil && (*reply.CostMicros < 0 || *reply.CostMicros > aiMaxCost) ||
			reply.CostMicros != nil && reply.CostMinor != nil && *reply.CostMicros != *reply.CostMinor*10000 {
			result.diagnostic = "provider_cost_invalid"
			return result
		}
		result.cost = reply.CostMicros
		if result.cost == nil {
			cost := *reply.CostMinor * 10000
			result.cost = &cost
		}
		result.costSource = "receipt"
	case job.hasActualCost():
		result.cost, result.costSource = job.CostMicros, job.CostSource
	case result.usageCost != nil:
		result.cost, result.costSource = result.usageCost, "tariff"
	}
	if !success {
		return result
	}
	if !budget.validUsage(usage, budget.Meter) || !budget.validUsage(usage, rate.Meter) {
		result.diagnostic = "metering_mismatch"
		return result
	}
	if result.cost == nil {
		result.diagnostic = "provider_cost_missing"
		return result
	}
	result.amount = budget.charge(usage)
	if *result.cost > result.amount ||
		result.costSource != "invoice" && *result.cost > rate.compute(budget.Limit) {
		result.diagnostic = "provider_budget_exceeded"
	}
	return result
}

func (j *AIJob) applyAISettlement(settlement aiSettlement, successful bool) {
	if j.Billing == nil {
		return
	}
	j.recordAIUsage(settlement)
	revenue := settlement.amount
	if !successful {
		revenue = 0
	}
	j.RevenueMicros = &revenue
	j.updateMargin()
}

func (j *AIJob) recordAIUsage(settlement aiSettlement) bool {
	changed := false
	if settlement.usage != nil && (j.Usage == nil || *j.Usage != *settlement.usage) {
		j.Usage, changed = settlement.usage, true
	}
	if settlement.usageCost != nil && (j.UsageCostMicros == nil || *j.UsageCostMicros != *settlement.usageCost) {
		j.UsageCostMicros, changed = settlement.usageCost, true
	}
	if j.CostSource == "tariff" {
		*j, changed = j.withCostEvidence(), true
	}
	if settlement.cost != nil && settlement.costSource != "tariff" && j.CostSource != "invoice" &&
		(j.CostMicros == nil || *j.CostMicros != *settlement.cost || j.CostSource != settlement.costSource) {
		j.CostMicros, j.CostSource, j.Currency, changed = settlement.cost, settlement.costSource, aiCurrency, true
	}
	return changed
}

func (s *Service) unchangedCostRate(j AIJob, provider AIProvider) bool {
	model := ProviderModel{Capability: j.Capability, Model: j.Model, Version: j.ModelVersion, ExecutionAdapter: j.ExecutionAdapter}
	rate, ok := s.modelCost(provider, model)
	return ok && j.CostRate != nil && rate == *j.CostRate
}

func blockAIModelCost(tx *gorm.DB, job AIJob, reason string) error {
	var provider AIProvider
	if err := lock(tx).Where("id = ?", job.ProviderID).Take(&provider).Error; err != nil {
		return err
	}
	for i, cost := range provider.ModelCosts {
		if cost == *job.CostRate || job.CostRate.SourceURL != "" && cost.ProviderModel.identity() == job.CostRate.ProviderModel.identity() {
			provider.ModelCosts[i].BlockedReason = reason
			provider.Revision++
			return tx.Save(&provider).Error
		}
	}
	if job.CostRate.SourceURL != "" && slices.ContainsFunc(providerCostModels(provider), func(model ProviderModel) bool {
		return model.identity() == job.CostRate.ProviderModel.identity()
	}) {
		cost := *job.CostRate
		cost.BlockedReason = reason
		provider.ModelCosts = append(provider.ModelCosts, cost)
		provider.Revision++
		return tx.Save(&provider).Error
	}
	return nil
}

func (j AIJob) financeUpdates() map[string]any {
	return map[string]any{"revenue_micros": j.RevenueMicros, "cost_micros": j.CostMicros,
		"usage_cost_micros": j.UsageCostMicros, "margin_micros": j.MarginMicros, "cost_source": j.CostSource, "currency": j.Currency}
}

type aiFinancialTotals struct {
	EstimatedRevenueMicros int64 `json:"estimated_revenue_micros"`
	EstimatedCostMicros    int64 `json:"estimated_cost_micros"`
	UsageCostMicros        int64 `json:"usage_cost_micros"`
	RevenueMicros          int64 `json:"revenue_micros"`
	CostMicros             int64 `json:"cost_micros"`
	MarginMicros           int64 `json:"margin_micros"`
	Confirmed              int64 `json:"confirmed"`
	Pending                int64 `json:"pending"`
}

func aiFinanceTotals(query *gorm.DB) (aiFinancialTotals, error) {
	var totals aiFinancialTotals
	err := query.Select(`COALESCE(SUM(estimated_revenue_micros), 0) AS estimated_revenue_micros,
		COALESCE(SUM(estimated_cost_micros), 0) AS estimated_cost_micros,
		COALESCE(SUM(revenue_micros), 0) AS revenue_micros,
		COALESCE(SUM(COALESCE(usage_cost_micros, CASE WHEN cost_source = 'tariff' THEN cost_micros END)), 0) AS usage_cost_micros,
		COALESCE(SUM(CASE WHEN ` + actualAICostSQL + ` THEN cost_micros END), 0) AS cost_micros,
		COALESCE(SUM(CASE WHEN ` + actualAICostSQL + ` THEN margin_micros END), 0) AS margin_micros,
		COALESCE(SUM(CASE WHEN ` + actualAICostSQL + ` THEN 1 ELSE 0 END), 0) AS confirmed,
		COALESCE(SUM(CASE WHEN estimated_cost_micros IS NOT NULL AND NOT ` + actualAICostSQL + `
			THEN 1 ELSE 0 END), 0) AS pending`).Scan(&totals).Error
	return totals, err
}

func (j AIJob) desktopView() AIJob {
	j.ProviderID, j.Model, j.ModelVersion, j.Currency, j.CostSource = "", "", "", "", ""
	j.ProviderRevision = 0
	j.ExecutionAdapter = ""
	j.CostMinor, j.EstimatedCostMicros, j.EstimatedRevenueMicros, j.RevenueMicros, j.CostMicros, j.MarginMicros = nil, nil, nil, nil, nil, nil
	j.UsageCostMicros = nil
	return j
}
