package licensing

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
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
	p.Name, p.Version = strings.TrimSpace(p.Name), strings.TrimSpace(p.Version)
	return p.Name != "" && utf8.RuneCountInString(p.Name) <= 60 && p.Version != "" && utf8.RuneCountInString(p.Version) <= 30 &&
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
		fail(c, bad("请检查套餐名称、版本、有效期、设备上限和初始额度"))
		return
	}
	item := LicensePlanVersion{ID: uuid.NewString(), Terms: terms, State: "draft", Revision: 1}
	status := http.StatusCreated
	err := s.tx(c, func(tx *gorm.DB) error {
		result := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "name"}, {Name: "version"}}, DoNothing: true}).Create(&item)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			if err := tx.Where("name = ? AND version = ?", terms.Name, terms.Version).Take(&item).Error; err != nil {
				return err
			}
			if requestFingerprint(item.Terms) != requestFingerprint(terms) || item.State != "draft" {
				return &fault{409, "PLAN_VERSION_EXISTS", "套餐版本已存在"}
			}
			status = http.StatusOK
			return nil
		}
		return s.audit(c, tx, item.ID, util.FromUserID(c.Request.Context()), "create_plan", "", "", item.State)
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
			if item.State != "draft" {
				return errConflict
			}
			if input.Terms == nil || !input.Terms.normalize() ||
				input.Terms.Name != item.Terms.Name || input.Terms.Version != item.Terms.Version {
				return bad("请检查套餐规则，名称与版本编号在创建后固定")
			}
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
