package licensing

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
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

type batchInput struct {
	PlanVersionID string    `json:"plan_version_id"`
	Quantity      int       `json:"quantity"`
	ActivateBy    time.Time `json:"activate_by"`
}

type batchView struct {
	LicenseBatch
	Activated     int64            `json:"activated_count"`
	ExportReady   bool             `json:"export_ready" gorm:"-"`
	BalanceGrants []batchGrantView `json:"balance_grants,omitempty" gorm:"-"`
}

func (s *Service) batchQuery(db *gorm.DB) *gorm.DB {
	batches := db.NamingStrategy.TableName("LicenseBatch")
	cards := db.NamingStrategy.TableName("LicenseCard")
	return db.Table(batches + " AS batches").
		Select("batches.id, batches.plan_version_id, batches.plan, batches.quantity, batches.duration_days, batches.device_limit, batches.erase_ms, batches.ai_points, batches.sale_price_micros, batches.ai_balance_micros, batches.activate_by, batches.frozen, batches.revision, batches.export_until, batches.exported_at, batches.created_by, batches.created_at, " +
			"(SELECT COUNT(*) FROM " + cards + " AS cards WHERE cards.batch_id = batches.id AND cards.activated_at IS NOT NULL) AS activated")
}

func dateRange(query *gorm.DB, column, from, until string) (*gorm.DB, error) {
	for _, bound := range []struct{ value, operator string }{{from, " >= "}, {until, " < "}} {
		if bound.value == "" {
			continue
		}
		at, err := time.Parse(time.RFC3339, bound.value)
		if err != nil {
			return nil, bad("日期范围格式无效")
		}
		query = query.Where(column+bound.operator+"?", at.UTC())
	}
	return query, nil
}

func (s *Service) listBatches(c *gin.Context) {
	q := s.batchQuery(s.db.WithContext(c.Request.Context()))
	if id := c.Query("batch_id"); id != "" {
		if !validID(id) {
			fail(c, bad("批次编号无效"))
			return
		}
		q = q.Where("batches.id = ?", id)
	}
	if plan := strings.TrimSpace(c.Query("plan_version")); plan != "" {
		q = q.Where("batches.plan = ?", plan)
	}
	switch c.Query("state") {
	case "available":
		q = q.Where("batches.frozen = ? AND batches.activate_by > ?", false, time.Now().UTC())
	case "frozen":
		q = q.Where("batches.frozen = ?", true)
	case "closed":
		q = q.Where("batches.frozen = ? AND batches.activate_by <= ?", false, time.Now().UTC())
	case "":
	default:
		fail(c, bad("批次状态无效"))
		return
	}
	q, err := dateRange(q, "batches.created_at", c.Query("created_from"), c.Query("created_before"))
	if err != nil {
		fail(c, err)
		return
	}
	adminPage[batchView](c, q, "batches.created_at DESC, batches.id DESC")
}

func (s *Service) getBatch(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var result batchView
	db := s.db.WithContext(c.Request.Context())
	if err := s.batchQuery(db).Where("batches.id = ?", id).Take(&result).Error; err != nil {
		fail(c, err)
		return
	}
	if err := batchGrantHistory(db, id, &result.BalanceGrants); err != nil {
		fail(c, err)
		return
	}
	result.ExportReady = result.ExportedAt == nil && time.Now().Before(result.ExportUntil)
	respond(c, http.StatusOK, result)
}

func (s *Service) cardDigest(key string) string {
	return hex.EncodeToString(s.mac("card", key))
}

func (s *Service) exportCipher() (cipher.AEAD, error) {
	block, err := aes.NewCipher(s.mac("batch-export", "v1"))
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (s *Service) sealExport(id string, codes []string) ([]byte, error) {
	aead, err := s.exportCipher()
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(codes)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, aead.NonceSize())
	rand.Read(nonce)
	return aead.Seal(nonce, nonce, data, []byte(id)), nil
}

func (s *Service) readExport(batch LicenseBatch) ([]string, error) {
	aead, err := s.exportCipher()
	if err != nil {
		return nil, err
	}
	n := aead.NonceSize()
	if len(batch.ExportPayload) <= n {
		return nil, fmt.Errorf("invalid export payload")
	}
	data, err := aead.Open(nil, batch.ExportPayload[:n], batch.ExportPayload[n:], []byte(batch.ID))
	if err != nil {
		return nil, err
	}
	var codes []string
	err = json.Unmarshal(data, &codes)
	return codes, err
}

func (s *Service) createBatch(c *gin.Context) {
	var input batchInput
	if !body(c, &input) {
		return
	}
	key, err := idempotencyKey(c)
	if err != nil {
		fail(c, err)
		return
	}
	now := time.Now().UTC()
	input.ActivateBy = input.ActivateBy.UTC()
	if !validID(input.PlanVersionID) || input.Quantity < 1 || input.Quantity > 200 {
		fail(c, bad("请选择套餐版本，发码数量为 1 至 200 张"))
		return
	}

	actor := util.FromUserID(c.Request.Context())
	digest := requestFingerprint(input)
	var batch LicenseBatch
	loadExisting := func(tx *gorm.DB) error {
		if err := tx.Omit("ExportPayload").Where("created_by = ? AND request_key = ?", actor, key).Take(&batch).Error; err != nil {
			return err
		}
		if batch.RequestDigest != digest {
			return &fault{409, "IDEMPOTENCY_CONFLICT", "同一请求编号已用于其他批次参数"}
		}
		return nil
	}
	status := http.StatusOK
	err = s.tx(c, func(tx *gorm.DB) error {
		if err := loadExisting(tx); !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if !now.Before(input.ActivateBy) || input.ActivateBy.After(now.AddDate(10, 0, 0)) {
			return bad("激活截止时间应晚于当前时间且在十年内")
		}
		var plan LicensePlanVersion
		if err := lock(tx).Where("id = ? AND state = ? AND effective_at <= ?", input.PlanVersionID, "published", now).Take(&plan).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return &fault{409, "PLAN_UNAVAILABLE", "套餐版本当前不可用于发码"}
			}
			return err
		}
		terms := plan.Terms
		if terms.AIBalanceMicros == nil {
			return &fault{409, "PLAN_BALANCE_REQUIRED", "请使用已配置人民币 AI 余额的套餐发卡"}
		}
		batch = LicenseBatch{
			ID: uuid.NewString(), PlanVersionID: plan.ID, Plan: terms.Name + " / " + terms.Version, Quantity: input.Quantity, DurationDays: terms.DurationDays,
			DeviceLimit: terms.DeviceLimit, SalePriceMicros: terms.SalePriceMicros, AIBalanceMicros: terms.AIBalanceMicros, ActivateBy: input.ActivateBy,
			ExportUntil: now.Add(30 * time.Minute), Revision: 1, CreatedBy: actor, RequestKey: key, RequestDigest: digest, CreatedAt: now,
		}
		codes := make([]string, input.Quantity)
		cards := make([]LicenseCard, input.Quantity)
		secrets := make([]LicenseCardSecret, input.Quantity)
		for i := range cards {
			random := make([]byte, 20)
			rand.Read(random)
			code := base32.StdEncoding.EncodeToString(random)
			codes[i] = formatCode(code)
			cards[i] = LicenseCard{ID: uuid.NewString(), BatchID: batch.ID, Masked: "DR-****-" + code[len(code)-6:],
				KeyDigest: s.cardDigest(code), Revision: 1, CreatedAt: now}
			secret, err := s.sealCardSecret(cards[i].ID, code)
			if err != nil {
				return err
			}
			secrets[i] = secret
		}
		payload, err := s.sealExport(batch.ID, codes)
		if err != nil {
			return err
		}
		batch.ExportPayload = payload
		result := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "created_by"}, {Name: "request_key"}}, DoNothing: true}).Create(&batch)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return loadExisting(tx)
		}
		if err := tx.CreateInBatches(cards, 50).Error; err != nil {
			return err
		}
		if err := tx.CreateInBatches(secrets, 50).Error; err != nil {
			return err
		}
		status = http.StatusCreated
		return s.audit(c, tx, batch.ID, actor, "create_batch", "", "", "created")
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, status, batch)
}

func (s *Service) exportBatch(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var codes []string
	err = s.tx(c, func(tx *gorm.DB) error {
		var batch LicenseBatch
		if err := lock(tx).Where("id = ?", id).Take(&batch).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		if batch.ExportedAt != nil || !now.Before(batch.ExportUntil) {
			return &fault{409, "EXPORT_UNAVAILABLE", "卡密已导出或导出窗口已过期"}
		}
		codes, err = s.readExport(batch)
		if err != nil {
			return err
		}
		if err := s.restoreBatchSecrets(tx, id, codes); err != nil {
			return err
		}
		if err := tx.Model(&batch).Updates(map[string]any{"export_payload": nil, "exported_at": now}).Error; err != nil {
			return err
		}
		return s.audit(c, tx, id, util.FromUserID(c.Request.Context()), "export_batch", "", "ready", "exported")
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, gin.H{"codes": codes})
}

type stateInput struct {
	Action   string `json:"action"`
	Reason   string `json:"reason"`
	Revision int    `json:"expected_revision"`
}

func validReason(reason string) bool {
	return reason != "" && utf8.RuneCountInString(reason) <= 500
}

func (s *Service) changeBatch(c *gin.Context) {
	var input stateInput
	if !body(c, &input) {
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	if !validReason(input.Reason) || (input.Action != "freeze" && input.Action != "restore") {
		fail(c, bad("请填写变更原因并选择冻结或恢复"))
		return
	}

	var batch LicenseBatch
	err = s.tx(c, func(tx *gorm.DB) error {
		if err := lock(tx).Omit("ExportPayload").Where("id = ?", id).Take(&batch).Error; err != nil {
			return err
		}
		if batch.Revision != input.Revision || batch.Frozen == (input.Action == "freeze") {
			return errConflict
		}
		before, after := "available", "frozen"
		batch.Frozen = !batch.Frozen
		if !batch.Frozen {
			before, after = after, before
		}
		batch.Revision++
		if err := tx.Model(&batch).Updates(map[string]any{"frozen": batch.Frozen, "revision": batch.Revision}).Error; err != nil {
			return err
		}
		return s.audit(c, tx, id, util.FromUserID(c.Request.Context()), input.Action+"_batch", input.Reason, before, after)
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, batch)
}

func (s *Service) listCards(c *gin.Context) {
	db := s.db.WithContext(c.Request.Context())
	cards := db.NamingStrategy.TableName("LicenseCard")
	batches := db.NamingStrategy.TableName("LicenseBatch")
	devices := db.NamingStrategy.TableName("LicenseDevice")
	now := time.Now().UTC()
	q := db.Table(cards+" AS cards").
		Joins("JOIN "+batches+" AS batches ON batches.id = cards.batch_id").
		Select(`cards.id, cards.batch_id, cards.masked, cards.frozen, cards.revoked, cards.activated_at,
			cards.valid_until, cards.revision, cards.created_at, batches.plan, batches.activate_by, batches.device_limit,
			batches.frozen AS batch_frozen,
			(SELECT COUNT(*) FROM `+devices+` AS devices WHERE devices.license_id = cards.id AND devices.unbound_at IS NULL) AS binding_count,
			CASE
				WHEN cards.revoked THEN 'revoked'
				WHEN cards.frozen OR batches.frozen THEN 'frozen'
				WHEN cards.valid_until IS NULL AND batches.activate_by <= ? THEN 'activation_expired'
				WHEN cards.valid_until IS NULL THEN 'unused'
				WHEN cards.valid_until <= ? THEN 'expired' ELSE 'active' END AS state`, now, now)
	if id := c.Query("batch_id"); id != "" {
		if !validID(id) {
			fail(c, bad("批次编号无效"))
			return
		}
		q = q.Where("cards.batch_id = ?", id)
	}
	if masked := strings.ToUpper(strings.TrimSpace(c.Query("masked_license"))); masked != "" {
		masked = strings.TrimPrefix(masked, "DR-****-")
		if len(masked) != 6 || strings.Trim(masked, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") != "" {
			fail(c, bad("请输入卡密掩码或末六位"))
			return
		}
		q = q.Where("cards.masked = ?", "DR-****-"+masked)
	}
	q, err := dateRange(q, "cards.valid_until", c.Query("expires_from"), c.Query("expires_before"))
	if err != nil {
		fail(c, err)
		return
	}
	rows := db.Table("(?) AS listed_cards", q)
	if state := c.Query("state"); state != "" {
		rows = rows.Where("state = ?", state)
	}
	adminPage[cardView](c, rows, "created_at DESC, id DESC")
}

func (s *Service) getCard(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var result gin.H
	err = s.tx(c, func(tx *gorm.DB) error {
		card, batch, err := findCard(tx, "id = ?", id, false)
		if err != nil {
			return err
		}
		devices := make([]deviceView, 0)
		if err := tx.Model(&LicenseDevice{}).Where("license_id = ?", id).
			Order("bound_at DESC, id DESC").Find(&devices).Error; err != nil {
			return err
		}
		for i := range devices {
			devices[i] = viewDevice(devices[i].LicenseDevice, "")
		}
		balances, err := walletSummary(tx, id)
		if err != nil {
			return err
		}
		var secretCount int64
		if err := tx.Model(&LicenseCardSecret{}).Where("license_id = ?", id).Count(&secretCount).Error; err != nil {
			return err
		}
		result = gin.H{"license": viewCard(card, batch, time.Now().UTC()), "wallets": balances, "devices": devices,
			"copy_available": secretCount == 1}
		return nil
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, result)
}

func (s *Service) changeCard(c *gin.Context) {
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
	if !validReason(input.Reason) {
		fail(c, bad("请填写变更原因，最多 500 字"))
		return
	}
	now := time.Now().UTC()
	var summary cardView
	err = s.tx(c, func(tx *gorm.DB) error {
		card, batch, err := findCard(tx, "id = ?", id, true)
		if err != nil {
			return err
		}
		if card.Revision != input.Revision || card.Revoked {
			return errConflict
		}
		before := cardState(card, batch, now)
		switch input.Action {
		case "freeze":
			if card.Frozen {
				return errConflict
			}
			card.Frozen = true
		case "restore":
			if !card.Frozen {
				return errConflict
			}
			card.Frozen = false
		case "revoke":
			card.Revoked = true
		default:
			return bad("授权操作无效")
		}
		card.Revision++
		if err := tx.Model(&card).Updates(map[string]any{"frozen": card.Frozen, "revoked": card.Revoked, "revision": card.Revision}).Error; err != nil {
			return err
		}
		if card.Revoked {
			if err := closeUnbinds(tx, "license_id", id, "授权已撤销"); err != nil {
				return err
			}
		}
		summary = viewCard(card, batch, now)
		return s.audit(c, tx, id, util.FromUserID(c.Request.Context()), input.Action+"_card", input.Reason, before, summary.State)
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, summary)
}

func (s *Service) listEvents(c *gin.Context) {
	q := s.db.WithContext(c.Request.Context()).Model(&LicenseEvent{})
	if id := c.Query("subject_id"); id != "" {
		if !validID(id) {
			fail(c, bad("对象编号无效"))
			return
		}
		q = q.Where("subject_id = ?", id)
	}

	for _, name := range []string{"actor", "action"} {
		if value := c.Query(name); value != "" {
			q = q.Where(name+" = ?", value)
		}
	}
	q, err := dateRange(q, "created_at", c.Query("created_from"), c.Query("created_before"))
	if err != nil {
		fail(c, err)
		return
	}
	adminPage[LicenseEvent](c, q, "created_at DESC, id DESC")
}

func (s *Service) getEvent(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var item LicenseEvent
	if err := s.db.WithContext(c.Request.Context()).Where("id = ?", id).Take(&item).Error; err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, item)
}
