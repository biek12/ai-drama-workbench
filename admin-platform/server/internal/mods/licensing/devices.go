package licensing

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func (s *Service) currentDevices(c *gin.Context) {
	rows := make([]deviceView, 0)
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		if err := tx.Model(&LicenseDevice{}).Where("license_id = ?", p.card.ID).
			Order("bound_at DESC, id DESC").Find(&rows).Error; err != nil {
			return err
		}
		for i := range rows {
			rows[i] = viewDevice(rows[i].LicenseDevice, p.device.ID)
		}
		return nil
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, rows)
}

const (
	unbindRule   = "解绑由管理端人工审核"
	unbindEffect = "批准后该设备的授权会话失效，释放一个设备名额。授权有效期与账本继续保留。"
)

func unbindBlock(tx *gorm.DB, p principal, device LicenseDevice) (string, error) {
	if device.UnboundAt != nil {
		return "设备已解绑", nil
	}
	if cardState(p.card, p.batch, time.Now().UTC()) != "active" {
		return "当前卡密状态不允许申请解绑", nil
	}
	var count int64
	err := tx.Model(&LicenseUnbind{}).Where("device_id = ? AND state = ?", device.ID, "pending").Count(&count).Error
	if err != nil {
		return "", err
	}
	if count > 0 {
		return "该设备已有待审核申请", nil
	}
	return "", nil
}

func (s *Service) unbindEligibility(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var data gin.H
	err = s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		var device LicenseDevice
		if err := tx.Where("id = ? AND license_id = ?", id, p.card.ID).Take(&device).Error; err != nil {
			return err
		}
		reason, err := unbindBlock(tx, p, device)
		data = gin.H{"allowed": reason == "", "blocked_reason": reason, "rule_summary": unbindRule,
			"effect_summary": unbindEffect, "revision": device.Revision}
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, data)
}

func (s *Service) submitUnbind(c *gin.Context) {
	var input struct {
		DeviceID string `json:"device_id"`
		Reason   string `json:"reason"`
		Revision int    `json:"expected_revision"`
	}
	if !body(c, &input) {
		return
	}
	key, err := idempotencyKey(c)
	if err != nil {
		fail(c, err)
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	if !validID(input.DeviceID) || !validReason(input.Reason) {
		fail(c, bad("请选择设备并填写原因，最多 500 字"))
		return
	}
	var item LicenseUnbind
	status := http.StatusOK
	err = s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		card, batch, err := findCard(tx, "id = ?", p.card.ID, true)
		if err != nil {
			return err
		}
		p.card, p.batch = card, batch
		if err := lock(tx).Where("id = ? AND unbound_at IS NULL", p.device.ID).Take(&p.device).Error; err != nil {
			return authError(err)
		}
		if card.Revoked {
			return errAuth
		}
		item, status, err = s.recordUnbind(c, tx, p, input.DeviceID, input.Revision, key, input.Reason, p.device.ID, p.device.ID)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, status, item)
}

func (s *Service) recordUnbind(c *gin.Context, tx *gorm.DB, p principal, deviceID string, revision int, key, reason, applicant, actor string) (LicenseUnbind, int, error) {
	var item LicenseUnbind
	err := tx.Where("applicant_id = ? AND request_key = ?", applicant, key).Take(&item).Error
	if err == nil {
		if item.DeviceID != deviceID || item.Reason != reason {
			return item, 0, &fault{409, "IDEMPOTENCY_CONFLICT", "同一请求编号已使用"}
		}
		return item, http.StatusOK, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return item, 0, err
	}
	var device LicenseDevice
	if err := lock(tx).Where("id = ? AND license_id = ?", deviceID, p.card.ID).Take(&device).Error; err != nil {
		return item, 0, err
	}
	if revision != device.Revision {
		return item, 0, errConflict
	}
	blocked, err := unbindBlock(tx, p, device)
	if err != nil {
		return item, 0, err
	}
	if blocked != "" {
		return item, 0, &fault{409, "UNBIND_BLOCKED", blocked}
	}
	item = LicenseUnbind{ID: uuid.NewString(), LicenseID: p.card.ID, DeviceID: device.ID, ApplicantID: applicant,
		RequestKey: key, Reason: reason, State: "pending", Revision: 1}
	if err := tx.Create(&item).Error; err != nil {
		return item, 0, err
	}
	return item, http.StatusAccepted, s.audit(c, tx, p.card.ID, actor, "request_unbind", reason, "", "pending")
}

func (s *Service) adminSubmitUnbind(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	key, err := idempotencyKey(c)
	if err != nil {
		fail(c, err)
		return
	}
	var input stateInput
	if !body(c, &input) {
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	if !validReason(input.Reason) {
		fail(c, bad("请填写已核实的解绑事由，最多 500 字"))
		return
	}
	var item LicenseUnbind
	var status int
	err = s.tx(c, func(tx *gorm.DB) error {
		var device LicenseDevice
		if err := tx.Where("id = ?", id).Take(&device).Error; err != nil {
			return err
		}
		card, batch, err := findCard(tx, "id = ?", device.LicenseID, true)
		if err != nil {
			return err
		}
		actor := util.FromUserID(c.Request.Context())
		applicant := uuid.NewSHA1(uuid.NameSpaceOID, []byte("admin:"+actor)).String()
		item, status, err = s.recordUnbind(c, tx, principal{card: card, batch: batch}, id, input.Revision, key, input.Reason, applicant, actor)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, status, item)
}

func (s *Service) currentUnbinds(c *gin.Context) {
	rows := make([]LicenseUnbind, 0)
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		return tx.Where("license_id = ?", p.card.ID).Order("created_at DESC, id DESC").Limit(50).Find(&rows).Error
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, rows)
}

func (s *Service) currentUnbind(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var item LicenseUnbind
	err = s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		return tx.Where("id = ? AND license_id = ?", id, p.card.ID).Take(&item).Error
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, item)
}

func (s *Service) listDevices(c *gin.Context) {
	q := s.db.WithContext(c.Request.Context()).Model(&LicenseDevice{})
	for _, name := range []string{"license_id", "key_id"} {
		if id := c.Query(name); id != "" {
			if !validID(id) {
				fail(c, bad("筛选编号无效"))
				return
			}
			q = q.Where(name+" = ?", id)
		}
	}
	if summary := strings.TrimSpace(c.Query("device_summary")); summary != "" {
		q = q.Where("summary = ?", summary)
	}
	if code := strings.ToUpper(strings.TrimSpace(c.Query("device_code"))); code != "" {
		if !deviceCodePattern.MatchString(code) {
			fail(c, bad("设备码格式无效"))
			return
		}
		q = q.Where("device_code = ?", code)
	}
	switch c.Query("state") {
	case "bound":
		q = q.Where("unbound_at IS NULL")
	case "unbound":
		q = q.Where("unbound_at IS NOT NULL")
	case "":
	default:
		fail(c, bad("设备状态无效"))
		return
	}
	q, err := dateRange(q, "last_verified", c.Query("verified_from"), c.Query("verified_before"))
	if err != nil {
		fail(c, err)
		return
	}
	adminPage[LicenseDevice](c, q, "last_verified DESC, id DESC")
}

func (s *Service) getDevice(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var device LicenseDevice
	db := s.db.WithContext(c.Request.Context())
	if err := db.Where("id = ?", id).Take(&device).Error; err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, s.deviceDetails(device))
}

func (s *Service) listUnbinds(c *gin.Context) {
	q := s.db.WithContext(c.Request.Context()).Model(&LicenseUnbind{})
	for _, name := range []string{"license_id", "device_id"} {
		if id := c.Query(name); id != "" {
			if !validID(id) {
				fail(c, bad("筛选编号无效"))
				return
			}
			q = q.Where(name+" = ?", id)
		}
	}
	if state := c.Query("state"); state != "" {
		q = q.Where("state = ?", state)
	}
	q, err := dateRange(q, "created_at", c.Query("created_from"), c.Query("created_before"))
	if err != nil {
		fail(c, err)
		return
	}
	adminPage[LicenseUnbind](c, q, "created_at DESC, id DESC")
}

func (s *Service) getUnbind(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var item LicenseUnbind
	var result gin.H
	err = s.tx(c, func(tx *gorm.DB) error {
		if err := tx.Where("id = ?", id).Take(&item).Error; err != nil {
			return err
		}
		var device LicenseDevice
		if err := tx.Where("id = ?", item.DeviceID).Take(&device).Error; err != nil {
			return err
		}
		card, batch, err := findCard(tx, "id = ?", item.LicenseID, false)
		if err != nil {
			return err
		}
		result = gin.H{"request": item, "device": viewDevice(device, ""), "license": viewCard(card, batch, time.Now().UTC()),
			"rule_summary": unbindRule, "effect_summary": unbindEffect}
		if item.State == "approved" {
			result["applied"] = device.UnboundAt != nil
		}
		return nil
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, result)
}

func closeUnbinds(tx *gorm.DB, column, id, reason string) error {
	return tx.Model(&LicenseUnbind{}).Where(column+" = ? AND state = ?", id, "pending").
		Updates(map[string]any{"state": "closed", "outcome": reason, "revision": gorm.Expr("revision + 1")}).Error
}

func (s *Service) reviewUnbind(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var input stateInput
	if !body(c, &input) {
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	if !validReason(input.Reason) || (input.Action != "approve" && input.Action != "reject") {
		fail(c, bad("请填写审批依据并选择通过或拒绝"))
		return
	}
	var item LicenseUnbind
	err = s.tx(c, func(tx *gorm.DB) error {
		if err := tx.Where("id = ?", id).Take(&item).Error; err != nil {
			return err
		}
		card, _, err := findCard(tx, "id = ?", item.LicenseID, true)
		if err != nil {
			return err
		}
		if err := lock(tx).Where("id = ?", id).Take(&item).Error; err != nil {
			return err
		}
		if card.Revoked || item.State != "pending" || item.Revision != input.Revision {
			return errConflict
		}
		now := time.Now().UTC()
		item.State = "rejected"
		if input.Action == "approve" {
			result := tx.Model(&LicenseDevice{}).Where("id = ? AND unbound_at IS NULL", item.DeviceID).
				Updates(map[string]any{"unbound_at": now, "revision": gorm.Expr("revision + 1")})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return errConflict
			}
			item.State = "approved"
		}
		item.ReviewedBy = util.FromUserID(c.Request.Context())
		item.Outcome, item.Revision, item.UpdatedAt = input.Reason, item.Revision+1, now
		if err := tx.Save(&item).Error; err != nil {
			return err
		}
		return s.audit(c, tx, item.LicenseID, item.ReviewedBy, input.Action+"_unbind", input.Reason, "pending", item.State)
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, item)
}
