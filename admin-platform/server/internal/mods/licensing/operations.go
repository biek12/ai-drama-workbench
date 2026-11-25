package licensing

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rs/xid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func newVersion() string { return "v-" + xid.New().String() }

// OperationReceipt is committed in the same transaction as its business effect.
type OperationReceipt struct {
	Actor       string `gorm:"primaryKey;size:64"`
	Operation   string `gorm:"primaryKey;size:100"`
	Key         string `gorm:"primaryKey;type:uuid"`
	Fingerprint string `gorm:"size:64"`
	Result      []byte
	CreatedAt   time.Time
}

func once[T any](c *gin.Context, tx *gorm.DB, actor, operation string, input any, effect func() (T, error)) (T, error) {
	var value T
	key, err := idempotencyKey(c)
	if err != nil {
		return value, err
	}
	record := OperationReceipt{Actor: actor, Operation: operation, Key: key, Fingerprint: requestFingerprint(input)}
	created := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&record)
	if created.Error != nil {
		return value, created.Error
	}
	scope := tx.Model(&OperationReceipt{}).Where("actor = ? AND operation = ? AND key = ?", actor, operation, key)
	if created.RowsAffected == 0 {
		var original OperationReceipt
		if err := scope.Take(&original).Error; err != nil {
			return value, err
		}
		if original.Fingerprint != record.Fingerprint {
			return value, &fault{409, "IDEMPOTENCY_CONFLICT", "该请求编号已用于不同参数"}
		}
		err := json.Unmarshal(original.Result, &value)
		return value, err
	}
	value, err = effect()
	if err != nil {
		return value, err
	}
	snapshot, err := json.Marshal(value)
	if err != nil {
		return value, err
	}
	return value, scope.Update("result", snapshot).Error
}

func complete(c *gin.Context, value any, err error) {
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, value)
}

func readRecord[T any](s *Service, c *gin.Context) {
	record, err := findRecord[T](s.db.WithContext(c.Request.Context()), c)
	complete(c, record, err)
}

func findRecord[T any](db *gorm.DB, c *gin.Context) (T, error) {
	var record T
	id, err := pathID(c)
	if err != nil {
		return record, err
	}
	err = db.Where("id = ?", id).Take(&record).Error
	return record, err
}

func listRecords[T any](s *Service, c *gin.Context, fields ...string) {
	query := s.db.WithContext(c.Request.Context()).Model(new(T))
	switch any(new(T)).(type) {
	case *SystemNotice:
		query = query.Omit("BodyHTML")
	case *AIProvider:
		if capability := c.Query("capability"); capability != "" {
			if !validCapability(capability) {
				fail(c, bad("AI 能力无效"))
				return
			}
			var providers []AIProvider
			if err := query.Session(&gorm.Session{}).Select("id", "adapter", "models", "explicit_capabilities").Find(&providers).Error; err != nil {
				fail(c, err)
				return
			}
			var ids []string
			for _, provider := range providers {
				if _, ok := providerModelFor(provider, capability); ok {
					ids = append(ids, provider.ID)
				}
			}
			query = query.Where("id IN ?", ids)
		}
	case *AIJob:
		switch c.Query("cost_status") {
		case "pending":
			query = query.Where("estimated_cost_micros IS NOT NULL AND NOT "+actualAICostSQL+" AND state IN ?", []string{"reconciling", "failed", "canceled", "succeeded"})
		case "loss":
			query = query.Where(actualAICostSQL + " AND margin_micros < 0")
		}
	case *ProductionTask:
		switch c.Query("focus") {
		case "active":
			query = query.Where("state IN ?", []string{"waiting", "running", "canceling"})
		case "abnormal":
			query = query.Where("(state IN ? OR failed_stage <> ?)", []string{"failed", "partial", "reconciling"}, "")
		}
	case *SupportIssue:
		if c.Query("focus") == "waiting" {
			query = query.Where("state IN ?", []string{"new", "waiting_admin"})
		}
	case *RedemptionBatch:
		switch c.Query("state") {
		case "available":
			query = query.Where("state = ? AND expires_at > ?", "available", time.Now().UTC())
		case "expired":
			query = query.Where("state = ? AND expires_at <= ?", "available", time.Now().UTC())
		case "void":
			query = query.Where("state = ?", "void")
		}
	}
	for _, field := range fields {
		if value := strings.TrimSpace(c.Query(field)); value != "" {
			if strings.HasSuffix(field, "_id") && !validID(value) {
				fail(c, bad("关联编号无效"))
				return
			}
			query = query.Where(field+" = ?", value)
		}
	}
	query, err := dateRange(query, "created_at", c.Query("created_from"), c.Query("created_before"))
	if err != nil {
		fail(c, err)
		return
	}
	if c.Query("updated_from") != "" || c.Query("updated_before") != "" {
		switch any(new(T)).(type) {
		case *ProductionTask, *AIJob, *ReconciliationCase, *SupportIssue:
			query, err = dateRange(query, "updated_at", c.Query("updated_from"), c.Query("updated_before"))
			if err != nil {
				fail(c, err)
				return
			}
		}
	}
	order := "created_at DESC, id DESC"
	if c.Query("sort") == "oldest" {
		order = "created_at ASC, id ASC"
	}
	adminPage[T](c, query, order)
}

func adminMutation[I, O any](s *Service, c *gin.Context, operation string, effect func(*gorm.DB, string, I) (O, error)) {
	var input I
	if !body(c, &input) {
		return
	}
	actor := util.FromUserID(c.Request.Context())
	var result O
	err := s.tx(c, func(tx *gorm.DB) error {
		var err error
		result, err = once(c, tx, actor, operation+c.Param("id"), input, func() (O, error) { return effect(tx, actor, input) })
		return err
	})
	complete(c, result, err)
}

func requireActive(tx *gorm.DB, p principal) (principal, error) {
	current, err := loadPrincipal(tx, p.session, true)
	if err != nil {
		return current, err
	}
	switch cardState(current.card, current.batch, time.Now().UTC()) {
	case "active":
		return current, nil
	case "frozen":
		return current, errFrozen
	case "expired":
		return current, errExpired
	default:
		return current, errLicense
	}
}

func saveRevision(tx *gorm.DB, model any, revision int, values map[string]any) error {
	values["revision"] = revision + 1
	result := tx.Model(model).Where("revision = ?", revision).Updates(values)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return errConflict
	}
	return nil
}

func newID() string { return uuid.NewString() }

func registerList[T any](s *Service, g *gin.RouterGroup, path string, fields ...string) {
	g.GET(path, func(c *gin.Context) { listRecords[T](s, c, fields...) })
}
