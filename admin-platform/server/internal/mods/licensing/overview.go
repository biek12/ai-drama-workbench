package licensing

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func (s *Service) SetAdminReadAuthorization(check func(context.Context, string) bool) {
	s.canReadAdmin = check
}

type overviewMetric struct {
	Key   string `json:"key"`
	Value *int64 `json:"value"`
	State string `json:"state"`
}

func (s *Service) overview(c *gin.Context) {
	now := time.Now().UTC()
	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	db := s.db.WithContext(ctx)
	metrics := make([]overviewMetric, 0)
	metric := func(key, path string, read func(*int64) error) {
		if s.canReadAdmin == nil || !s.canReadAdmin(c.Request.Context(), "/api/v1/admin"+path) {
			return
		}
		row := overviewMetric{Key: key, State: "available"}
		var total int64
		if err := read(&total); err != nil {
			row.State = "unknown"
		} else {
			row.Value = &total
		}
		metrics = append(metrics, row)
	}
	count := func(key, path string, query *gorm.DB) {
		metric(key, path, func(total *int64) error { return query.Count(total).Error })
	}
	cards := db.NamingStrategy.TableName("LicenseCard")
	batches := db.NamingStrategy.TableName("LicenseBatch")
	count("active_licenses", "/licenses/cards", db.Table(cards+" AS cards").Joins("JOIN "+batches+" AS batches ON batches.id = cards.batch_id").Where("cards.activated_at IS NOT NULL AND cards.valid_until > ? AND cards.frozen = ? AND cards.revoked = ? AND batches.frozen = ?", now, false, false, false))
	count("pending_unbind", "/devices/unbind-requests", db.Model(&LicenseUnbind{}).Where("state = ?", "pending"))
	count("active_tasks", "/tasks", db.Model(&ProductionTask{}).Where("state IN ?", []string{"waiting", "running", "canceling"}))
	count("abnormal_tasks", "/tasks", db.Model(&ProductionTask{}).Where("state IN ? OR failed_stage <> ?", []string{"failed", "partial", "reconciling"}, ""))
	count("pending_reconciliation", "/billing/reconciliation", db.Model(&ReconciliationCase{}).Where("state = ?", "pending"))
	metric("reserved_cny_micros", "/billing/ledger/entries", func(total *int64) error {
		return db.Model(&LicenseLedgerEntry{}).Where("unit = ?", aiMoneyUnit).Select("COALESCE(SUM(reserved_delta),0)").Scan(total).Error
	})
	count("waiting_support", "/support/issues", db.Model(&SupportIssue{}).Where("state IN ?", []string{"new", "waiting_admin"}))
	respond(c, http.StatusOK, gin.H{"checked_at": now, "metrics": metrics})
}
