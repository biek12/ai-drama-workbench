package licensing

import (
	"encoding/csv"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type walletView struct {
	LicenseWallet
	Available   int64            `json:"available"`
	Reserved    int64            `json:"reserved"`
	ConsumedNet int64            `json:"consumed_net"`
	UpdatedAt   *time.Time       `json:"updated_at"`
	Grants      []AIBalanceGrant `gorm:"-" json:"grants,omitempty"`
}

func grantInitial(tx *gorm.DB, card LicenseCard, batch LicenseBatch, now time.Time) error {
	wallet, err := aiWallet(tx, card.ID)
	if err != nil || batch.AIBalanceMicros == nil || *batch.AIBalanceMicros == 0 {
		return err
	}
	_, err = creditAIBalance(tx, wallet, "activation_grant", card.ID, batch.Plan, *batch.AIBalanceMicros, *card.ValidUntil, now)
	return err
}

func walletSummary(tx *gorm.DB, id string) ([]walletView, error) {
	wallets := tx.NamingStrategy.TableName("LicenseWallet")
	entries := tx.NamingStrategy.TableName("LicenseLedgerEntry")
	rows := make([]walletView, 0)
	err := tx.Table(wallets+" AS wallets").
		Select(`wallets.id, wallets.license_id, wallets.unit, wallets.created_at, COALESCE(SUM(entries.consumed_delta), 0) AS consumed_net`).
		Joins("LEFT JOIN "+entries+" AS entries ON entries.wallet_id = wallets.id").
		Where("wallets.license_id = ? AND wallets.unit = ?", id, aiMoneyUnit).
		Group("wallets.id, wallets.license_id, wallets.unit, wallets.created_at").
		Order("wallets.unit DESC").Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		var card LicenseCard
		if err := tx.Select("id", "activated_at").Where("id = ?", id).Take(&card).Error; err != nil {
			return nil, err
		}
		if card.ActivatedAt == nil {
			return rows, nil
		}
		wallet, err := aiWallet(tx, id)
		if err != nil {
			return nil, err
		}
		rows = append(rows, walletView{LicenseWallet: wallet})
	}
	// Scan the latest timestamp as a timestamp column on SQLite as well as PostgreSQL.
	for i := range rows {
		row := &rows[i]
		var last LicenseLedgerEntry
		result := tx.Select("created_at").Where("wallet_id = ?", row.ID).Order("created_at DESC").Limit(1).Find(&last)
		if result.Error != nil {
			return nil, result.Error
		}
		row.UpdatedAt = &row.CreatedAt
		if result.RowsAffected == 1 {
			row.UpdatedAt = &last.CreatedAt
		}
		now := time.Now().UTC()
		if err := tx.Where("wallet_id = ? AND ((available > 0 AND expires_at > ?) OR reserved > 0)", row.ID, now).
			Order("expires_at, created_at, id").Find(&row.Grants).Error; err != nil {
			return nil, err
		}
		for j := range row.Grants {
			grant := &row.Grants[j]
			if !now.Before(grant.ExpiresAt) {
				grant.Available = 0
			}
			row.Available += grant.Available
			row.Reserved += grant.Reserved
		}
	}
	return rows, nil
}

func (s *Service) currentWallets(c *gin.Context) {
	var rows []walletView
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		var err error
		rows, err = walletSummary(tx, p.card.ID)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, rows)
}

func ledgerFilter(c *gin.Context, query *gorm.DB) (*gorm.DB, string, error) {
	parts := []string{}
	for _, name := range []string{"unit", "kind", "task_id", "subtask_id"} {
		value := c.Query(name)
		parts = append(parts, value)
		if value == "" {
			continue
		}
		if name == "unit" && value != aiMoneyUnit && value != "erase_ms" && value != "ai_point" {
			return nil, "", bad("计量单位无效")
		}
		if strings.HasSuffix(name, "_id") && !validID(value) {
			return nil, "", bad("任务编号无效")
		}
		query = query.Where(name+" = ?", value)
	}
	return query, strings.Join(parts, "\x00"), nil
}

func (s *Service) currentLedger(c *gin.Context) {
	rows := make([]LicenseLedgerEntry, 0)
	limit, err := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if err != nil || limit < 1 || limit > 100 {
		fail(c, bad("每页数量应为 1 至 100"))
		return
	}
	var scope string
	err = s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		q, filters, err := ledgerFilter(c, tx.Model(&LicenseLedgerEntry{}).Where("license_id = ? AND unit = ?", p.card.ID, aiMoneyUnit))
		if err != nil {
			return err
		}
		scope = p.card.ID + ":" + filters
		q, err = s.cursorFilter(q, scope, c.Query("cursor"))
		if err != nil {
			return err
		}
		return q.Order("created_at DESC, id DESC").Limit(limit + 1).Find(&rows).Error
	})
	if err != nil {
		fail(c, err)
		return
	}
	var cursor *string
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[len(rows)-1]
		value := s.cursor(scope, last.CreatedAt, last.ID)
		cursor = &value
	}
	c.JSON(http.StatusOK, struct {
		response
		List    []LicenseLedgerEntry `json:"list"`
		HasNext bool                 `json:"has_next"`
		Cursor  *string              `json:"cursor"`
	}{response{"OK", "成功", time.Now().UTC(), requestID(c)}, rows, cursor != nil, cursor})
}

func (s *Service) currentLedgerEntry(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var item LicenseLedgerEntry
	err = s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		return tx.Where("id = ? AND license_id = ? AND unit = ?", id, p.card.ID, aiMoneyUnit).Take(&item).Error
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, item)
}

func (s *Service) adminWallets(c *gin.Context) {
	id := c.Query("license_id")
	if !validID(id) {
		fail(c, bad("请选择有效的授权编号"))
		return
	}
	db := s.db.WithContext(c.Request.Context())
	var card LicenseCard
	if err := db.Select("id").Where("id = ?", id).Take(&card).Error; err != nil {
		fail(c, err)
		return
	}
	rows, err := walletSummary(db, id)
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, rows)
}

func adminLedgerQuery(c *gin.Context, db *gorm.DB) (*gorm.DB, error) {
	q, _, err := ledgerFilter(c, db.Model(&LicenseLedgerEntry{}))
	if err != nil {
		return nil, err
	}
	if id := c.Query("license_id"); id != "" {
		if !validID(id) {
			return nil, bad("授权编号无效")
		}
		q = q.Where("license_id = ?", id)
	}
	if c.Query("pending_only") == "true" {
		open := db.Model(&LicenseLedgerEntry{}).Select("source_id").Group("source_id").Having("SUM(reserved_delta) > ?", 0)
		q = q.Where("kind = ? AND source_id IN (?)", "reserve", open)
	}
	return dateRange(q, "created_at", c.Query("created_from"), c.Query("created_before"))
}

func (s *Service) adminLedger(c *gin.Context) {
	q, err := adminLedgerQuery(c, s.db.WithContext(c.Request.Context()))
	if err != nil {
		fail(c, err)
		return
	}
	adminPage[LicenseLedgerEntry](c, q, "created_at DESC, id DESC")
}

func (s *Service) exportLedger(c *gin.Context) {
	const limit = 2000
	var result strings.Builder
	err := s.tx(c, func(tx *gorm.DB) error {
		query, err := adminLedgerQuery(c, tx)
		if err != nil {
			return err
		}
		var rows []LicenseLedgerEntry
		if err := query.Order("created_at DESC, id DESC").Limit(limit + 1).Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) > limit {
			return bad("单次最多导出 2000 条，请缩小筛选范围")
		}
		w := csv.NewWriter(&result)
		w.UseCRLF = true
		_ = w.Write([]string{"entry_id", "license_id", "wallet_id", "kind", "unit", "available_delta", "reserved_delta", "consumed_delta", "created_at", "balance_grant_id"})
		for _, row := range rows {
			grantID := ""
			if row.BalanceGrantID != nil {
				grantID = *row.BalanceGrantID
			}
			_ = w.Write([]string{row.ID, row.LicenseID, row.WalletID, row.Kind, row.Unit,
				strconv.FormatInt(row.AvailableDelta, 10), strconv.FormatInt(row.ReservedDelta, 10),
				strconv.FormatInt(row.ConsumedDelta, 10), row.CreatedAt.UTC().Format(time.RFC3339Nano), grantID})
		}
		w.Flush()
		if err := w.Error(); err != nil {
			return err
		}
		subject := c.Query("license_id")
		if subject == "" {
			subject = requestID(c)
		}
		return s.audit(c, tx, subject, util.FromUserID(c.Request.Context()), "export_ledger", "流水条数 "+strconv.Itoa(len(rows)), "", "exported")
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, gin.H{"csv": result.String()})
}

func (s *Service) adminLedgerEntry(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	type ledgerEntryDetail struct {
		LicenseLedgerEntry
		JobID           *string `json:"job_id,omitempty"`
		CaseID          *string `json:"case_id,omitempty"`
		OriginalEntryID *string `json:"original_entry_id,omitempty"`
	}
	var item ledgerEntryDetail
	db := s.db.WithContext(c.Request.Context())
	if err := db.Where("id = ?", id).Take(&item.LicenseLedgerEntry).Error; err != nil {
		fail(c, err)
		return
	}
	switch item.Kind {
	case "reserve", "settle", "release":
		item.JobID = &item.SourceID
		var job AIJob
		if err := db.Select("reservation_id").Where("id = ?", item.SourceID).Limit(1).Find(&job).Error; err != nil {
			fail(c, err)
			return
		}
		if item.Kind != "reserve" {
			item.OriginalEntryID = job.ReservationID
		}
	case "refund":
		item.CaseID = &item.SourceID
	}
	var discrepancy ReconciliationCase
	query := db.Model(&ReconciliationCase{}).Select("id", "job_id", "original_entry_id")
	if item.CaseID != nil {
		query = query.Where("id = ?", *item.CaseID)
	} else if item.JobID != nil {
		query = query.Where("job_id = ?", *item.JobID)
	} else {
		respond(c, http.StatusOK, item)
		return
	}
	if err := query.Limit(1).Find(&discrepancy).Error; err != nil {
		fail(c, err)
		return
	}
	if discrepancy.ID != "" {
		item.CaseID, item.JobID = &discrepancy.ID, &discrepancy.JobID
		if item.Kind == "refund" {
			item.OriginalEntryID = discrepancy.OriginalEntryID
		}
	}
	respond(c, http.StatusOK, item)
}
