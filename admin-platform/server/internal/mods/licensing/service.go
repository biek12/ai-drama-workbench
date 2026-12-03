package licensing

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.uber.org/zap"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const DesktopPrefix = "/api/v1/desktop"

var encoding = base64.RawURLEncoding

type Service struct {
	db           *gorm.DB
	key          [32]byte
	ipRegions    ipRegions
	canReadAdmin func(context.Context, string) bool
	files        fileService
	connectionSecrets
	providerHTTP   *http.Client
	externalHTTP   *http.Client
	openDesignHTTP *http.Client
	arkHTTP        *http.Client
	visualHTTP     *http.Client
	billingHTTP    *http.Client
	dramaSamples   bool // Set during startup after importing explicitly configured test packages.
	officialRates  atomic.Pointer[officialTariffs]
}

func New(db *gorm.DB, key [32]byte) *Service {
	s := &Service{
		db: db.Session(&gorm.Session{Logger: logger.Discard}), key: key,
		providerHTTP: &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		externalHTTP: externalConnectionClient(),
		arkHTTP:      fixedVolcClient(),
		visualHTTP:   fixedVolcClient(),
		billingHTTP:  fixedVolcClient(),
	}
	if os.Getenv("GINADMIN_OPEN_DESIGN_PUBLIC_DNS") == "1" {
		s.openDesignHTTP = openDesignPublicDNSClient()
	}
	s.connectionSecrets = s.mac("managed-connections", "v1")
	tariffs := initialOfficialTariffs()
	s.officialRates.Store(&tariffs)
	s.files = fileService{legacy: configuredAssets(), http: s.externalHTTP, secrets: s.connectionSecrets}
	return s
}

func (s *Service) Init(ctx context.Context, migrate bool) error {
	if migrate {
		if err := s.db.WithContext(ctx).AutoMigrate(
			&LicensePlanVersion{}, &LicenseBatch{}, &LicenseCard{}, &LicenseCardSecret{}, &LicenseDevice{}, &LicenseChallenge{}, &LicenseSession{},
			&LicenseUnbind{}, &LicenseEvent{}, &LicenseWallet{}, &LicenseLedgerEntry{}, &LicenseSecureRequest{},
			&AIBalanceGrant{}, &AIBalanceAllocation{}, &LicenseBatchGrant{}, &LicenseBatchGrantRecipient{},
			&OperationReceipt{}, &ProductionTask{}, &ProductionEpisode{}, &ExecutionLease{}, &ProductionEvent{},
			&AIProvider{}, &AICapabilityPolicy{}, &AIJob{}, &AIAttempt{}, &AIPriceVersion{}, &AIQuote{}, &ReconciliationCase{}, &CloudAsset{}, &AssetStorageProfile{}, &AssetStorageDefault{},
			&DramaResultCache{},
			&RedemptionBatch{}, &RedemptionCode{}, &SystemNotice{}, &ClientRelease{}, &SupportIssue{}, &SupportMessage{},
		); err != nil {
			return err
		}
		if err := backfillMaterialTaskReconciliation(s.db.WithContext(ctx)); err != nil {
			return err
		}
	}
	if err := s.files.initialize(s.db.WithContext(ctx)); err != nil {
		return err
	}
	if manifest := strings.TrimSpace(os.Getenv("GINADMIN_DRAMA_CACHE_SEEDS")); manifest != "" {
		if err := s.loadDramaCacheSeeds(ctx, manifest); err != nil {
			return err
		}
	}
	if err := s.clearExpired(ctx); err != nil {
		return err
	}
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := s.clearExpired(ctx); err != nil {
					zap.L().Warn("Failed to clear expired licensing credentials")
				}
				if err := s.expireExecutionLeases(ctx); err != nil {
					zap.L().Warn("Failed to expire execution leases")
				}
				if err := s.expireAIBalances(ctx); err != nil {
					zap.L().Warn("Failed to expire AI balance grants")
				}
				if err := s.expireDramaCache(ctx); err != nil {
					zap.L().Warn("Failed to expire drama result cache entries")
				}
			}
		}
	}()
	go s.runAIQueue(ctx)
	go s.runOfficialTariffs(ctx)
	return nil
}

func (s *Service) clearExpired(ctx context.Context) error {
	db := s.db.WithContext(ctx)
	now := time.Now().UTC()
	if err := db.Where("expires_at <= ?", now).Delete(&LicenseChallenge{}).Error; err != nil {
		return err
	}
	if err := db.Where("expires_at <= ?", now).Delete(&LicenseSecureRequest{}).Error; err != nil {
		return err
	}
	if err := db.Where("refresh_until <= ?", now).Delete(&LicenseSession{}).Error; err != nil {
		return err
	}
	if err := db.Model(&RedemptionBatch{}).Where("export_payload IS NOT NULL AND export_until <= ?", now).
		Update("export_payload", nil).Error; err != nil {
		return err
	}
	return db.Model(&LicenseBatch{}).Where("export_payload IS NOT NULL AND export_until <= ?", now).
		Update("export_payload", nil).Error
}

func (s *Service) Register(v1 *gin.RouterGroup) {
	desktop := v1.Group("/desktop")
	desktop.POST("/auth/challenges", s.challenge)
	desktop.POST("/auth/activations", s.activate)
	desktop.POST("/auth/sessions/refresh", s.refresh)
	desktop.POST("/auth/sessions/recover", s.recoverSession)
	desktop.POST("/auth/sessions/revoke", s.revokeSession)
	desktop.POST("/auth/license-switches", s.switchCard)
	desktop.GET("/license", s.currentCard)
	desktop.GET("/devices", s.currentDevices)
	desktop.GET("/devices/:id/unbind-eligibility", s.unbindEligibility)
	desktop.POST("/device-unbind-requests", s.submitUnbind)
	desktop.GET("/device-unbind-requests", s.currentUnbinds)
	desktop.GET("/device-unbind-requests/:id", s.currentUnbind)
	desktop.GET("/wallets", s.currentWallets)
	desktop.GET("/ledger/entries", s.currentLedger)
	desktop.GET("/ledger/entries/:id", s.currentLedgerEntry)

	admin := v1.Group("/admin")
	admin.GET("/billing/plans", s.listPlans)
	admin.POST("/billing/plans", s.createPlan)
	admin.GET("/billing/plans/:id", s.getPlan)
	admin.POST("/billing/plans/:id/state", s.changePlan)
	admin.GET("/licenses/batches", s.listBatches)
	admin.POST("/licenses/batches", s.createBatch)
	admin.GET("/licenses/batches/:id", s.getBatch)
	admin.POST("/licenses/batches/:id/export", s.exportBatch)
	admin.POST("/licenses/batches/:id/state", s.changeBatch)
	admin.POST("/licenses/batches/:id/balance-grants", s.grantBatchBalance)
	admin.GET("/licenses/cards", s.listCards)
	admin.GET("/licenses/cards/:id", s.getCard)
	admin.POST("/licenses/cards/:id/state", s.changeCard)
	admin.POST("/licenses/cards/:id/secret", s.copyCardSecret)
	admin.POST("/licenses/cards/:id/secret/restore", s.restoreCardSecret)
	admin.GET("/devices/bindings", s.listDevices)
	admin.GET("/devices/bindings/:id", s.getDevice)
	admin.POST("/devices/bindings/:id/unbind-requests", s.adminSubmitUnbind)
	admin.GET("/devices/unbind-requests", s.listUnbinds)
	admin.GET("/devices/unbind-requests/:id", s.getUnbind)
	admin.POST("/devices/unbind-requests/:id/review", s.reviewUnbind)
	admin.GET("/billing/wallets", s.adminWallets)
	admin.GET("/billing/ledger/entries", s.adminLedger)
	admin.GET("/billing/ledger/entries/:id", s.adminLedgerEntry)
	admin.POST("/billing/ledger/export", s.exportLedger)
	admin.GET("/licenses/events", s.listEvents)
	admin.GET("/licenses/events/:id", s.getEvent)
	s.registerOperations(desktop, admin)
}

type fault struct {
	status int
	code   string
	msg    string
}

func (f *fault) Error() string { return f.code }

func bad(msg string) error { return &fault{400, "INVALID_INPUT", msg} }

var (
	errNotFound = &fault{404, "NOT_FOUND", "记录不存在"}
	errConflict = &fault{409, "REVISION_CONFLICT", "记录已有变化，请刷新后重试"}
	errAuth     = &fault{401, "SESSION_EXPIRED", "授权会话已失效，请重新验证卡密"}
	errLicense  = &fault{403, "LICENSE_UNAVAILABLE", "卡密不可用，请检查输入或联系发卡方"}
	errExpired  = &fault{403, "LICENSE_EXPIRED", "卡密授权已到期"}
	errFrozen   = &fault{403, "LICENSE_FROZEN", "卡密已冻结，请联系发卡方"}
)

type response struct {
	Code      string    `json:"code"`
	Msg       string    `json:"msg"`
	Timestamp time.Time `json:"timestamp"`
	RequestID string    `json:"request_id"`
}

func requestID(c *gin.Context) string {
	if id := c.GetString("license_request_id"); id != "" {
		return id
	}
	id := uuid.NewString()
	c.Set("license_request_id", id)
	return id
}

func respond(c *gin.Context, status int, data any) {
	c.JSON(status, struct {
		response
		Data any `json:"data"`
	}{response{"OK", "成功", time.Now().UTC(), requestID(c)}, data})
}

func fail(c *gin.Context, err error) {
	var f *fault
	if !errors.As(err, &f) {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			f = errNotFound
		} else {
			zap.L().Error("Licensing request failed", zap.String("route", c.FullPath()),
				zap.String("request_id", requestID(c)), zap.String("error_type", fmt.Sprintf("%T", err)))
			f = &fault{500, "INTERNAL_ERROR", "服务暂不可用，请稍后重试"}
		}
	}
	c.JSON(f.status, struct {
		response
		Data any `json:"data"`
	}{response{f.code, f.msg, time.Now().UTC(), requestID(c)}, nil})
}

func body(c *gin.Context, dest any) bool {
	if err := c.ShouldBindJSON(dest); err != nil {
		fail(c, bad("请检查提交的字段"))
		return false
	}
	return true
}

func validID(value string) bool {
	id, err := uuid.Parse(value)
	return err == nil && id != uuid.Nil && id.String() == value
}

func pathID(c *gin.Context) (string, error) {
	id := c.Param("id")
	if !validID(id) {
		return "", errNotFound
	}
	return id, nil
}

func idempotencyKey(c *gin.Context) (string, error) {
	key := c.GetHeader("Idempotency-Key")
	if !validID(key) {
		return "", bad("缺少有效的 Idempotency-Key")
	}
	return key, nil
}

func (s *Service) tx(c *gin.Context, action func(*gorm.DB) error) error {
	return s.db.WithContext(c.Request.Context()).Transaction(action)
}

func hash(value string) string {
	bytes := sha256.Sum256([]byte(value))
	return hex.EncodeToString(bytes[:])
}

func (s *Service) mac(scope, value string) []byte {
	digest := hmac.New(sha256.New, s.key[:])
	digest.Write([]byte(scope + "\x00" + value))
	return digest.Sum(nil)
}

func (s *Service) audit(c *gin.Context, tx *gorm.DB, subject, actor, action, reason, before, after string) error {
	return tx.Create(&LicenseEvent{
		ID: uuid.NewString(), SubjectID: subject, Actor: actor, Action: action,
		Reason: reason, Before: before, After: after, RequestID: requestID(c),
	}).Error
}

func findCard(tx *gorm.DB, where string, value string, write bool) (LicenseCard, LicenseBatch, error) {
	var card LicenseCard
	var batch LicenseBatch
	if err := tx.Where(where, value).Take(&card).Error; err != nil {
		return card, batch, err
	}
	query := tx
	if write {
		query = lock(tx)
	}
	if err := query.Omit("ExportPayload").Where("id = ?", card.BatchID).Take(&batch).Error; err != nil {
		return card, batch, err
	}
	if write {
		err := lock(tx).Where("id = ?", card.ID).Take(&card).Error
		return card, batch, err
	}
	return card, batch, nil
}

func adminPage[T any](c *gin.Context, query *gorm.DB, order string) {
	var rows = make([]T, 0)
	page, err := strconv.Atoi(c.DefaultQuery("page", "1"))
	if err != nil || page < 1 || page > 100000 {
		fail(c, bad("页码无效"))
		return
	}
	limit, err := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if err != nil || limit < 1 || limit > 100 {
		fail(c, bad("每页条数应为 1 至 100"))
		return
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		fail(c, err)
		return
	}
	if err := query.Session(&gorm.Session{}).Order(order).Limit(limit).Offset((page - 1) * limit).Find(&rows).Error; err != nil {
		fail(c, err)
		return
	}
	output := gin.H{"items": rows, "total": total}
	if jobs, ok := any(rows).([]AIJob); ok {
		for i, job := range jobs {
			jobs[i] = job.withCostEvidence()
		}
		finance, err := aiFinanceTotals(query)
		if err != nil {
			fail(c, err)
			return
		}
		output["finance"] = finance
	}
	respond(c, http.StatusOK, output)
}

func (s *Service) cursor(scope string, at time.Time, id string) string {
	encoded := encoding.EncodeToString([]byte(at.Format(time.RFC3339Nano) + " " + id))
	return encoded + "." + encoding.EncodeToString(s.mac("cursor:"+scope, encoded))
}

func (s *Service) cursorFilter(query *gorm.DB, scope, cursor string) (*gorm.DB, error) {
	if cursor == "" {
		return query, nil
	}
	encoded, mac, ok := strings.Cut(cursor, ".")
	if !ok || len(cursor) > 180 {
		return nil, bad("分页游标无效")
	}
	signature, err := encoding.DecodeString(mac)
	if err != nil || !hmac.Equal(signature, s.mac("cursor:"+scope, encoded)) {
		return nil, bad("分页游标无效")
	}
	bytes, err := encoding.DecodeString(encoded)
	at, id, ok := strings.Cut(string(bytes), " ")
	if err != nil || !ok || !validID(id) {
		return nil, bad("分页游标无效")
	}
	createdAt, err := time.Parse(time.RFC3339Nano, at)
	if err != nil {
		return nil, bad("分页游标无效")
	}
	return query.Where("(created_at < ? OR (created_at = ? AND id < ?))", createdAt, createdAt, id), nil
}

func requestFingerprint(v any) string {
	result, _ := json.Marshal(v)
	return hash(string(result))
}
