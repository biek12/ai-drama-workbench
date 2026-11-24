package licensing

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type planTerms struct {
	Name            string `gorm:"size:60;uniqueIndex:uq_license_plan_name_version;not null" json:"name"`
	Version         string `gorm:"size:30;uniqueIndex:uq_license_plan_name_version;not null" json:"version"`
	DurationDays    int    `json:"duration_days"`
	DeviceLimit     int    `json:"device_limit"`
	EraseMS         int64  `json:"erase_ms"`
	AIPoints        int64  `json:"ai_point"`
	SalePriceMicros *int64 `json:"sale_price_micros,omitempty"`
	AIBalanceMicros *int64 `json:"ai_balance_micros,omitempty"`
}

type LicensePlanVersion struct {
	ID          string     `gorm:"type:uuid;primaryKey" json:"plan_version_id"`
	Terms       planTerms  `gorm:"embedded" json:"terms"`
	State       string     `gorm:"size:12;index" json:"state"`
	EffectiveAt *time.Time `json:"effective_at"`
	Revision    int        `json:"revision"`
	CreatedAt   time.Time  `json:"created_at"`
}

func (p *planTerms) normalize() bool {
	p.Name = strings.TrimSpace(p.Name)
	return p.Name != "" && utf8.RuneCountInString(p.Name) <= 60 &&
		p.DurationDays >= 1 && p.DurationDays <= 3650 && p.DeviceLimit >= 1 && p.DeviceLimit <= 10 &&
		p.AIBalanceMicros != nil && validBalanceGrant(*p.AIBalanceMicros) &&
		(p.SalePriceMicros == nil || validBalanceGrant(*p.SalePriceMicros)) && p.EraseMS == 0 && p.AIPoints == 0
}

func (s *Service) listPlans(c *gin.Context) {
	q := s.db.WithContext(c.Request.Context()).Model(&LicensePlanVersion{})
	if c.Query("issuable") == "true" {
		q = q.Where("state = ? AND effective_at <= ? AND ai_balance_micros IS NOT NULL", "published", time.Now().UTC())
	}
	if name := strings.TrimSpace(c.Query("name")); name != "" {
		q = q.Where("name = ?", name)
	}
	adminPage[LicensePlanVersion](c, q, "created_at DESC, id DESC")
}

func (s *Service) getPlan(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var item LicensePlanVersion
	if err := s.db.WithContext(c.Request.Context()).Where("id = ?", id).Take(&item).Error; err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, item)
}

func (s *Service) createPlan(c *gin.Context) {
	var terms planTerms
	if !body(c, &terms) {
		return
	}
	if !terms.normalize() {
		fail(c, bad("请检查套餐名称、有效期、设备上限和初始额度"))
		return
	}
	terms.Version = ""
	var item LicensePlanVersion
	status := http.StatusOK
	actor := util.FromUserID(c.Request.Context())
	err := s.tx(c, func(tx *gorm.DB) error {
		var err error
		item, err = once(c, tx, actor, "create_plan", terms, func() (LicensePlanVersion, error) {
			created := LicensePlanVersion{ID: newID(), Terms: terms, State: "draft", Revision: 1}
			created.Terms.Version = newVersion()
			if err := tx.Create(&created).Error; err != nil {
				return created, err
			}
			status = http.StatusCreated
			return created, s.audit(c, tx, created.ID, actor, "create_plan", "", "", created.State)
		})
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, status, item)
}

func (s *Service) changePlan(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var input struct {
		stateInput
		Terms       *planTerms `json:"terms"`
		EffectiveAt *time.Time `json:"effective_at"`
	}
	if !body(c, &input) {
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	if !validReason(input.Reason) {
		fail(c, bad("请填写变更原因，最多 500 字"))
		return
	}
	var item LicensePlanVersion
	err = s.tx(c, func(tx *gorm.DB) error {
		if err := lock(tx).Where("id = ?", id).Take(&item).Error; err != nil {
			return err
		}
		if item.Revision != input.Revision {
			return errConflict
		}
		before := item.State
		switch input.Action {
		case "edit":
			if item.State != "draft" && item.State != "published" {
				return errConflict
			}
			if input.Terms == nil || !input.Terms.normalize() {
				return bad("请检查套餐名称、有效期、设备上限和初始额度")
			}
			if item.State == "published" {
				actor := util.FromUserID(c.Request.Context())
				previous := item
				effective := time.Now().UTC()
				if previous.EffectiveAt != nil && previous.EffectiveAt.After(effective) {
					effective = *previous.EffectiveAt
				}
				input.Terms.Version = newVersion()
				item = LicensePlanVersion{ID: newID(), Terms: *input.Terms, State: "published", EffectiveAt: &effective, Revision: 1}
				if err := tx.Model(&previous).Updates(map[string]any{"state": "retired", "revision": previous.Revision + 1}).Error; err != nil {
					return err
				}
				if err := tx.Create(&item).Error; err != nil {
					return err
				}
				if err := s.audit(c, tx, previous.ID, actor, "replace_plan", input.Reason, previous.Terms.Version, item.Terms.Version); err != nil {
					return err
				}
				return s.audit(c, tx, item.ID, actor, "replace_plan", input.Reason, previous.Terms.Version, item.Terms.Version)
			}
			input.Terms.Version = item.Terms.Version
			item.Terms = *input.Terms
		case "publish":
			if item.State != "draft" || item.Terms.AIBalanceMicros == nil {
				return errConflict
			}
			now := time.Now().UTC()
			if input.EffectiveAt != nil && input.EffectiveAt.After(now) {
				now = input.EffectiveAt.UTC()
			}
			item.EffectiveAt, item.State = &now, "published"
		case "retire":
			if item.State != "published" {
				return errConflict
			}
			item.State = "retired"
		default:
			return bad("套餐操作无效")
		}
		item.Revision++
		if err := tx.Save(&item).Error; err != nil {
			return err
		}
		return s.audit(c, tx, item.ID, util.FromUserID(c.Request.Context()), input.Action+"_plan", input.Reason, before, item.State)
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, item)
}
