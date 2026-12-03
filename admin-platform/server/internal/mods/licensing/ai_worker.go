package licensing

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go/aws/awserr"
	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"
)

var adapterName = regexp.MustCompile("^[A-Z][A-Z0-9_]{0,39}$")
var secretName = regexp.MustCompile("^GINADMIN_AI_[A-Z0-9_]{1,60}_TOKEN$")

func (s *Service) adapterSettings(provider AIProvider) (*url.URL, string, bool) {
	if nativeAdapter(provider.Adapter) {
		u, _, ok := s.nativeSettings(provider)
		return u, "", ok
	}
	if provider.Endpoint != "" {
		u, ok := connectionURL(provider.Endpoint)
		var token string
		if !ok || s.openConnection("ai-provider", provider.ID, provider.SealedToken, &token) != nil {
			return nil, "", false
		}
		return u, token, token != ""
	}
	if !adapterName.MatchString(provider.Adapter) || !secretName.MatchString(provider.SecretRef) {
		return nil, "", false
	}
	u, err := url.Parse(os.Getenv("GINADMIN_AI_" + provider.Adapter + "_URL"))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, "", false
	}
	token := os.Getenv(provider.SecretRef)
	return u, token, token != ""
}

type providerReply struct {
	directDrama     *dramaDownloadReceipt
	providerState   *string  // Allowlisted status from a confirmed drama task lookup.
	State           string   `json:"state"`
	ProviderJobID   string   `json:"provider_job_id"`
	ArtifactRef     string   `json:"artifact_ref"`
	SHA256          string   `json:"sha256"`
	SizeBytes       int64    `json:"size_bytes"`
	CostMinor       *int64   `json:"cost_minor"`
	Currency        string   `json:"currency"`
	DurationMS      int64    `json:"duration_ms"`
	Usage           *AIUsage `json:"usage"`
	CostMicros      *int64   `json:"cost_micros"`
	retrySubmission bool
	rejection       string
	notSubmitted    bool
	httpStatus      int
	diagnostic      string
}

func (s *Service) callAdapter(ctx context.Context, provider AIProvider, route string, payload any) (providerReply, string) {
	var result providerReply
	u, token, ok := s.adapterSettings(provider)
	if !ok {
		return result, "configuration_missing"
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return result, "invalid_input"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.JoinPath(route).String(), bytes.NewReader(raw))
	if err != nil {
		return result, "configuration_invalid"
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	client := s.providerHTTP
	if provider.Endpoint != "" {
		client = s.externalHTTP
	}
	reply, err := client.Do(req)
	if err != nil {
		return result, "provider_unreachable"
	}
	defer reply.Body.Close()
	if reply.StatusCode != http.StatusOK {
		return result, "provider_http_error"
	}
	raw, err = io.ReadAll(io.LimitReader(reply.Body, 16385))
	if err != nil || len(raw) > 16384 || json.Unmarshal(raw, &result) != nil {
		return providerReply{}, "invalid_provider_response"
	}
	return result, ""
}

type providerInput struct {
	stateInput
	Name             string          `json:"name"`
	Adapter          string          `json:"adapter"`
	SecretRef        string          `json:"secret_ref"`
	Endpoint         string          `json:"endpoint"`
	Token            string          `json:"token"`
	Region           string          `json:"region"`
	EraseMode        string          `json:"erase_mode"`
	AppKey           string          `json:"app_key"`
	AccessKey        string          `json:"access_key"`
	SecretKey        string          `json:"secret_key"`
	BillingAccessKey string          `json:"billing_access_key"`
	BillingSecretKey string          `json:"billing_secret_key"`
	Models           []ProviderModel `json:"models"`
	ModelCosts       []AIModelCost   `json:"model_costs,omitempty"`
	Capabilities     []string        `json:"capabilities"`
	Priority         int             `json:"priority"`
	Concurrency      int             `json:"concurrency"`
	TimeoutSeconds   int             `json:"timeout_seconds"`
}

func (p providerInput) validate() error {
	if !boundedText(p.Name, 80) || !adapterName.MatchString(p.Adapter) {
		return bad("请填写供应商名称并选择有效的服务商")
	}
	if p.Priority < 0 || p.Priority > 10000 || p.Concurrency < 1 || p.Concurrency > 100 || p.TimeoutSeconds < 30 || p.TimeoutSeconds > 86400 {
		return bad("优先级须为 0 至 10000，并发须为 1 至 100，超时须为 30 至 86400 秒")
	}
	if nativeAdapter(p.Adapter) {
		return nil
	}
	return validateExternalModels(p.Models)
}

func validateExternalModels(models []ProviderModel) error {
	if len(models) == 0 || len(models) > 20 {
		return bad("请添加 1 至 20 项能力及对应的模型与版本")
	}
	seen := map[ProviderModel]bool{}
	for _, model := range models {
		if !validCapability(model.Capability) || seen[model] || model.ExecutionAdapter != "" ||
			!boundedText(model.Model, 80) || !boundedText(model.Version, 60) {
			return bad("请检查能力、模型与版本，同一组合只能添加一次")
		}
		seen[model] = true
	}
	return nil
}

func (s *Service) changeProvider(c *gin.Context) {
	adminMutation(s, c, "provider", func(tx *gorm.DB, actor string, input providerInput) (AIProvider, error) {
		var item AIProvider
		reason := strings.TrimSpace(input.Reason)
		if reason != "" && !validReason(reason) {
			return item, bad("操作原因最多 500 字")
		}
		creating := c.Param("id") == ""
		choosingPreferred := input.Action == "prefer" || input.Action == "prefer_erase" || input.Action == "prefer_speech"
		var nativeProviders []AIProvider
		if choosingPreferred && !creating {
			if err := lock(tx).Where("adapter IN ?", []string{volcEngine, volcMediaKit, volcASR, aliyunASR}).Order("id").Find(&nativeProviders).Error; err != nil {
				return item, err
			}
		}
		if !creating {
			var err error
			item, err = findRecord[AIProvider](lock(tx), c)
			if err != nil {
				return item, err
			}
			if item.Revision != input.Revision {
				return item, errConflict
			}
		}
		before := item.Health
		if creating {
			item.ID = newID()
		}
		switch {
		case creating || input.Action == "edit":
			if err := input.validate(); err != nil {
				return item, err
			}
			if !creating && item.Enabled {
				return item, &fault{409, "PROVIDER_ENABLED", "请先停用供应商，再变更路由配置"}
			}
			previous := item
			item.Name, item.Adapter, item.Models = strings.TrimSpace(input.Name), input.Adapter, input.Models
			item.Priority, item.Concurrency, item.TimeoutSeconds = input.Priority, input.Concurrency, input.TimeoutSeconds
			if nativeAdapter(item.Adapter) {
				if err := s.configureNativeProvider(&item, previous, input); err != nil {
					return item, err
				}
			} else if endpoint := strings.TrimSpace(input.Endpoint); endpoint != "" {
				u, ok := connectionURL(endpoint)
				if !ok || input.SecretRef != "" {
					return item, bad("请输入公网 HTTPS 适配器地址，地址中不能包含凭证、查询参数或片段")
				}
				if input.Token == "" && (u.String() != item.Endpoint || len(item.SealedToken) == 0) {
					return item, bad("新增连接或变更地址时请填写该地址的访问令牌")
				}
				if input.Token != "" {
					if !validConnectionCredential(input.Token, 4096) {
						return item, bad("访问令牌格式无效")
					}
					var err error
					item.SealedToken, err = s.sealConnection("ai-provider", item.ID, input.Token)
					if err != nil {
						return item, err
					}
				}
				item.Endpoint, item.SecretRef = u.String(), ""
			} else {
				if item.Endpoint != "" || input.Token != "" || (creating && input.SecretRef == "") ||
					(input.SecretRef != "" && !secretName.MatchString(input.SecretRef)) {
					return item, bad("请填写腾讯云、自建或其他适配器的公网 HTTPS 地址和访问令牌")
				}
				if input.SecretRef != "" {
					item.SecretRef = input.SecretRef
				}
			}
			if !nativeAdapter(item.Adapter) {
				item.Region, item.EraseMode = "", ""
				item.ExplicitCapabilities, item.ExplicitModels = false, true
			}
			if previous.Adapter != item.Adapter {
				item.ModelCosts = nil
			}
			if input.ModelCosts != nil {
				for i := range input.ModelCosts {
					input.ModelCosts[i].clearManagedFields()
				}
				if !validAIModelCosts(item, input.ModelCosts) {
					return item, bad("请检查模型成本、计量方式与金额")
				}
				item.ModelCosts = input.ModelCosts
			}
			item.Health, item.CheckedAt, item.Preferred, item.PreferredSpeech = "unchecked", nil, false, false
		case input.Action == "set_billing_credentials":
			if !volcBillingSupported(item.Adapter) || !validReason(reason) {
				return item, bad("请填写火山费用查询凭证的变更原因")
			}
			if err := s.setVolcBillingCredentials(&item, input.BillingAccessKey, input.BillingSecretKey); err != nil {
				return item, err
			}
			before = ""
		case input.Action == "set_model_costs":
			for i := range input.ModelCosts {
				input.ModelCosts[i].clearManagedFields()
			}
			if input.ModelCosts == nil || !validAIModelCosts(item, input.ModelCosts) || !validReason(reason) {
				return item, bad("请检查模型成本、计量方式与金额，并填写变更原因")
			}
			previous, _ := json.Marshal(item.ModelCosts)
			before, item.ModelCosts = hash(string(previous)), input.ModelCosts
		case input.Action == "enable":
			if _, _, ok := s.adapterSettings(item); !ok {
				return item, &fault{409, "PROVIDER_CONFIG_MISSING", "请先配置适配器地址与访问凭证"}
			}
			if !nativeAdapter(item.Adapter) && item.Endpoint != "" && item.Health != "healthy" {
				return item, &fault{409, "PROVIDER_TEST_REQUIRED", "请先通过当前配置的连通性测试"}
			}
			item.Enabled = true
		case input.Action == "disable":
			item.Enabled, item.Preferred, item.PreferredSpeech = false, false, false
		case input.Action == "set_model_routes":
			before = requestFingerprint(item.Models)
			if nativeAdapter(item.Adapter) {
				if err := applyNativeModelRoutes(&item, input.Models); err != nil {
					return item, err
				}
				if _, _, ok := s.nativeSettings(item); !ok {
					return item, bad("请先填写有效的供应商凭证")
				}
			} else {
				if err := validateExternalModels(input.Models); err != nil {
					return item, err
				}
				item.Models, item.ExplicitModels = input.Models, true
			}
		case input.Action == "set_media_capabilities":
			if item.Adapter != volcMediaKit || item.ExplicitModels || input.Capabilities == nil {
				return item, bad("请至少选择一项火山 AI MediaKit 能力")
			}
			before = nativeCapabilitiesSummary(item)
			if err := applyNativePolicy(&item, input); err != nil {
				return item, err
			}
		case input.Action == "set_erase_mode":
			model, ok := nativeModelForPolicy(item.Adapter, input.EraseMode)
			_, hasErase := providerModelFor(item, "erase")
			if item.Adapter != volcMediaKit || item.ExplicitModels || !ok || !hasErase {
				return item, bad("请选择火山引擎的标准版或精细化版")
			}
			before = item.EraseMode
			item.EraseMode = input.EraseMode
			for i := range item.Models {
				if item.Models[i].Capability == "erase" {
					item.Models[i] = model
				}
			}
		case choosingPreferred:
			capability := "erase"
			if input.Action == "prefer_speech" || input.Action == "prefer" && !unifiedVolcProvider(item.Adapter) {
				capability = "speech_to_text"
			}
			_, supports := providerModelFor(item, capability)
			if !nativeAdapter(item.Adapter) || !item.Enabled || !supports {
				return item, bad("请启用支持此用途的云服务，再设为首选")
			}
			if _, _, ok := s.adapterSettings(item); !ok {
				return item, bad("请先检查供应商凭证")
			}
			for _, other := range nativeProviders {
				if _, supports := providerModelFor(other, capability); other.ID == item.ID || !supports || !preferredFor(other, capability) {
					continue
				}
				clear := map[string]any{}
				if capability == "speech_to_text" {
					clear["preferred_speech"] = false
				}
				if capability == "erase" || !unifiedVolcProvider(other.Adapter) {
					clear["preferred"] = false
				}
				if err := tx.Model(&other).Updates(clear).Error; err != nil {
					return item, err
				}
			}
			if capability == "speech_to_text" {
				item.PreferredSpeech = true
			} else {
				item.Preferred = true
			}
		case input.Action == "test":
			now := time.Now().UTC()
			item.CheckedAt = &now
			if nativeAdapter(item.Adapter) {
				item.Health = "configuration_missing"
				if endpoint, credentials, ok := s.nativeSettings(item); ok {
					item.Health = "configured"
					switch item.Adapter {
					case argoLink:
						item.Health = s.testArgolink(c.Request.Context(), endpoint, credentials.APIKey)
					case openDesign:
						item.Health = s.testOpenDesign(c.Request.Context(), endpoint, credentials.APIKey)
					}
				}
			} else {
				result, diagnostic := s.callAdapter(c.Request.Context(), item, "health", nil)
				item.Health = diagnostic
				if diagnostic == "" {
					item.Health = "unavailable"
					if result.State == "healthy" {
						item.Health = "healthy"
					}
				}
			}
		default:
			return item, bad("供应商操作无效")
		}
		if !validAIModelCosts(item, item.ModelCosts) {
			models := providerCostModels(item)
			kept := make([]AIModelCost, 0, len(models))
			for _, cost := range item.ModelCosts {
				for _, model := range models {
					if cost.ProviderModel.identity() == model.identity() {
						kept = append(kept, cost)
						break
					}
				}
			}
			item.ModelCosts = kept
		}
		if input.Action == "edit" {
			var ongoing int64
			if err := tx.Model(&AIJob{}).Where("provider_id = ? AND state IN ?", item.ID, []string{"queued", "running", "canceling", "reconciling"}).Count(&ongoing).Error; err != nil {
				return item, err
			}
			if ongoing > 0 {
				return item, &fault{409, "PROVIDER_IN_USE", "请先处理该供应商未结束的作业"}
			}
		}
		if input.Action != "test" && !choosingPreferred {
			item.Revision++
		}
		if err := tx.Save(&item).Error; err != nil {
			return item, err
		}
		after := item.Health
		if input.Action == "enable" {
			after = "enabled"
		}
		if input.Action == "disable" {
			after = "disabled"
		}
		if choosingPreferred {
			after = "preferred"
		}
		if input.Action == "set_erase_mode" {
			after = item.EraseMode
		}
		if input.Action == "set_media_capabilities" {
			after = nativeCapabilitiesSummary(item)
		}
		if input.Action == "set_model_routes" {
			after = requestFingerprint(item.Models)
		}
		if input.Action == "set_model_costs" {
			next, _ := json.Marshal(item.ModelCosts)
			after = hash(string(next))
		}
		if input.Action == "set_billing_credentials" {
			after = "billing_credentials_configured"
		}
		action := input.Action
		if creating {
			action = "create"
		}
		return item, s.audit(c, tx, item.ID, actor, action+"_provider", reason, before, after)
	})
}

type claimedAttempt struct {
	attempt  AIAttempt
	job      AIJob
	provider AIProvider
}

func (s *Service) claimAttempt(ctx context.Context, id, jobID string) (claimedAttempt, error) {
	var claim claimedAttempt
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("id = ?", jobID).Take(&claim.job).Error; err != nil {
			return err
		}
		if _, err := loadTask(tx, claim.job.TaskID, "", true); err != nil {
			return err
		}
		if err := tx.Where("id = ?", jobID).Take(&claim.job).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		if err := tx.Where("id = ? AND job_id = ? AND next_check <= ? AND state IN ?", id, jobID, now, []string{"queued", "running"}).Take(&claim.attempt).Error; err != nil {
			return err
		}
		providerQuery := tx
		if claim.job.State == "queued" {
			providerQuery = lock(tx)
		}
		if err := providerQuery.Where("id = ?", claim.job.ProviderID).Take(&claim.provider).Error; err != nil {
			return err
		}
		if claim.job.State == "queued" {
			var running int64
			active := claim.job.queueKey().jobs(tx)
			if claim.job.ExecutionAdapter == volcMediaKit {
				active = tx.Model(&AIJob{}).Where("provider_id = ? AND execution_adapter = ?", claim.provider.ID, volcMediaKit)
			}
			if err := active.Where("state IN ?", []string{"running", "canceling"}).Count(&running).Error; err != nil {
				return err
			}
			if running >= int64(claim.provider.Concurrency) {
				claim.attempt.ID = ""
				return nil
			}
			if err := saveRevision(tx, &claim.job, claim.job.Revision, map[string]any{"state": "running"}); err != nil {
				return err
			}
			claim.job.State = "running"
			claim.attempt.Deadline = now.Add(time.Duration(claim.provider.TimeoutSeconds) * time.Second)
		}
		hold := 45 * time.Second
		if nativeAdapter(claim.provider.Adapter) || claim.job.needsInputDuration() {
			hold = 5 * time.Minute
		}
		claim.attempt.NextCheck = now.Truncate(time.Millisecond).Add(hold)
		return tx.Model(&claim.attempt).Updates(map[string]any{"state": "running", "next_check": claim.attempt.NextCheck, "deadline": claim.attempt.Deadline}).Error
	})
	return claim, err
}

var artifactReference = regexp.MustCompile("^[A-Za-z0-9_-]{1,180}$")
var currencyCode = regexp.MustCompile("^[A-Z]{3}$")

func (s *Service) markAISubmitted(ctx context.Context, attempt AIAttempt) bool {
	marked := s.db.WithContext(ctx).Model(&AIAttempt{}).Where("id = ? AND next_check = ? AND submit_started = ?",
		attempt.ID, attempt.NextCheck, false).Update("submit_started", true)
	return marked.Error == nil && marked.RowsAffected == 1
}

func (s *Service) adapterInputs(ctx context.Context, job AIJob, inlineSeedEditReference bool, ttl time.Duration) ([]gin.H, error) {
	assets, err := s.files.readyInputs(s.db.WithContext(ctx), job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil {
		return nil, err
	}
	links := make([]gin.H, 0, len(assets))
	for _, asset := range assets {
		if inlineSeedEditReference && asset.StorageBackend == localAssetBackend && asset.Purpose == "reference_image" {
			store, err := s.files.storageFor(s.db.WithContext(ctx), asset)
			if err != nil {
				return nil, err
			}
			file, err := store.read(ctx, asset.storageKey(), asset.StorageVersion)
			if err != nil {
				return nil, err
			}
			data, err := io.ReadAll(io.LimitReader(contextFileReader{ctx, file}, maxVisualReferenceImage+1))
			file.Close()
			digest := sha256.Sum256(data)
			if err != nil || len(data) == 0 || len(data) > maxVisualReferenceImage ||
				int64(len(data)) != asset.SizeBytes || hex.EncodeToString(digest[:]) != asset.SHA256 {
				return nil, errAssetStorage
			}
			links = append(links, gin.H{"purpose": asset.Purpose, "image_bytes": data})
			continue
		}
		link, err := s.files.signedRead(s.db.WithContext(ctx), ctx, asset, ttl)
		if err != nil {
			return nil, err
		}
		links = append(links, gin.H{"asset_id": asset.ID, "purpose": asset.Purpose, "url": link,
			"size_bytes": asset.SizeBytes, "sha256": asset.SHA256, "content_type": asset.ContentType})
	}
	return links, nil
}

// billingHoldDiagnostic is a priced result that still needs a person to confirm the charge.
func billingHoldDiagnostic(diagnostic string) bool {
	switch diagnostic {
	case "provider_budget_exceeded", "provider_cost_missing", "provider_cost_invalid", "metering_mismatch":
		return true
	default:
		return false
	}
}

// failUnacceptedAttempt records a pre-acceptance problem as a terminal failure.
// The reservation is released by the failed-state path, and the concurrency slot opens for the next job.
func failUnacceptedAttempt(diagnostic string, reply providerReply) (string, providerReply) {
	if diagnostic == "" || reply.ProviderJobID != "" || billingHoldDiagnostic(diagnostic) {
		return diagnostic, reply
	}
	switch reply.State {
	case "failed", "canceled", "succeeded":
		return diagnostic, reply
	}
	reply.State = "failed"
	reply.notSubmitted = true
	reply.rejection = diagnostic
	return "", reply
}

func (s *Service) checkAttempt(ctx context.Context, claim claimedAttempt) error {
	started := time.Now()
	route := "ensure"
	if claim.job.State == "canceling" {
		route = "cancel"
	} else if claim.attempt.ProviderJobID != "" || !time.Now().Before(claim.attempt.Deadline) {
		route = "status"
	}
	var reply providerReply
	diagnostic := ""
	var failedProbeBytes int64
	newDispatch := !claim.attempt.SubmitStarted && claim.attempt.ProviderJobID == ""
	log := zap.L().With(zap.String("task_id", claim.job.TaskID), zap.String("job_id", claim.job.ID),
		zap.String("attempt_id", claim.attempt.ID), zap.String("capability", claim.job.Capability),
		zap.String("model", claim.job.Model), zap.String("operation", route))
	if route == "ensure" && newDispatch && claim.attempt.LastError == "" {
		log.Info("AI dispatch started")
	}
	if newDispatch && !time.Now().Before(claim.attempt.Deadline) {
		reply = providerReply{State: "failed", notSubmitted: true, rejection: "dispatch_wait_expired"}
	} else if claim.job.Billing != nil && newDispatch && !s.unchangedCostRate(claim.job, claim.provider) {
		reply = providerReply{State: "failed", notSubmitted: true, rejection: "model_cost_changed"}
	}
	if reply.State == "" && claim.job.needsInputDuration() && newDispatch {
		rejection := ""
		if claim.job.State == "running" {
			var duration int64
			duration, failedProbeBytes, rejection = s.probeAIInput(ctx, claim.job)
			if rejection == "" {
				return s.saveAIInputDuration(ctx, claim, duration, failedProbeBytes)
			}
		}
		reply = providerReply{State: "failed", notSubmitted: true, rejection: rejection}
		if claim.job.State == "canceling" {
			reply.State = "canceled"
		}
	}
	native := nativeAdapter(claim.provider.Adapter)
	protocol := claim.job.executionAdapter(claim.provider)
	var links []gin.H
	payload := gin.H{"job_id": claim.job.ID, "attempt_id": claim.attempt.ID, "provider_job_id": claim.attempt.ProviderJobID}
	if claim.job.Billing != nil && !native && route == "ensure" {
		payload["usage_limit"] = claim.job.Billing.Limit
		payload["max_cost_micros"], payload["currency"] = claim.job.EstimatedCostMicros, aiCurrency
		payload["output_count"] = 1
	}
	if reply.State == "" && route == "ensure" && (!native ||
		!claim.attempt.SubmitStarted && protocol != volcArkResponses && protocol != volcArkImages && protocol != argoLink && protocol != openDesign) {
		var err error
		inlineSeedEditReference := native && protocol == volcVisual && claim.job.Model == volcImageToImage
		ttl := 10 * time.Minute
		if claim.job.Capability == dramaAnalysis {
			// The service can fetch the source after accepting the asynchronous job.
			ttl = min(24*time.Hour, time.Duration(claim.provider.TimeoutSeconds)*time.Second+ttl)
		}
		links, err = s.adapterInputs(ctx, claim.job, inlineSeedEditReference, ttl)
		if err != nil {
			diagnostic = "input_storage_unavailable"
		} else {
			payload["capability"], payload["model"], payload["model_version"] = claim.job.Capability, claim.job.Model, claim.job.ModelVersion
			payload["input"], payload["assets"] = json.RawMessage(claim.job.Input), links
			if claim.provider.Endpoint == "" {
				payload["output_prefix"] = outputObject(claim.attempt.ID, "")
			}
		}
	}
	if diagnostic == "" && reply.State == "" {
		if native {
			reply, diagnostic = s.checkNativeAttempt(ctx, claim, route, links)
		} else if route == "ensure" && newDispatch && !s.markAISubmitted(ctx, claim.attempt) {
			diagnostic = "provider_submission_lock_failed"
		} else {
			reply, diagnostic = s.callAdapter(ctx, claim.provider, route, payload)
		}
	}
	validReceipt := reply.ProviderJobID == "" || artifactReference.MatchString(reply.ProviderJobID)
	if !validReceipt ||
		(claim.attempt.ProviderJobID != "" && reply.ProviderJobID != "" && reply.ProviderJobID != claim.attempt.ProviderJobID) {
		diagnostic = "provider_job_mismatch"
		validReceipt = false
	}
	// Before the provider accepts the job, a dispatch problem must fail and release the slot.
	// Leaving the attempt running holds the route's concurrency, so later jobs never start.
	if claim.attempt.ProviderJobID == "" && !(protocol == volcArkImages && diagnostic == "provider_submission_unknown") {
		diagnostic, reply = failUnacceptedAttempt(diagnostic, reply)
	}
	var storageVersion string
	var directResult []byte
	billable := claim.job.Amount
	var settlement aiSettlement
	terminalReply := validReceipt && (reply.State == "succeeded" || reply.State == "failed" || reply.State == "canceled")
	if terminalReply {
		if native && claim.job.Unit == "erase_ms" && reply.DurationMS > claim.job.Amount && reply.DurationMS-claim.job.Amount <= 500 {
			reply.DurationMS = claim.job.Amount
		}
		settlement = measureAIResult(claim.job, reply)
		if diagnostic == "" && (reply.State == "succeeded" || claim.job.Billing == nil) {
			diagnostic = settlement.diagnostic
		}
		if claim.job.Billing != nil && reply.State == "succeeded" && settlement.diagnostic == "" {
			billable = settlement.amount
		}
	}
	if diagnostic == "" && reply.State == "succeeded" {
		switch {
		case reply.directDrama != nil:
			var err error
			directResult, err = s.sealConnection("drama-result", claim.job.ID, reply.directDrama)
			if err != nil {
				diagnostic = "output_storage_unavailable"
			}
		case !artifactReference.MatchString(reply.ArtifactRef) || !validSHA(reply.SHA256) || reply.SizeBytes <= 0 || reply.SizeBytes > 2<<30 ||
			(claim.job.Billing == nil && reply.CostMinor != nil && (*reply.CostMinor < 0 || !currencyCode.MatchString(reply.Currency))):
			diagnostic = "artifact_validation_failed"
		case claim.job.Billing == nil && claim.job.Unit == "erase_ms" && (reply.DurationMS <= 0 || reply.DurationMS > claim.job.Amount):
			diagnostic = "metering_mismatch"
		default:
			if claim.job.Billing == nil && claim.job.Unit == "erase_ms" {
				billable = reply.DurationMS
			}
			version, verified, err := s.files.verifyResult(s.db.WithContext(ctx), ctx, claim.job.ResultFileID, claim.job.TaskID,
				claim.attempt.ID, reply.ArtifactRef, reply.SHA256, reply.SizeBytes)
			var requestError awserr.RequestFailure
			if err != nil {
				diagnostic = "output_storage_unavailable"
				if !native && errors.As(err, &requestError) && requestError.StatusCode() == http.StatusNotFound {
					grant, err := s.files.resultUploadGrant(s.db.WithContext(ctx), ctx, claim.job.ResultFileID, claim.job.TaskID,
						claim.attempt.ID, reply.ArtifactRef, reply.SHA256, reply.SizeBytes)
					if err == nil {
						ack, status := s.callAdapter(ctx, claim.provider, "stage-artifact", gin.H{"job_id": claim.job.ID, "attempt_id": claim.attempt.ID,
							"provider_job_id": reply.ProviderJobID, "artifact_ref": reply.ArtifactRef, "upload_grant": grant})
						if status == "" && (ack.State == "accepted" || ack.State == "uploaded") {
							diagnostic = ""
							reply.State = "running"
						} else {
							diagnostic = "artifact_transfer_failed"
						}
					}
				}
			} else if !verified {
				diagnostic = "artifact_validation_failed"
			} else {
				storageVersion = version
			}
		}
	}
	var logResult []zap.Field
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		task, err := loadTask(tx, claim.job.TaskID, "", true)
		if err != nil {
			return err
		}
		var job AIJob
		if err := tx.Where("id = ?", claim.job.ID).Take(&job).Error; err != nil {
			return err
		}
		var attempt AIAttempt
		if err := tx.Where("id = ?", claim.attempt.ID).Take(&attempt).Error; err != nil {
			return err
		}
		checking := attempt.State == "running" && (job.State == "running" || job.State == "canceling")
		if !checking || !attempt.NextCheck.Equal(claim.attempt.NextCheck) {
			return nil
		}
		now := time.Now().UTC()
		receiptChanged := validReceipt && reply.ProviderJobID != "" && reply.ProviderJobID != attempt.ProviderJobID
		if validReceipt && reply.ProviderJobID != "" {
			attempt.ProviderJobID = reply.ProviderJobID
			if reply.providerState != nil {
				attempt.ProviderState = reply.providerState
			}
		}
		previousState := job.State
		state := previousState
		if diagnostic == "" {
			switch reply.State {
			case "queued", "running", "unknown":
			case "failed", "canceled":
				state = reply.State
				if job.CostRate != nil && settlement.cost != nil && job.EstimatedCostMicros != nil &&
					*settlement.cost > *job.EstimatedCostMicros {
					if err := blockAIModelCost(tx, job, "provider_budget_exceeded"); err != nil {
						return err
					}
				}
				if err := moveJobQuota(tx, &job, "release"); err != nil {
					return err
				}
				if err := s.files.cancelResult(tx, job.ResultFileID); err != nil {
					return err
				}
			case "succeeded":
				state = "succeeded"
				job.SettledAmount = &billable
				if err := moveJobQuota(tx, &job, "settle"); err != nil {
					return err
				}
				job.ArtifactRef, job.CostMinor = reply.ArtifactRef, reply.CostMinor
				if reply.CostMinor != nil {
					job.Currency = reply.Currency
				}
				if len(directResult) > 0 {
					job.ArtifactRef = "mediakit-direct"
					if err := s.files.cancelResult(tx, job.ResultFileID); err != nil {
						return err
					}
				} else if job.ResultFileID == nil {
					job.ArtifactSHA256, job.ArtifactBytes = reply.SHA256, reply.SizeBytes
					job.StorageVersion, job.ResultAttemptID = storageVersion, attempt.ID
				} else {
					if err := s.files.finishResult(tx, *job.ResultFileID, attempt.ID, reply.ArtifactRef, storageVersion, reply.SHA256, reply.SizeBytes); err != nil {
						return err
					}
					if err := s.rememberDramaResult(tx, job, now); err != nil {
						return err
					}
				}
			default:
				diagnostic = "invalid_provider_state"
			}
		}
		// A positive remote heartbeat renews the observation window. It is not a runtime deadline.
		if diagnostic == "" && (reply.State == "running" || reply.State == "queued") && attempt.ProviderJobID != "" {
			attempt.Deadline = now.Add(aiPollSilence)
		}
		// 受理后仍无法确认结果时直接失败并退回预占。停在待核实会挡住同一分集、同一原片和任务状态。
		if state == previousState && (!now.Before(attempt.Deadline) || diagnostic == "provider_submission_unknown" || diagnostic == "provider_job_mismatch" ||
			diagnostic == "artifact_validation_failed" || diagnostic == "metering_mismatch" || diagnostic == "provider_cost_missing" ||
			diagnostic == "provider_cost_invalid" || diagnostic == "provider_budget_exceeded" || diagnostic == "drama_result_expired") {
			if diagnostic == "" {
				diagnostic = "provider_status_unknown"
			}
			state = "failed"
			if job.CostRate != nil {
				switch diagnostic {
				case "provider_cost_missing", "provider_cost_invalid", "provider_budget_exceeded", "metering_mismatch":
					if err := blockAIModelCost(tx, job, diagnostic); err != nil {
						return err
					}
				}
			}
			if err := moveJobQuota(tx, &job, "release"); err != nil {
				return err
			}
			if err := s.files.cancelResult(tx, job.ResultFileID); err != nil {
				return err
			}
		}
		lastError, providerDiagnostic, providerHTTPStatus := attempt.LastError, attempt.ProviderDiagnostic, attempt.ProviderHTTPStatus
		pollInterval := 5 * time.Second
		if protocol == argoLink {
			pollInterval = argolinkPollInterval
		}
		if attempt.ProviderJobID != "" {
			pollInterval = nextAIPoll(attempt, pollInterval)
			attempt.PollCount = min(attempt.PollCount+1, 30)
		}
		attempt.LastError, attempt.NextCheck = diagnostic, now.Add(pollInterval)
		if diagnostic == "" && reply.rejection != "" {
			attempt.LastError = reply.rejection
		}
		if reply.httpStatus != 0 || reply.diagnostic != "" {
			attempt.ProviderDiagnostic, attempt.ProviderHTTPStatus = reply.diagnostic, reply.httpStatus
		}
		if reply.retrySubmission && diagnostic == "" {
			attempt.SubmitStarted = false
			attempt.NextCheck = now.Add(10 * time.Second)
		}
		if state != previousState {
			attempt.State = state
		}
		if err := tx.Save(&attempt).Error; err != nil {
			return err
		}
		if state != previousState || receiptChanged || lastError != attempt.LastError ||
			providerDiagnostic != attempt.ProviderDiagnostic || providerHTTPStatus != attempt.ProviderHTTPStatus {
			logResult = []zap.Field{zap.String("state", state), zap.String("provider_job_id", attempt.ProviderJobID),
				zap.String("diagnostic", attempt.LastError), zap.String("provider_diagnostic", attempt.ProviderDiagnostic),
				zap.Int("provider_http_status", attempt.ProviderHTTPStatus), zap.Duration("elapsed", time.Since(started))}
		}
		usageChanged := terminalReply && job.recordAIUsage(settlement)
		if state == previousState && !usageChanged {
			return nil
		}
		if terminalReply && state != previousState {
			job.applyAISettlement(settlement, state == "succeeded")
		}
		updates := job.financeUpdates()
		if state == "succeeded" && len(directResult) > 0 {
			updates["provider_result"] = directResult
			updates["result_file_id"] = nil
		}
		if job.Capability == dramaAnalysis && failedProbeBytes > 0 {
			updates["input_probe_bytes"] = failedProbeBytes
		}
		updates["state"], updates["artifact_ref"], updates["artifact_sha256"] = state, job.ArtifactRef, job.ArtifactSHA256
		updates["artifact_bytes"], updates["cost_minor"], updates["settled_amount"] = job.ArtifactBytes, job.CostMinor, job.SettledAmount
		updates["storage_version"], updates["result_attempt_id"] = job.StorageVersion, job.ResultAttemptID
		if job.Usage != nil {
			raw, err := json.Marshal(job.Usage)
			if err != nil {
				return err
			}
			updates["usage"] = string(raw)
		}
		if err := saveRevision(tx, &job, job.Revision, updates); err != nil {
			return err
		}
		if state == previousState {
			return nil
		}
		if state == "reconciling" && job.CostRate != nil {
			switch diagnostic {
			case "provider_cost_missing", "provider_cost_invalid", "provider_budget_exceeded", "metering_mismatch":
				if err := blockAIModelCost(tx, job, diagnostic); err != nil {
					return err
				}
			}
		}
		if state != "reconciling" {
			if err := tx.Model(&ReconciliationCase{}).Where("job_id = ? AND state = ?", job.ID, "pending").Updates(map[string]any{
				"state": "resolved", "resolution": "provider_verified", "revision": gorm.Expr("revision + 1"),
			}).Error; err != nil {
				return err
			}
		}
		event := LicenseEvent{ID: newID(), SubjectID: job.ID, Actor: "ai-worker", Action: "apply_provider_result",
			Reason: attempt.LastError, Before: previousState, After: state, RequestID: newID()}
		if err := tx.Create(&event).Error; err != nil {
			return err
		}
		return refreshTask(tx, task)
	})
	if err == nil && logResult != nil {
		log.Info("AI attempt updated", logResult...)
	}
	return err
}
