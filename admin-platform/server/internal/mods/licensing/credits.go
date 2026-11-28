package licensing

import (
	"context"
	"crypto/rand"
	"encoding/base32"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"
)

type RedemptionBatch struct {
	ID                  string     `gorm:"type:uuid;primaryKey" json:"batch_id"`
	Name                string     `gorm:"size:80" json:"name"`
	PlanVersionID       *string    `gorm:"type:uuid;index" json:"plan_version_id,omitempty"`
	PlanVersion         string     `gorm:"size:100" json:"plan_version"`
	Quantity            int        `json:"quantity"`
	EraseMS             int64      `json:"erase_ms"`
	AIPoints            int64      `json:"ai_point"`
	AIBalanceMicros     *int64     `json:"ai_balance_micros,omitempty"`
	BalanceDurationDays int        `json:"balance_duration_days,omitempty"`
	State               string     `gorm:"size:16;index" json:"state"`
	ExpiresAt           time.Time  `gorm:"index" json:"expires_at"`
	ExportUntil         time.Time  `json:"export_until"`
	ExportedAt          *time.Time `json:"exported_at,omitempty"`
	ExportPayload       []byte     `json:"-"`
	CreatedBy           string     `gorm:"size:64" json:"created_by"`
	Revision            int        `json:"revision"`
	CreatedAt           time.Time  `gorm:"index" json:"created_at"`
}

type RedemptionCode struct {
	ID         string     `gorm:"type:uuid;primaryKey" json:"redemption_id"`
	BatchID    string     `gorm:"type:uuid;index" json:"batch_id"`
	Digest     string     `gorm:"size:64;uniqueIndex" json:"-"`
	Masked     string     `gorm:"size:16" json:"masked_code"`
	LicenseID  *string    `gorm:"type:uuid;index" json:"license_id,omitempty"`
	RedeemedAt *time.Time `json:"redeemed_at,omitempty"`
}

func (s *Service) createRedemptionBatch(c *gin.Context) {
	type payload struct {
		Name                string    `json:"name"`
		AIBalanceMicros     *int64    `json:"ai_balance_micros"`
		BalanceDurationDays int       `json:"balance_duration_days"`
		Quantity            int       `json:"quantity"`
		ExpiresAt           time.Time `json:"expires_at"`
		Reason              string    `json:"reason"`
	}
	adminMutation(s, c, "redemption_batch", func(tx *gorm.DB, actor string, input payload) (RedemptionBatch, error) {
		var result RedemptionBatch
		now := time.Now().UTC()
		reason := strings.TrimSpace(input.Reason)
		if !boundedText(input.Name, 80) || (reason != "" && !validReason(reason)) ||
			input.AIBalanceMicros == nil || *input.AIBalanceMicros <= 0 || !validBalanceGrant(*input.AIBalanceMicros) ||
			input.BalanceDurationDays < 1 || input.BalanceDurationDays > 3650 ||
			input.Quantity < 1 || input.Quantity > 200 || !now.Before(input.ExpiresAt) || input.ExpiresAt.After(now.AddDate(10, 0, 0)) {
			return result, bad("请检查充值金额、到账后有效天数、发码数量和兑换截止时间")
		}
		result = RedemptionBatch{ID: newID(), Name: strings.TrimSpace(input.Name), Quantity: input.Quantity,
			AIBalanceMicros: input.AIBalanceMicros, BalanceDurationDays: input.BalanceDurationDays,
			State: "available", ExpiresAt: input.ExpiresAt.UTC(), ExportUntil: now.Add(30 * time.Minute), CreatedBy: actor, Revision: 1}
		codes := make([]string, input.Quantity)
		records := make([]RedemptionCode, input.Quantity)
		for i := range codes {
			raw := make([]byte, 20)
			rand.Read(raw)
			text := base32.StdEncoding.EncodeToString(raw)
			codes[i] = "RC-" + text
			records[i] = RedemptionCode{ID: newID(), BatchID: result.ID, Digest: hash(string(s.mac("redemption", text))), Masked: "RC-****-" + text[len(text)-6:]}
		}
		var err error
		result.ExportPayload, err = s.sealExport(result.ID, codes)
		if err != nil {
			return result, err
		}
		if err := tx.Create(&result).Error; err != nil {
			return result, err
		}
		if err := tx.CreateInBatches(records, 50).Error; err != nil {
			return result, err
		}
		return result, s.audit(c, tx, result.ID, actor, "create_redemption_batch", reason, "", result.State)
	})
}

func (s *Service) redemptionBatch(c *gin.Context) {
	db := s.db.WithContext(c.Request.Context())
	item, err := findRecord[RedemptionBatch](db.Omit("export_payload"), c)
	if err != nil {
		fail(c, err)
		return
	}
	var codes []RedemptionCode
	if err := db.Where("batch_id = ?", item.ID).Order("id").Find(&codes).Error; err != nil {
		fail(c, err)
		return
	}
	counts := map[string]int{"available": 0, "redeemed": 0, "expired": 0, "void": 0}
	now := time.Now().UTC()
	for _, code := range codes {
		switch {
		case code.RedeemedAt != nil:
			counts["redeemed"]++
		case item.State == "void":
			counts["void"]++
		case !now.Before(item.ExpiresAt):
			counts["expired"]++
		default:
			counts["available"]++
		}
	}
	complete(c, struct {
		RedemptionBatch
		Codes       []RedemptionCode `json:"codes"`
		Counts      map[string]int   `json:"counts"`
		ExportReady bool             `json:"export_ready"`
	}{
		item, codes, counts, item.State == "available" && item.ExportedAt == nil && now.Before(item.ExportUntil) && now.Before(item.ExpiresAt),
	}, nil)
}

func (s *Service) exportRedemption(c *gin.Context) {
	var codes []string
	err := s.tx(c, func(tx *gorm.DB) error {
		item, err := findRecord[RedemptionBatch](lock(tx), c)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		if item.ExportedAt != nil || !now.Before(item.ExportUntil) || !now.Before(item.ExpiresAt) || item.State != "available" {
			return &fault{409, "EXPORT_UNAVAILABLE", "批次已导出、已作废或导出窗口已过期"}
		}
		codes, err = s.readExport(LicenseBatch{ID: item.ID, ExportPayload: item.ExportPayload})
		if err != nil {
			return err
		}
		if err := saveRevision(tx, &item, item.Revision, map[string]any{"export_payload": nil, "exported_at": now}); err != nil {
			return err
		}
		return s.audit(c, tx, item.ID, util.FromUserID(c.Request.Context()), "export_redemption", "", "ready", "exported")
	})
	complete(c, gin.H{"codes": codes}, err)
}

func (s *Service) voidRedemption(c *gin.Context) {
	adminMutation(s, c, "void_redemption", func(tx *gorm.DB, actor string, input stateInput) (RedemptionBatch, error) {
		item, err := findRecord[RedemptionBatch](lock(tx), c)
		if err != nil {
			return item, err
		}
		if !validReason(strings.TrimSpace(input.Reason)) {
			return item, bad("请填写作废原因")
		}
		if item.State != "available" || item.Revision != input.Revision {
			return item, errConflict
		}
		if err := saveRevision(tx, &item, item.Revision, map[string]any{"state": "void", "export_payload": nil}); err != nil {
			return item, err
		}
		item.State, item.Revision = "void", item.Revision+1
		return item, s.audit(c, tx, item.ID, actor, "void_redemption", strings.TrimSpace(input.Reason), "available", item.State)
	})
}

func (s *Service) redeemCredit(c *gin.Context) {
	type payload struct {
		Code string `json:"redemption_code"`
	}
	desktopMutation(s, c, "redeem_credit", func(tx *gorm.DB, p principal, input payload) (gin.H, error) {
		p, err := requireActive(tx, p)
		if err != nil {
			return nil, err
		}
		code, ok := strings.CutPrefix(strings.ToUpper(strings.TrimSpace(input.Code)), "RC-")
		if !ok || len(code) != 32 {
			return nil, bad("充值码无效或不可用")
		}
		digest := hash(string(s.mac("redemption", code)))
		var item RedemptionCode
		if err := tx.Where("digest = ?", digest).Take(&item).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, bad("充值码无效或不可用")
			}
			return nil, err
		}
		var batch RedemptionBatch
		if err := lock(tx).Where("id = ?", item.BatchID).Take(&batch).Error; err != nil {
			return nil, err
		}
		if err := tx.Where("id = ?", item.ID).Take(&item).Error; err != nil {
			return nil, err
		}
		now := time.Now().UTC()
		entries := make([]LicenseLedgerEntry, 0, 2)
		if item.RedeemedAt != nil && item.LicenseID != nil && *item.LicenseID == p.card.ID {
			if err := tx.Where("source_id = ? AND license_id = ?", item.ID, p.card.ID).Order("unit").Find(&entries).Error; err != nil {
				return nil, err
			}
		} else {
			if item.RedeemedAt != nil || batch.State != "available" || !now.Before(batch.ExpiresAt) {
				return nil, bad("充值码无效或不可用")
			}
			if batch.AIBalanceMicros == nil || batch.BalanceDurationDays < 1 {
				return nil, &fault{409, "LEGACY_REDEMPTION_CODE", "该充值码使用旧额度，请联系发码方核对"}
			}
			if err := tx.Model(&item).Updates(map[string]any{"redeemed_at": now, "license_id": p.card.ID}).Error; err != nil {
				return nil, err
			}
			wallet, err := aiWallet(tx, p.card.ID)
			if err != nil {
				return nil, err
			}
			entry, err := creditAIBalance(tx, wallet, "redemption", item.ID, batch.Name, *batch.AIBalanceMicros,
				now.AddDate(0, 0, batch.BalanceDurationDays), now)
			if err != nil {
				return nil, err
			}
			entries = append(entries, entry)
			if err := s.audit(c, tx, item.ID, p.card.ID, "redeem_credit", "", "available", "redeemed"); err != nil {
				return nil, err
			}
		}
		wallets, err := walletSummary(tx, p.card.ID)
		return gin.H{"redemption_id": item.ID, "state": "redeemed", "credit_entries": entries, "balances": wallets}, err
	})
}

func upsertReconciliation(tx *gorm.DB, job AIJob, cause string) error {
	var existing ReconciliationCase
	result := tx.Where("job_id = ?", job.ID).Limit(1).Find(&existing)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 0 {
		return saveRevision(tx, &existing, existing.Revision, map[string]any{"state": "pending", "cause": cause})
	}
	item := ReconciliationCase{ID: newID(), JobID: job.ID, TaskID: job.TaskID, LicenseID: job.LicenseID, OriginalEntryID: job.ReservationID,
		State: "pending", Cause: cause, Revision: 1}
	return tx.Create(&item).Error
}

func (s *Service) reviewAI(c *gin.Context) {
	type reviewInput struct {
		stateInput
		CostMicros *int64 `json:"cost_micros,omitempty"`
	}
	var received claimedAttempt
	adminMutation(s, c, "review_ai", func(tx *gorm.DB, actor string, input reviewInput) (AIJob, error) {
		job, err := findRecord[AIJob](tx, c)
		if err != nil {
			return job, err
		}
		task, err := loadTask(tx, job.TaskID, "", true)
		if err != nil {
			return job, err
		}
		job, err = findRecord[AIJob](tx, c)
		if err != nil {
			return job, err
		}
		if job.Revision != input.Revision {
			return job, errConflict
		}
		reason := strings.TrimSpace(input.Reason)
		if !validReason(reason) {
			return job, bad("请填写复核依据")
		}
		before := job.State
		switch input.Action {
		case "poll_received":
			if job.State != "running" || job.ExecutionAdapter != volcArkResponses {
				return job, errConflict
			}
			var attempt AIAttempt
			if err := tx.Where("job_id = ?", job.ID).Order("number DESC").Take(&attempt).Error; err != nil {
				return job, err
			}
			now := time.Now().UTC()
			if attempt.State != "running" || attempt.LastError != "configuration_missing" ||
				!attempt.SubmitStarted || !artifactReference.MatchString(attempt.ProviderJobID) || attempt.NextCheck.After(now.Add(5*time.Second)) {
				return job, errConflict
			}
			var provider AIProvider
			if err := tx.Where("id = ?", job.ProviderID).Take(&provider).Error; err != nil {
				return job, err
			}
			if _, _, ok := s.nativeSettings(provider); !ok {
				return job, &fault{409, "PROVIDER_CONFIG_MISSING", "本机工作台缺少查询该方舟回执的供应商配置"}
			}
			// Claim the same receipt before the transaction commits so a queue worker cannot take this poll.
			attempt.NextCheck = now.Truncate(time.Millisecond).Add(5 * time.Minute)
			if err := tx.Model(&attempt).Update("next_check", attempt.NextCheck).Error; err != nil {
				return job, err
			}
			received = claimedAttempt{attempt: attempt, job: job, provider: provider}
			return job.withCostEvidence(), s.audit(c, tx, job.ID, actor, "poll_received_ai", reason, before, job.State)
		case "confirm_cost":
			if job.Billing == nil || job.State != "succeeded" && job.State != "failed" && job.State != "canceled" && job.State != "reconciling" {
				return job, errConflict
			}
			if input.CostMicros == nil || *input.CostMicros < 0 || *input.CostMicros > aiMaxCost {
				return job, bad("请输入人民币供应商实际成本")
			}
			job = job.withCostEvidence()
			previous := ""
			if job.hasActualCost() {
				previous = strconv.FormatInt(*job.CostMicros, 10)
			}
			job.CostMicros, job.CostSource, job.Currency = input.CostMicros, "invoice", aiCurrency
			job.updateMargin()
			if job.CostRate != nil && (job.EstimatedCostMicros != nil && *input.CostMicros > *job.EstimatedCostMicros ||
				job.SettledAmount != nil && *input.CostMicros > *job.SettledAmount) {
				if err := blockAIModelCost(tx, job, "provider_budget_exceeded"); err != nil {
					return job, err
				}
			}
			if err := saveRevision(tx, &job, job.Revision, job.financeUpdates()); err != nil {
				return job, err
			}
			job.Revision = input.Revision + 1
			return job, s.audit(c, tx, job.ID, actor, "confirm_ai_cost", reason, previous, strconv.FormatInt(*job.CostMicros, 10))
		case "check":
			if job.State != "reconciling" {
				return job, errConflict
			}
			var attempt AIAttempt
			if err := tx.Where("job_id = ?", job.ID).Order("number DESC").Take(&attempt).Error; err != nil {
				return job, err
			}
			job.State = "running"
			now := time.Now().UTC()
			if err := tx.Model(&attempt).Updates(map[string]any{"state": "running", "next_check": now, "deadline": now}).Error; err != nil {
				return job, err
			}
			if err := saveRevision(tx, &job, job.Revision, map[string]any{"state": job.State}); err != nil {
				return job, err
			}
			job.Revision = input.Revision + 1
			if err := refreshTask(tx, task); err != nil {
				return job, err
			}
		case "dispute":
			if job.State != "succeeded" || job.Amount == 0 {
				return job, errConflict
			}
			var settled LicenseLedgerEntry
			if err := tx.Where("source_id = ? AND kind = ?", job.ID, "settle").Take(&settled).Error; err != nil {
				return job, err
			}
			caseRow := ReconciliationCase{ID: newID(), JobID: job.ID, TaskID: job.TaskID, LicenseID: job.LicenseID, OriginalEntryID: &settled.ID,
				State: "pending", Cause: "user_dispute", Revision: 1}
			var existing ReconciliationCase
			result := tx.Where("job_id = ?", job.ID).Limit(1).Find(&existing)
			if result.Error != nil {
				return job, result.Error
			}
			if result.RowsAffected == 0 {
				if err := tx.Create(&caseRow).Error; err != nil {
					return job, err
				}
			} else {
				if existing.Resolution != "provider_verified" {
					return job, errConflict
				}
				if err := saveRevision(tx, &existing, existing.Revision, map[string]any{"state": "pending", "cause": "user_dispute",
					"original_entry_id": settled.ID, "resolution_entry_id": nil, "resolution": ""}); err != nil {
					return job, err
				}
			}
		default:
			return job, bad("复核操作无效")
		}
		return job.withCostEvidence(), s.audit(c, tx, job.ID, actor, "review_ai", reason, before, job.State)
	})
	if received.attempt.ID != "" && c.Writer.Status() == http.StatusOK {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
			defer cancel()
			if err := s.checkAttempt(ctx, received); err != nil {
				zap.L().Warn("Could not refresh accepted AI job", zap.String("job_id", received.job.ID))
			}
		}()
	}
}

func (s *Service) reconcile(c *gin.Context) {
	adminMutation(s, c, "reconcile", func(tx *gorm.DB, actor string, input stateInput) (ReconciliationCase, error) {
		item, err := findRecord[ReconciliationCase](tx, c)
		if err != nil {
			return item, err
		}
		task, err := loadTask(tx, item.TaskID, "", true)
		if err != nil {
			return item, err
		}
		item, err = findRecord[ReconciliationCase](lock(tx), c)
		if err != nil {
			return item, err
		}
		if item.Revision != input.Revision || item.State != "pending" {
			return item, errConflict
		}
		reason := strings.TrimSpace(input.Reason)
		if !validReason(reason) {
			return item, bad("请填写原交易证据与处置理由")
		}
		var job AIJob
		if err := tx.Where("id = ?", item.JobID).Take(&job).Error; err != nil {
			return item, err
		}
		var entry LicenseLedgerEntry
		switch input.Action {
		case "release":
			if job.State != "reconciling" {
				return item, errConflict
			}
			if err := moveJobQuota(tx, &job, "release"); err != nil {
				return item, err
			}
			if err := s.files.cancelResult(tx, job.ResultFileID); err != nil {
				return item, err
			}
			if job.Amount > 0 {
				if err := tx.Where("source_id = ? AND kind = ?", job.ID, "release").Take(&entry).Error; err != nil {
					return item, err
				}
			}
			updates := map[string]any{"state": "failed"}
			if job.Billing != nil {
				zero := int64(0)
				job.RevenueMicros = &zero
				job.updateMargin()
				updates = job.financeUpdates()
				updates["state"] = "failed"
			}
			if err := saveRevision(tx, &job, job.Revision, updates); err != nil {
				return item, err
			}
			if err := tx.Model(&AIAttempt{}).Where("job_id = ? AND state = ?", job.ID, "reconciling").Update("state", "failed").Error; err != nil {
				return item, err
			}
			if err := refreshTask(tx, task); err != nil {
				return item, err
			}
		case "refund":
			if job.State != "succeeded" || item.Cause != "user_dispute" || item.OriginalEntryID == nil {
				return item, errConflict
			}
			var original LicenseLedgerEntry
			if err := tx.Where("id = ? AND kind = ? AND source_id = ?", *item.OriginalEntryID, "settle", job.ID).Take(&original).Error; err != nil {
				return item, err
			}
			var wallet LicenseWallet
			if err := lock(tx).Where("id = ?", original.WalletID).Take(&wallet).Error; err != nil {
				return item, err
			}
			entry = LicenseLedgerEntry{ID: newID(), WalletID: original.WalletID, LicenseID: original.LicenseID, Unit: original.Unit, Kind: "refund",
				AvailableDelta: original.ConsumedDelta, ConsumedDelta: -original.ConsumedDelta, TaskID: original.TaskID, SubtaskID: original.SubtaskID, SourceID: item.ID, PlanVersion: original.PlanVersion}
			if err := tx.Create(&entry).Error; err != nil {
				return item, err
			}
			if job.Unit == aiMoneyUnit {
				if err := finishAIBalance(tx, wallet, job, original.ConsumedDelta, true, time.Now().UTC()); err != nil {
					return item, err
				}
			}
			if job.Billing != nil {
				zero := int64(0)
				job.RevenueMicros = &zero
				job.updateMargin()
				if err := saveRevision(tx, &job, job.Revision, job.financeUpdates()); err != nil {
					return item, err
				}
			}
		case "dismiss":
			if item.Cause != "user_dispute" || job.State != "succeeded" {
				return item, errConflict
			}
		default:
			return item, bad("差异处置操作无效")
		}
		if entry.ID != "" {
			item.ResolutionEntryID = &entry.ID
		}
		item.State, item.Resolution, item.Reason, item.Reviewer = "resolved", input.Action, reason, actor
		if err := saveRevision(tx, &item, item.Revision, map[string]any{"state": item.State, "resolution": item.Resolution, "reason": reason, "reviewer": actor,
			"resolution_entry_id": item.ResolutionEntryID}); err != nil {
			return item, err
		}
		item.Revision++
		return item, s.audit(c, tx, item.ID, actor, "resolve_reconciliation", reason, "pending", input.Action)
	})
}
