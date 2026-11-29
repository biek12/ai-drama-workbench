package licensing

import (
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var standardAICapabilities = [...]string{
	"title", "synopsis", assetPolish, "storyboard", dramaAnalysis, "image_generation", "video_generation", "poster", "image_effects",
	"erase", "speech_to_text", "subtitle_detect", "vocal_separation", "image_subtitle_erase",
}

func validCapability(capability string) bool {
	return slices.Contains(standardAICapabilities[:], capability)
}

type capabilityRoute struct {
	ProviderID string `json:"provider_id"`
	Model      string `json:"model"`
	Version    string `json:"version"`
}

func routeForModel(provider AIProvider, model ProviderModel) capabilityRoute {
	return capabilityRoute{provider.ID, model.Model, model.Version}
}

// A missing row represents automatic enrollment. Only an explicit admin save creates a policy.
type AICapabilityPolicy struct {
	ID         string            `gorm:"type:uuid;primaryKey" json:"-"`
	Capability string            `gorm:"size:32;uniqueIndex;not null" json:"capability"`
	Routes     []capabilityRoute `gorm:"serializer:json;not null" json:"routes"`
	Revision   int               `json:"revision"`
	UpdatedAt  time.Time         `json:"updated_at"`
}

func capabilityPolicy(tx *gorm.DB, capability string) (AICapabilityPolicy, error) {
	policy := AICapabilityPolicy{Capability: capability}
	err := tx.Where("capability = ?", capability).Take(&policy).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return policy, nil
	}
	return policy, err
}

type capabilityModelView struct {
	capabilityRoute
	ProviderName     string `json:"provider_name,omitempty"`
	ExecutionAdapter string `json:"execution_adapter,omitempty"`
	InputMode        string `json:"input_mode,omitempty"`
	Assigned         bool   `json:"assigned"`
	State            string `json:"state"`
}

type capabilityView struct {
	Capability string                `json:"capability"`
	Mode       string                `json:"mode"`
	Revision   int                   `json:"revision"`
	Models     []capabilityModelView `json:"models"`
}

func (s *Service) providerRoutingState(provider AIProvider) string {
	if !provider.Enabled {
		return "provider_disabled"
	}
	if !nativeAdapter(provider.Adapter) && provider.Endpoint != "" && provider.Health != "healthy" {
		return "provider_unhealthy"
	}
	if _, _, ok := s.adapterSettings(provider); !ok {
		return "configuration_missing"
	}
	return "ready"
}

func (s *Service) capabilityCard(policy AICapabilityPolicy, providers []AIProvider, states map[string]string) capabilityView {
	view := capabilityView{Capability: policy.Capability, Mode: "auto", Revision: policy.Revision, Models: []capabilityModelView{}}
	if policy.ID != "" {
		view.Mode = "manual"
	}
	seen := make(map[capabilityRoute]bool)
	names := make(map[string]string, len(providers))
	for _, provider := range providers {
		names[provider.ID] = provider.Name
		for _, model := range providerModelsFor(provider, policy.Capability) {
			key := routeForModel(provider, model)
			if seen[key] {
				continue
			}
			seen[key] = true
			item := capabilityModelView{capabilityRoute: key, ProviderName: provider.Name, State: states[provider.ID],
				ExecutionAdapter: resolvedExecutionAdapter(provider.Adapter, model)}
			if option, ok := nativeModelRoute(provider.Adapter, model); ok {
				item.InputMode = option.InputMode
			}
			item.Assigned = view.Mode == "auto" && provider.Enabled || slices.Contains(policy.Routes, key)
			if item.State == "ready" {
				cost, ok := s.modelCost(provider, model)
				if !ok {
					item.State = "cost_unavailable"
				} else if cost.BlockedReason != "" {
					item.State = "cost_blocked"
				}
			}
			view.Models = append(view.Models, item)
		}
	}
	for _, key := range policy.Routes {
		if !seen[key] {
			view.Models = append(view.Models, capabilityModelView{capabilityRoute: key, ProviderName: names[key.ProviderID], Assigned: true, State: "model_removed"})
		}
	}
	return view
}

func (s *Service) adminAICapabilities(c *gin.Context) {
	db := s.db.WithContext(c.Request.Context())
	var providers []AIProvider
	var policies []AICapabilityPolicy
	if err := db.Order("name, id").Find(&providers).Error; err != nil {
		fail(c, err)
		return
	}
	if err := db.Find(&policies).Error; err != nil {
		fail(c, err)
		return
	}
	byCapability := make(map[string]AICapabilityPolicy, len(policies))
	for _, policy := range policies {
		byCapability[policy.Capability] = policy
	}
	states := make(map[string]string, len(providers))
	for _, provider := range providers {
		states[provider.ID] = s.providerRoutingState(provider)
	}
	views := make([]capabilityView, 0, len(standardAICapabilities))
	for _, capability := range standardAICapabilities {
		policy := byCapability[capability]
		policy.Capability = capability
		views = append(views, s.capabilityCard(policy, providers, states))
	}
	complete(c, gin.H{"items": views}, nil)
}

func (s *Service) configureAICapability(c *gin.Context) {
	type payload struct {
		Revision int               `json:"expected_revision"`
		Reason   string            `json:"reason"`
		Routes   []capabilityRoute `json:"routes"`
	}
	adminMutation(s, c, "configure_ai_capability:", func(tx *gorm.DB, actor string, input payload) (AICapabilityPolicy, error) {
		capability, reason := c.Param("id"), strings.TrimSpace(input.Reason)
		if !validCapability(capability) || !validReason(reason) || len(input.Routes) == 0 {
			return AICapabilityPolicy{}, bad("请选择该能力的供应商模型，并填写配置原因")
		}
		policy, err := capabilityPolicy(lock(tx), capability)
		if err != nil {
			return policy, err
		}
		if policy.Revision != input.Revision {
			return policy, errConflict
		}
		providerIDs := make([]string, 0, len(input.Routes))
		requested := make(map[capabilityRoute]bool, len(input.Routes))
		for _, route := range input.Routes {
			if !validID(route.ProviderID) || !boundedText(route.Model, 80) || !boundedText(route.Version, 60) || requested[route] {
				return policy, bad("供应商模型无效或重复")
			}
			requested[route] = true
			providerIDs = append(providerIDs, route.ProviderID)
		}
		var providers []AIProvider
		if err := lock(tx).Where("id IN ?", providerIDs).Order("id").Find(&providers).Error; err != nil {
			return policy, err
		}
		allowed := make(map[capabilityRoute]bool)
		for _, provider := range providers {
			for _, model := range providerModelsFor(provider, capability) {
				allowed[routeForModel(provider, model)] = true
			}
		}
		for _, route := range input.Routes {
			if !allowed[route] && !slices.Contains(policy.Routes, route) {
				return policy, bad("选中的供应商模型未声明支持该能力，请刷新后重选")
			}
		}
		before := "auto"
		if policy.ID != "" {
			before = requestFingerprint(policy.Routes)
		}
		policy.Routes = input.Routes
		policy.Revision++
		policy.UpdatedAt = time.Now().UTC()
		var write *gorm.DB
		if policy.ID == "" {
			policy.ID = newID()
			write = tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "capability"}}, DoNothing: true}).Create(&policy)
		} else {
			write = tx.Model(&policy).Where("revision = ?", input.Revision).Select("Routes", "Revision", "UpdatedAt").Updates(&policy)
		}
		if write.Error != nil {
			return policy, write.Error
		}
		if write.RowsAffected != 1 {
			return policy, errConflict
		}
		return policy, s.audit(c, tx, policy.ID, actor, "configure_ai_capability", reason, before, requestFingerprint(policy.Routes))
	})
}
