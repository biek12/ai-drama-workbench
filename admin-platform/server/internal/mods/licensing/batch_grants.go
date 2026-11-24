package licensing

import (
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type LicenseBatchGrant struct {
	ID           string    `gorm:"type:uuid;primaryKey" json:"batch_grant_id"`
	BatchID      string    `gorm:"type:uuid;index;not null" json:"batch_id"`
	Kind         string    `gorm:"size:24" json:"kind"`
	Scope        string    `gorm:"size:24" json:"scope"`
	AmountMicros int64     `json:"amount_micros"`
	ValidityDays int       `json:"validity_days"`
	Reason       string    `gorm:"size:500" json:"reason"`
	CreatedBy    string    `gorm:"size:40" json:"created_by"`
	CreatedAt    time.Time `json:"created_at"`
}

type LicenseBatchGrantRecipient struct {
	ID         string `gorm:"type:uuid;primaryKey"`
	GrantID    string `gorm:"type:uuid;not null;uniqueIndex:license_batch_grant_card"`
	LicenseID  string `gorm:"type:uuid;not null;uniqueIndex:license_batch_grant_card;index"`
	CreditedAt *time.Time
}

type batchGrantView struct {
	LicenseBatchGrant
	CreditedCount int `json:"credited_count"`
	PendingCount  int `json:"pending_count"`
	SkippedCount  int `json:"skipped_count"`
}

func batchGrantHistory(db *gorm.DB, id string, rows *[]batchGrantView) error {
	grants := db.NamingStrategy.TableName("LicenseBatchGrant")
	recipients := db.NamingStrategy.TableName("LicenseBatchGrantRecipient")
	cards := db.NamingStrategy.TableName("LicenseCard")
	batches := db.NamingStrategy.TableName("LicenseBatch")
	now := time.Now().UTC()
	return db.Table(grants+" AS grants").
		Select(`grants.*,
			COUNT(recipients.credited_at) AS credited_count,
			SUM(CASE WHEN recipients.credited_at IS NULL AND cards.revoked = ? AND batches.activate_by > ? THEN 1 ELSE 0 END) AS pending_count,
			SUM(CASE WHEN recipients.credited_at IS NULL AND (cards.revoked = ? OR batches.activate_by <= ?) THEN 1 ELSE 0 END) AS skipped_count`,
			false, now, true, now).
		Joins("JOIN "+recipients+" AS recipients ON recipients.grant_id = grants.id").
		Joins("JOIN "+cards+" AS cards ON cards.id = recipients.license_id").
		Joins("JOIN "+batches+" AS batches ON batches.id = grants.batch_id").
		Where("grants.batch_id = ?", id).Group("grants.id").
		Order("grants.created_at DESC, grants.id DESC").Find(rows).Error
}

func (s *Service) grantBatchBalance(c *gin.Context) {
	type payload struct {
		Kind         string `json:"kind"`
		Scope        string `json:"scope"`
		AmountMicros int64  `json:"amount_micros"`
		ValidityDays int    `json:"validity_days"`
		Reason       string `json:"reason"`
	}
	adminMutation(s, c, "batch_balance", func(tx *gorm.DB, actor string, input payload) (batchGrantView, error) {
		var result batchGrantView
		input.Reason = strings.TrimSpace(input.Reason)
		if (input.Kind != "batch_gift" && input.Kind != "batch_compensation") ||
			(input.Scope != "activated" && input.Scope != "including_unused") ||
			input.AmountMicros <= 0 || !validBalanceGrant(input.AmountMicros) ||
			input.ValidityDays < 1 || input.ValidityDays > 3650 || !validReason(input.Reason) {
			return result, bad("请检查发放类型、范围、每卡金额、有效天数和原因")
		}
		var batch LicenseBatch
		id, err := pathID(c)
		if err != nil {
			return result, err
		}
		// Activation and card state changes take the batch lock before the card and wallet.
		if err := lock(tx).Omit("ExportPayload").Where("id = ?", id).Take(&batch).Error; err != nil {
			return result, err
		}
		now := time.Now().UTC()
		query := tx.Where("batch_id = ? AND revoked = ?", id, false)
		if input.Scope == "including_unused" && now.Before(batch.ActivateBy) {
			query = query.Where("(activated_at IS NULL OR valid_until > ?)", now)
		} else {
			query = query.Where("activated_at IS NOT NULL AND valid_until > ?", now)
		}
		var cards []LicenseCard
		if err := query.Order("id").Find(&cards).Error; err != nil {
			return result, err
		}
		if len(cards) == 0 {
			return result, &fault{409, "NO_ELIGIBLE_CARDS", "此批次没有符合发放范围的卡密"}
		}
		grant := LicenseBatchGrant{ID: newID(), BatchID: id, Kind: input.Kind, Scope: input.Scope,
			AmountMicros: input.AmountMicros, ValidityDays: input.ValidityDays, Reason: input.Reason, CreatedBy: actor, CreatedAt: now}
		if err := tx.Create(&grant).Error; err != nil {
			return result, err
		}
		result.LicenseBatchGrant = grant
		recipients := make([]LicenseBatchGrantRecipient, 0, len(cards))
		for _, card := range cards {
			recipient := LicenseBatchGrantRecipient{ID: newID(), GrantID: grant.ID, LicenseID: card.ID}
			if card.ActivatedAt == nil {
				result.PendingCount++
			} else {
				if err := creditBatchBalance(tx, recipient, grant, card, batch, now); err != nil {
					return result, err
				}
				recipient.CreditedAt = &now
				result.CreditedCount++
			}
			recipients = append(recipients, recipient)
		}
		if err := tx.CreateInBatches(recipients, 50).Error; err != nil {
			return result, err
		}
		return result, s.audit(c, tx, id, actor, grant.Kind, grant.Reason, "", grant.ID)
	})
}

func creditBatchBalance(tx *gorm.DB, recipient LicenseBatchGrantRecipient, grant LicenseBatchGrant, card LicenseCard, batch LicenseBatch, now time.Time) error {
	wallet, err := aiWallet(tx, card.ID)
	if err != nil {
		return err
	}
	expires := now.AddDate(0, 0, grant.ValidityDays)
	if card.ValidUntil.Before(expires) {
		expires = *card.ValidUntil
	}
	_, err = creditAIBalance(tx, wallet, grant.Kind, recipient.ID, batch.Plan, grant.AmountMicros, expires, now)
	return err
}

func grantPendingBatchBalance(tx *gorm.DB, card LicenseCard, batch LicenseBatch, now time.Time) error {
	var recipients []LicenseBatchGrantRecipient
	if err := tx.Where("license_id = ? AND credited_at IS NULL", card.ID).Order("id").Find(&recipients).Error; err != nil {
		return err
	}
	for _, recipient := range recipients {
		var grant LicenseBatchGrant
		if err := tx.Where("id = ?", recipient.GrantID).Take(&grant).Error; err != nil {
			return err
		}
		if err := creditBatchBalance(tx, recipient, grant, card, batch, now); err != nil {
			return err
		}
		if err := tx.Model(&recipient).Update("credited_at", now).Error; err != nil {
			return err
		}
	}
	return nil
}
