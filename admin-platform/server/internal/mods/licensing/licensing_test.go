package licensing

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/credentials"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func TestLicensingLifecycle(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gormx.New(gormx.Config{
		DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "licenses.db"),
		MaxOpenConns: 1, MaxIdleConns: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sql.Close() })
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	service := New(db, [32]byte{1})
	const output = "test-provider-result"
	outputHash := hash(output)
	var artifactStaged atomic.Bool
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/test-bucket/production/result/") {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		switch r.Method {
		case http.MethodHead:
			if !artifactStaged.Load() {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Length", "20")
			w.Header().Set("X-Amz-Checksum-Sha256", checksumHeader(outputHash))
			w.Header().Set("X-Amz-Version-Id", "test-version")
		case http.MethodPut:
			content, err := io.ReadAll(r.Body)
			if err != nil || string(content) != output || r.Header.Get("X-Amz-Checksum-Sha256") != checksumHeader(outputHash) ||
				!r.URL.Query().Has("X-Amz-Signature") {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			artifactStaged.Store(true)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	t.Cleanup(storage.Close)
	testStorage, err := session.NewSession(aws.NewConfig().WithEndpoint(storage.URL).WithDisableSSL(true).WithS3ForcePathStyle(true).
		WithRegion("us-east-1").WithCredentials(credentials.NewStaticCredentials("test-key", "test-secret", "")).WithMaxRetries(0))
	if err != nil {
		t.Fatal(err)
	}
	service.files.legacy = &privateAssets{client: s3.New(testStorage), bucket: "test-bucket"}
	var attemptCapabilities sync.Map
	adapter := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/health":
			_ = json.NewEncoder(w).Encode(providerReply{State: "healthy"})
		case "/ensure", "/status":
			var input struct {
				AttemptID  string `json:"attempt_id"`
				Capability string `json:"capability"`
			}
			_ = json.NewDecoder(r.Body).Decode(&input)
			if input.Capability != "" {
				attemptCapabilities.Store(input.AttemptID, input.Capability)
			}
			capability, _ := attemptCapabilities.Load(input.AttemptID)
			reply := providerReply{State: "succeeded", ProviderJobID: "test-job", ArtifactRef: "output", SHA256: outputHash, SizeBytes: 20}
			if capability == "title" {
				reply.Usage = &AIUsage{InputTokens: 250, OutputTokens: 50}
			}
			if capability == "video_generation" {
				cost := int64(90000)
				reply.Usage, reply.CostMicros, reply.Currency = &AIUsage{DurationMS: 1250}, &cost, aiCurrency
			}
			_ = json.NewEncoder(w).Encode(reply)
		case "/stage-artifact":
			var input struct {
				Grant struct {
					URL     string
					Headers http.Header
				} `json:"upload_grant"`
			}
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil || !strings.HasPrefix(input.Grant.URL, storage.URL+"/test-bucket/") {
				w.WriteHeader(400)
				return
			}
			request, err := http.NewRequestWithContext(r.Context(), http.MethodPut, input.Grant.URL, strings.NewReader(output))
			if err != nil {
				w.WriteHeader(400)
				return
			}
			request.Header = input.Grant.Headers
			reply, err := storage.Client().Do(request)
			if err != nil {
				w.WriteHeader(502)
				return
			}
			reply.Body.Close()
			if reply.StatusCode != 200 {
				w.WriteHeader(502)
				return
			}
			_ = json.NewEncoder(w).Encode(providerReply{State: "uploaded"})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(adapter.Close)
	service.providerHTTP = adapter.Client()
	tariffs := initialOfficialTariffs()
	for key, rate := range tariffs {
		rate.CheckedAt = time.Now()
		tariffs[key] = rate
	}
	service.officialRates.Store(&tariffs)
	t.Setenv("GINADMIN_AI_TEST_URL", adapter.URL)
	t.Setenv("GINADMIN_AI_TEST_TOKEN", "test-token")
	if err := service.Init(ctx, true); err != nil {
		t.Fatal(err)
	}
	engine := gin.New()
	if err := engine.SetTrustedProxies(nil); err != nil {
		t.Fatal(err)
	}
	group := engine.Group("/api/v1")
	group.Use(func(c *gin.Context) {
		c.Request = c.Request.WithContext(util.NewUserID(c.Request.Context(), "test-admin"))
	})
	service.Register(group)

	type responseBody struct {
		Code string          `json:"code"`
		Data json.RawMessage `json:"data"`
	}
	call := func(method, path, token, key string, data any, status int, result any) string {
		t.Helper()
		raw, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "127.0.0.1:12345"
		req.Header.Set("X-Forwarded-For", "1.2.3.4")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s got HTTP %d, want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		var reply responseBody
		if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
			t.Fatal(err)
		}
		if result != nil {
			payload := reply.Data
			if payload == nil {
				payload = w.Body.Bytes()
			}
			if err := json.Unmarshal(payload, result); err != nil {
				t.Fatal(err)
			}
		}
		return reply.Code
	}
	const post, get = http.MethodPost, http.MethodGet
	admin, desktop := "/admin", "/desktop"
	plans, batches, cards := admin+"/billing/plans", admin+"/licenses/batches", admin+"/licenses/cards"
	var plan LicensePlanVersion
	initialBalance, salePrice := int64(300000000), int64(298800000)
	planInput := planTerms{Name: "标准套餐", DurationDays: 30, DeviceLimit: 1, SalePriceMicros: &salePrice, AIBalanceMicros: &initialBalance}
	planKey := uuid.NewString()
	call(post, plans, "", planKey, planInput, 201, &plan)
	var samePlan LicensePlanVersion
	planInput.Version = "client-supplied-version"
	call(post, plans, "", planKey, planInput, 200, &samePlan)
	if samePlan.ID != plan.ID || !strings.HasPrefix(plan.Terms.Version, "v-") || samePlan.Terms.Version != plan.Terms.Version {
		t.Fatal("plan creation did not keep its generated version on retry")
	}
	batchData := batchInput{PlanVersionID: plan.ID, Quantity: 3, ActivateBy: time.Now().UTC().Add(time.Hour)}
	call(post, batches, "", uuid.NewString(), batchData, 409, nil)
	call(post, plans+"/"+plan.ID+"/state", "", "", stateInput{"publish", "确认发布", 1}, 200, &plan)
	var planList struct {
		Items []LicensePlanVersion `json:"items"`
		Total int
	}
	call(get, plans+"?issuable=true", "", "", nil, 200, &planList)
	if planList.Total != 1 || len(planList.Items) != 1 || planList.Items[0].ID != plan.ID {
		t.Fatal("missing published plan")
	}

	var batch, retry LicenseBatch
	requestKey := uuid.NewString()
	call(post, batches, "", requestKey, batchData, 201, &batch)
	call(post, batches, "", requestKey, batchData, 200, &retry)
	if batch.ID == "" || retry.ID != batch.ID || batch.AIBalanceMicros == nil || *batch.AIBalanceMicros != initialBalance ||
		batch.SalePriceMicros == nil || *batch.SalePriceMicros != salePrice {
		t.Fatal("same batch request created another batch")
	}
	changed := batchData
	changed.Quantity++
	call(post, batches, "", requestKey, changed, 409, nil)
	var details batchView
	call(get, batches+"/"+batch.ID, "", "", nil, 200, &details)
	if !details.ExportReady || details.AIBalanceMicros == nil || *details.AIBalanceMicros != initialBalance {
		t.Fatal("batch details did not show the export or frozen balance")
	}
	var batchList struct {
		Items []batchView
		Total int
	}
	call(get, batches+"?state=available", "", "", nil, 200, &batchList)
	if batchList.Total != 1 || len(batchList.Items) != 1 {
		t.Fatal("missing created batch")
	}
	var codeExport struct{ Codes []string }
	call(post, batches+"/"+batch.ID+"/export", "", "", gin.H{}, 200, &codeExport)
	if len(codeExport.Codes) != 3 {
		t.Fatal("expected three codes")
	}
	call(post, batches+"/"+batch.ID+"/export", "", "", gin.H{}, 409, nil)
	var stored LicenseBatch
	if err := db.Where("id = ?", batch.ID).Take(&stored).Error; err != nil || len(stored.ExportPayload) != 0 {
		t.Fatalf("export payload retained: %v", err)
	}
	var issued LicenseCard
	code := normalizeCode(codeExport.Codes[0])
	if err := db.Where("key_digest = ?", service.cardDigest(code)).Take(&issued).Error; err != nil {
		t.Fatal(err)
	}
	secretPath := cards + "/" + issued.ID + "/secret"
	var copied struct {
		Code string `json:"license_key"`
	}
	call(post, secretPath, "", "", gin.H{}, 200, &copied)
	if copied.Code != codeExport.Codes[0] {
		t.Fatal("single-card copy altered the activation code")
	}
	var encrypted LicenseCardSecret
	if err := db.Where("license_id = ?", issued.ID).Take(&encrypted).Error; err != nil {
		t.Fatal(err)
	}
	again, err := service.sealCardSecret(issued.ID, code)
	if err != nil || bytes.Equal(again.Salt, encrypted.Salt) || bytes.Equal(again.Ciphertext, encrypted.Ciphertext) {
		t.Fatal("card encryption is not randomized")
	}
	encrypted.LicenseID = uuid.NewString()
	if _, err := service.openCardSecret(encrypted); err == nil {
		t.Fatal("ciphertext accepted for a different card ID")
	}
	if err := db.Where("license_id = ?", issued.ID).Delete(&LicenseCardSecret{}).Error; err != nil {
		t.Fatal(err)
	}
	call(post, secretPath, "", "", gin.H{}, 409, nil)
	call(post, secretPath+"/restore", "", "", gin.H{"license_key": codeExport.Codes[1]}, 400, nil)
	call(post, secretPath+"/restore", "", "", gin.H{"license_key": codeExport.Codes[0]}, 200, nil)
	call(post, secretPath, "", "", gin.H{}, 200, &copied)
	if copied.Code != codeExport.Codes[0] {
		t.Fatal("restored card did not match the original code")
	}

	makeProof := func(private ed25519.PrivateKey, purpose, value string) gin.H {
		t.Helper()
		public := encoding.EncodeToString(private.Public().(ed25519.PublicKey))
		var challenge struct {
			ID      string `json:"challenge_id"`
			Context string `json:"signing_context"`
		}
		call(post, desktop+"/auth/challenges", "", "", gin.H{"purpose": purpose, "device_public_key": public}, 201, &challenge)
		proof := encoding.EncodeToString(ed25519.Sign(private, []byte(challenge.Context+"\n"+hash(value))))
		return gin.H{"challenge_id": challenge.ID, "proof": proof, "device_public_key": public}
	}
	deviceKey := func() ed25519.PrivateKey {
		t.Helper()
		_, key, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		return key
	}
	first, second := deviceKey(), deviceKey()
	activation := func(key ed25519.PrivateKey, code string) gin.H {
		body := makeProof(key, "activate", code)
		body["license_key"] = code
		return body
	}

	var session sessionEnvelope
	input := activation(first, codeExport.Codes[0])
	call(post, desktop+"/auth/activations", "", "", input, 200, &session)
	call(post, desktop+"/auth/activations", "", "", input, 401, nil)
	call(post, desktop+"/auth/activations", "", "", activation(second, codeExport.Codes[0]), 403, nil)
	call(post, desktop+"/auth/activations", "", "", activation(first, codeExport.Codes[0]), 200, &session)
	if session.License.State != "active" || session.Device.KeyID == "" {
		t.Fatal("activation summary incomplete")
	}
	recoveryPath := desktop + "/auth/sessions/recover"
	recoverFor := func(private ed25519.PrivateKey) gin.H {
		return makeProof(private, "recover", encoding.EncodeToString(private.Public().(ed25519.PublicKey)))
	}
	if call(post, recoveryPath, "", "", recoverFor(second), 401, nil) != "RECOVERY_UNAVAILABLE" {
		t.Fatal("unbound key recovered an unrelated authorization")
	}
	initialSession := session.Session
	recoveryProof := recoverFor(first)
	call(post, recoveryPath, "", "", recoveryProof, 200, &session)
	call(post, recoveryPath, "", "", recoveryProof, 401, nil)
	if session.Session.ID != initialSession.ID || session.Session.RefreshToken == initialSession.RefreshToken {
		t.Fatal("recovery did not rotate the existing session")
	}
	call(get, desktop+"/license", initialSession.AccessToken, "", nil, 401, nil)
	access := session.Session.AccessToken
	refreshToken := session.Session.RefreshToken
	licenseID := session.License.ID
	var wallets []walletView
	call(get, desktop+"/wallets", access, "", nil, 200, &wallets)
	if len(wallets) != 1 || wallets[0].Unit != aiMoneyUnit || wallets[0].Available != initialBalance ||
		len(wallets[0].Grants) != 1 || !wallets[0].Grants[0].ExpiresAt.Equal(*session.License.ValidUntil) {
		t.Fatalf("incorrect wallets: %+v", wallets)
	}
	var ledger struct {
		List   []LicenseLedgerEntry
		Next   bool `json:"has_next"`
		Cursor string
	}
	call(get, desktop+"/ledger/entries?limit=1", access, "", nil, 200, &ledger)
	if ledger.Next || ledger.Cursor != "" || len(ledger.List) != 1 {
		t.Fatal("activation created more than one balance grant")
	}
	firstEntry := ledger.List[0].ID
	call(get, desktop+"/ledger/entries/"+firstEntry, access, "", nil, 200, nil)
	call(get, desktop+"/wallets", "", "", nil, 401, nil)

	var historyBatch LicenseBatch
	call(post, batches, "", uuid.NewString(), batchData, 201, &historyBatch)
	if err := db.Model(&historyBatch).Update("ai_balance_micros", nil).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&plan).Update("ai_balance_micros", nil).Error; err != nil {
		t.Fatal(err)
	}
	newBalance := int64(490000000)
	planInput.AIBalanceMicros, planInput.DurationDays, planInput.DeviceLimit = &newBalance, 60, 2
	updatePlan := gin.H{"action": "edit", "reason": "调整后续发行额度", "expected_revision": plan.Revision, "terms": planInput}
	var replacement LicensePlanVersion
	call(post, plans+"/"+plan.ID+"/state", "", "", updatePlan, 200, &replacement)
	call(post, plans+"/"+plan.ID+"/state", "", "", updatePlan, 409, nil)
	call(post, batches, "", uuid.NewString(), batchData, 409, nil)
	call(get, plans+"?issuable=true", "", "", nil, 200, &planList)
	if replacement.ID == plan.ID || planList.Total != 1 || planList.Items[0].ID != replacement.ID {
		t.Fatalf("only the replacement should be issuable: %+v", planList)
	}
	var newBatch LicenseBatch
	newBatchData := batchData
	newBatchData.PlanVersionID = replacement.ID
	call(post, batches, "", uuid.NewString(), newBatchData, 201, &newBatch)
	if newBatch.AIBalanceMicros == nil || *newBatch.AIBalanceMicros != newBalance || newBatch.DurationDays != 60 || newBatch.DeviceLimit != 2 {
		t.Fatalf("new batch did not copy updated terms: %+v", newBatch)
	}
	call(post, plans+"/"+replacement.ID+"/state", "", "", stateInput{"retire", "结束发放", replacement.Revision}, 200, nil)

	var other sessionEnvelope
	call(post, desktop+"/auth/activations", "", "", activation(second, codeExport.Codes[1]), 200, &other)
	call(get, desktop+"/ledger/entries/"+firstEntry, other.Session.AccessToken, "", nil, 404, nil)
	taskKey := uuid.NewString()
	fingerprint := hash("sample-input")
	taskInput := gin.H{"title": "样片", "kind": "transcode", "config_version": "v1", "config_hash": hash("sample-config"),
		"episodes": []gin.H{{"input_fingerprint": fingerprint, "duration_ms": 12000}}}
	var task, taskReplay taskDetails
	call(post, desktop+"/tasks", access, taskKey, taskInput, 200, &task)
	call(post, desktop+"/tasks", access, taskKey, taskInput, 200, &taskReplay)
	if task.ID == "" || taskReplay.ID != task.ID || len(task.Episodes) != 1 {
		t.Fatal("task request was not replayed")
	}
	taskInput["title"] = "改参"
	call(post, desktop+"/tasks", access, taskKey, taskInput, 409, nil)
	taskURL := desktop + "/tasks/" + task.ID
	call(get, taskURL, other.Session.AccessToken, "", nil, 404, nil)
	var asset CloudAsset
	call(post, desktop+"/uploads", access, uuid.NewString(), gin.H{
		"task_id": task.ID, "purpose": "source_text", "content_type": "text/plain", "size_bytes": 1, "sha256": hash("x"), "consented": true,
	}, 200, &asset)
	assetPath := desktop + "/uploads/" + asset.ID
	call(post, assetPath+"/transfer-grants", other.Session.AccessToken, "", gin.H{}, 404, nil)
	call(post, assetPath+"/completion", other.Session.AccessToken, uuid.NewString(), gin.H{"sha256": asset.SHA256}, 404, nil)
	call(post, assetPath+"/transfer-grants", access, "", gin.H{}, 200, nil)
	var lease ExecutionLease
	leaseRequest := leaseInput{EpisodeID: task.Episodes[0].ID, Fingerprint: fingerprint, ConfigHash: task.ConfigHash, Stage: "transcode"}
	call(post, taskURL+"/execution-leases", access, uuid.NewString(), leaseRequest, 200, &lease)
	call(post, taskURL+"/execution-leases", access, uuid.NewString(), leaseRequest, 409, nil)
	leaseEvent := leaseEventInput{ID: uuid.NewString(), Sequence: 1, Stage: "transcode", State: "succeeded", ArtifactSHA256: hash("sample-output"), ArtifactBytes: 123}
	call(post, desktop+"/execution-leases/"+lease.ID+"/events", access, uuid.NewString(), gin.H{
		"generation_id": lease.GenerationID, "events": []leaseEventInput{leaseEvent},
	}, 200, nil)
	call(get, admin+"/tasks/"+task.ID, "", "", nil, 200, &task)
	if task.State != "succeeded" || task.CompletedCount != 1 || task.Episodes[0].ArtifactSHA256 != leaseEvent.ArtifactSHA256 {
		t.Fatalf("lease event did not update task and artifact metadata: %+v", task)
	}
	service.SetAdminReadAuthorization(func(_ context.Context, path string) bool { return path == "/api/v1/admin/tasks" })
	var overview struct{ Metrics []overviewMetric }
	call(get, admin+"/overview", "", "", nil, 200, &overview)
	if len(overview.Metrics) != 2 || overview.Metrics[0].Key != "active_tasks" || overview.Metrics[0].Value == nil || *overview.Metrics[0].Value != 0 {
		t.Fatalf("incorrect role-scoped overview: %+v", overview)
	}
	var issue SupportIssue
	call(post, desktop+"/issues", access, uuid.NewString(), gin.H{"description": "产物质量问题", "category": "task", "related": gin.H{"task_id": task.ID}}, 200, &issue)
	call(post, admin+"/support/issues/"+issue.ID+"/state", "", uuid.NewString(), gin.H{"action": "reply", "body": "已收到", "reason": "回复用户", "expected_revision": 1}, 200, nil)
	var issueDetail issueDetails
	call(get, desktop+"/issues/"+issue.ID, access, "", nil, 200, &issueDetail)
	if len(issueDetail.Messages) != 1 || issueDetail.Messages[0].Body != "已收到" || issueDetail.State != "waiting_customer" {
		t.Fatalf("support reply was not visible to the issue owner: %+v", issueDetail)
	}

	var redemptionBatch RedemptionBatch
	redemptionURL := admin + "/billing/redemption-batches"
	batchKey := uuid.NewString()
	rechargeInput := gin.H{"name": "测试充值", "ai_balance_micros": 5000000, "balance_duration_days": 60,
		"quantity": 2, "expires_at": time.Now().UTC().Add(time.Hour), "reason": "测试"}
	call(post, redemptionURL, "", batchKey, rechargeInput, 200, &redemptionBatch)
	var repeatedBatch RedemptionBatch
	call(post, redemptionURL, "", batchKey, rechargeInput, 200, &repeatedBatch)
	if repeatedBatch.ID != redemptionBatch.ID {
		t.Fatal("recharge batch did not replay")
	}
	var rechargeCodes struct{ Codes []string }
	call(post, redemptionURL+"/"+redemptionBatch.ID+"/export", "", "", gin.H{}, 200, &rechargeCodes)
	call(post, redemptionURL+"/"+redemptionBatch.ID+"/export", "", "", gin.H{}, 409, nil)
	redeem := gin.H{"redemption_code": rechargeCodes.Codes[0]}
	call(post, desktop+"/redemptions", other.Session.AccessToken, uuid.NewString(), redeem, 200, nil)
	call(post, desktop+"/redemptions", other.Session.AccessToken, uuid.NewString(), redeem, 200, nil)
	call(post, desktop+"/redemptions", access, uuid.NewString(), redeem, 400, nil)
	var credited []walletView
	call(get, desktop+"/wallets", other.Session.AccessToken, "", nil, 200, &credited)
	if credited[0].Available != 305000000 || len(credited[0].Grants) != 2 ||
		credited[0].Grants[1].Kind != "redemption" || !credited[0].Grants[1].ExpiresAt.After(*other.License.ValidUntil) {
		t.Fatalf("unexpected redemption balance: %+v", credited)
	}
	call(get, desktop+"/ledger/entries?limit=1", other.Session.AccessToken, "", nil, 200, &ledger)
	if !ledger.Next || ledger.Cursor == "" || len(ledger.List) != 1 || ledger.List[0].Kind != "redemption" {
		t.Fatal("missing next ledger page")
	}
	secondQuery := desktop + "/ledger/entries?limit=1&cursor=" + ledger.Cursor
	call(get, secondQuery+"&unit="+aiMoneyUnit, other.Session.AccessToken, "", nil, 400, nil)
	ledger.Cursor = ""
	call(get, secondQuery, other.Session.AccessToken, "", nil, 200, &ledger)
	if ledger.Next || len(ledger.List) != 1 || ledger.List[0].Kind != "activation_grant" {
		t.Fatal("incorrect continuation of ledger")
	}
	var eraseProviders []AIProvider
	for _, tier := range []string{"standard", "refined"} {
		var native AIProvider
		config := providerInput{Name: "火山去字幕 " + tier, Adapter: volcMediaKit, EraseMode: tier,
			Capabilities: []string{"erase", "speech_to_text"}, Token: "local-fixture-only", Priority: 100, Concurrency: 1, TimeoutSeconds: 60}
		call(post, admin+"/ai/providers", "", uuid.NewString(), config, 200, &native)
		stateURL := admin + "/ai/providers/" + native.ID + "/state"
		call(post, stateURL, "", uuid.NewString(), stateInput{"enable", "启用配置", native.Revision}, 200, &native)
		call(post, stateURL, "", uuid.NewString(), stateInput{"prefer", "选用处理档位", native.Revision}, 200, &native)
		picked, model, _, err := service.selectProvider(db, "erase", aiRoutingRequest{})
		if err != nil || picked.ID != native.ID || model.Model != tier {
			t.Fatalf("new draft quotes did not use the preferred server tier: %+v %+v %v", picked, model, err)
		}
		if !native.ExplicitCapabilities || len(native.Models) != 2 {
			t.Fatalf("administrator could not save both capabilities: %+v", native.Models)
		}
		eraseProviders = append(eraseProviders, native)
	}
	var previous AIProvider
	call(get, admin+"/ai/providers/"+eraseProviders[0].ID, "", "", nil, 200, &previous)
	if previous.Preferred {
		t.Fatal("more than one preferred provider for the same capability")
	}
	volc := eraseProviders[1]
	volcURL := admin + "/ai/providers/" + volc.ID + "/state"
	call(post, volcURL, "", uuid.NewString(), stateInput{"prefer_speech", "复用火山连接", volc.Revision}, 200, &volc)
	if speech, model, _, err := service.selectProvider(db, "speech_to_text", aiRoutingRequest{}); err != nil || speech.ID != volc.ID || model.Model != "asr-subtitles" {
		t.Fatalf("MediaKit connection did not route both capabilities: %+v %+v %v", speech, model, err)
	}
	call(post, volcURL, "", uuid.NewString(), providerInput{stateInput: stateInput{"set_erase_mode", "切换档位", volc.Revision}, EraseMode: "standard"}, 200, &volc)
	if erase, model, _, err := service.selectProvider(db, "erase", aiRoutingRequest{}); err != nil || erase.ID != volc.ID || model.Model != "standard" || !erase.Enabled {
		t.Fatalf("switching tiers required another connection: %+v %+v %v", erase, model, err)
	}
	if _, ok := providerModelFor(volc, "speech_to_text"); !ok {
		t.Fatal("changing the erase tier removed the speech capability")
	}
	capabilityUpdate := providerInput{stateInput: stateInput{"set_media_capabilities", "调整能力", volc.Revision},
		Capabilities: []string{"erase", "erase"}, EraseMode: "standard"}
	call(post, volcURL, "", uuid.NewString(), capabilityUpdate, 400, nil)
	capabilityUpdate.Capabilities = []string{"erase"}
	call(post, volcURL, "", uuid.NewString(), capabilityUpdate, 200, &volc)
	if _, ok := providerModelFor(volc, "speech_to_text"); ok || volc.PreferredSpeech || !volc.Enabled {
		t.Fatal("speech removal did not update the enabled provider route")
	}
	capabilityUpdate.Revision, capabilityUpdate.Capabilities = volc.Revision, []string{"erase", "speech_to_text", "title", "synopsis", "poster", "image_effects"}
	call(post, volcURL, "", uuid.NewString(), capabilityUpdate, 200, &volc)
	if !volc.Enabled || !volc.Preferred || volc.EraseMode != "standard" || len(volc.Models) != 6 {
		t.Fatal("adding text and drawing changed the existing MediaKit configuration")
	}
	for _, expected := range []ProviderModel{visualPolicyModel("poster"), visualPolicyModel("image_effects"),
		arkPolicyModel("title"), arkPolicyModel("synopsis")} {
		picked, model, _, err := service.selectProvider(db, expected.Capability, aiRoutingRequest{})
		if err != nil || picked.ID != volc.ID || model != expected {
			t.Fatalf("existing MediaKit provider did not route %s: %+v %v", expected.Capability, model, err)
		}
	}
	var storedProvider AIProvider
	if err := db.First(&storedProvider, "id = ?", volc.ID).Error; err != nil {
		t.Fatal(err)
	}
	if _, credential, ok := service.nativeSettings(storedProvider); !ok || credential.APIKey != "local-fixture-only" {
		t.Fatal("configuring capabilities discarded the existing API Key")
	}
	var ali AIProvider
	call(post, admin+"/ai/providers", "", uuid.NewString(), providerInput{Name: "阿里云语音识别", Adapter: aliyunASR, Region: "cn-shanghai",
		AppKey: "fixture-app", AccessKey: "fixture-ak", SecretKey: "fixture-sk", Priority: 100, Concurrency: 1, TimeoutSeconds: 60}, 200, &ali)
	aliURL := admin + "/ai/providers/" + ali.ID + "/state"
	call(post, aliURL, "", uuid.NewString(), stateInput{"enable", "启用配置", ali.Revision}, 200, &ali)
	call(post, aliURL, "", uuid.NewString(), stateInput{"prefer_speech", "切换语音供应商", ali.Revision}, 200, &ali)
	if speech, _, _, err := service.selectProvider(db, "speech_to_text", aiRoutingRequest{}); err != nil || speech.ID != ali.ID {
		t.Fatalf("optional Alibaba speech routing did not take effect: %+v %v", speech, err)
	}
	if erase, _, _, err := service.selectProvider(db, "erase", aiRoutingRequest{}); err != nil || erase.ID != volc.ID {
		t.Fatalf("switching speech also changed the erase route: %+v %v", erase, err)
	}
	call(post, volcURL, "", uuid.NewString(), stateInput{"disable", "", volc.Revision}, 200, nil)
	var catalog struct {
		Items []nativeModelOption `json:"items"`
	}
	call(get, admin+"/ai/providers/model-options?adapter="+volcEngine, "", "", nil, 200, &catalog)
	if len(catalog.Items) < 10 {
		t.Fatalf("missing Volcano model options: %+v", catalog)
	}
	for _, option := range catalog.Items {
		if !option.OfficialPricing || option.OfficialTariff == nil || option.OfficialTariff.SourceURL == "" {
			t.Fatalf("model catalog omitted the official tariff: %+v", option)
		}
	}
	nativeRoute := func(capability, model, version string) ProviderModel {
		t.Helper()
		for _, option := range catalog.Items {
			if option.Capability == capability && option.Model == model && option.Version == version {
				return option.ProviderModel
			}
		}
		t.Fatalf("missing declared model %s/%s/%s", capability, model, version)
		return ProviderModel{}
	}
	lite := nativeRoute("title", arkLiteModel, "260915")
	pro := nativeRoute("title", "doubao-seed-2-1-pro-260915", "260915")
	voice := nativeRoute("speech_to_text", "volc.seedasr.auc", "2.0")
	textPoster := nativeRoute("poster", volcTextToImage, volcVisualVersion)
	imagePoster := nativeRoute("poster", volcImageToImage, volcVisualVersion)
	volcInput := providerInput{Name: "火山统一连接", Adapter: volcEngine,
		Models: []ProviderModel{lite, pro, voice, textPoster}, Priority: 10, Concurrency: 1, TimeoutSeconds: 60}
	call(post, admin+"/ai/providers", "", uuid.NewString(), volcInput, 400, nil)
	volcInput.Token = "test-iam-key"
	var unified AIProvider
	call(post, admin+"/ai/providers", "", uuid.NewString(), volcInput, 200, &unified)
	if !unified.ExplicitModels || len(unified.Models) != 4 || unified.Models[1].ExecutionAdapter != volcArkResponses ||
		unified.Models[2].ExecutionAdapter != volcASR || unified.Models[3].ExecutionAdapter != volcVisual {
		t.Fatalf("private routes were not saved independently: %+v", unified.Models)
	}
	configURL := admin + "/ai/providers/" + unified.ID + "/state"
	var providerFinance providerFinanceView
	call(get, admin+"/ai/providers/"+unified.ID+"?view=finance", "", "", nil, 200, &providerFinance)
	if providerFinance.Configured || providerFinance.Balance != nil {
		t.Fatal("unconfigured account appeared to have a confirmed balance")
	}
	call(post, configURL, "", uuid.NewString(), providerInput{
		stateInput:       stateInput{"set_billing_credentials", "配置测试费用查询", unified.Revision},
		BillingAccessKey: "test-finance-ak", BillingSecretKey: "test-finance-sk",
	}, 200, &unified)
	storedProvider = AIProvider{}
	if err := db.First(&storedProvider, "id = ?", unified.ID).Error; err != nil {
		t.Fatal(err)
	}
	if credential, err := service.readNativeCredentials(storedProvider); err != nil || credential.APIKey != "test-iam-key" ||
		credential.Billing == nil || credential.Billing.AccessKey != "test-finance-ak" || credential.Billing.SecretKey != "test-finance-sk" {
		t.Fatal("finance setup overwrote the inference key or failed to save the fee credential")
	}
	call(post, configURL, "", uuid.NewString(), stateInput{"enable", "", unified.Revision}, 200, &unified)
	call(post, configURL, "", uuid.NewString(), providerInput{
		stateInput: stateInput{"set_model_costs", "配置火山模型测试费率", unified.Revision},
		ModelCosts: []AIModelCost{
			{ProviderModel: lite, Meter: aiRequestMeter, RateMicros: 50000},
			{ProviderModel: pro, Meter: aiRequestMeter, RateMicros: 10000},
			{ProviderModel: textPoster, Meter: aiRequestMeter, RateMicros: 20000},
		},
	}, 200, &unified)
	budget := AIBillingBudget{Meter: aiRequestMeter, PriceMicros: 100000,
		Limit: AIUsage{InputTokens: 4096, OutputTokens: 512}}
	if chosen, model, cost, err := service.selectProvider(db, "title", aiRoutingRequest{budget: &budget, dispatch: true}); err != nil ||
		chosen.ID != unified.ID || model != lite || cost.SourceURL != arkPriceURL {
		t.Fatalf("official Ark Lite tariff was not used for routing: %+v %+v %v", model, cost, err)
	}
	posterRequest := aiRoutingRequest{budget: &budget, assets: []CloudAsset{{Purpose: "reference_image"}}}
	if _, _, _, err := service.selectProvider(db, "poster", posterRequest); err == nil {
		t.Fatal("unconfigured image-to-image model was selected implicitly")
	}
	wrong := imagePoster
	wrong.ExecutionAdapter = volcMediaKit
	call(post, configURL, "", uuid.NewString(), providerInput{
		stateInput: stateInput{"set_model_routes", "", unified.Revision}, Models: []ProviderModel{lite, wrong},
	}, 400, nil)
	call(post, configURL, "", uuid.NewString(), providerInput{
		stateInput: stateInput{"set_model_routes", "", unified.Revision}, Models: []ProviderModel{lite, pro, voice, textPoster, imagePoster},
	}, 200, &unified)
	call(post, configURL, "", uuid.NewString(), providerInput{
		stateInput: stateInput{"set_model_costs", "配置图生图测试费率", unified.Revision},
		ModelCosts: append(unified.ModelCosts, AIModelCost{ProviderModel: imagePoster, Meter: aiRequestMeter, RateMicros: 15000}),
	}, 200, &unified)
	if _, _, _, err := service.selectProvider(db, "poster", posterRequest); err == nil {
		t.Fatal("an old manual rate bypassed the image-to-image budget")
	}
	budget.PriceMicros = 250000
	if _, model, cost, err := service.selectProvider(db, "poster", posterRequest); err != nil || model != imagePoster || cost.SourceURL != editingPriceURL {
		t.Fatalf("officially priced image-to-image model did not handle the reference input: %+v %+v %v", model, cost, err)
	}
	call(post, configURL, "", uuid.NewString(), stateInput{"disable", "", unified.Revision}, 200, nil)
	var provider AIProvider
	titleModel := ProviderModel{Capability: "title", Model: "test", Version: "v1"}
	expensiveModel := ProviderModel{Capability: "title", Model: "expensive", Version: "v1"}
	posterModel := ProviderModel{Capability: "poster", Model: "test", Version: "v1"}
	videoModel := ProviderModel{Capability: "video_generation", Model: "test-video", Version: "v1"}
	call(post, admin+"/ai/providers", "", uuid.NewString(), providerInput{stateInput: stateInput{Reason: "验证适配器"},
		Name: "测试供应商", Adapter: "TEST", SecretRef: "GINADMIN_AI_TEST_TOKEN",
		Models:   []ProviderModel{expensiveModel, titleModel, posterModel, videoModel},
		Priority: 1, Concurrency: 1, TimeoutSeconds: 60}, 200, &provider)
	providerURL := admin + "/ai/providers/" + provider.ID + "/state"
	call(post, providerURL, "", uuid.NewString(), stateInput{"test", "核对可用性", provider.Revision}, 200, &provider)
	if provider.Health != "healthy" {
		t.Fatalf("provider probe did not succeed: %+v", provider)
	}
	call(post, providerURL, "", uuid.NewString(), stateInput{"enable", "启用测试", provider.Revision}, 200, &provider)
	var price AIPriceVersion
	priceURL := admin + "/billing/prices"
	storyboardPriceURL := desktop + "/ai-prices/storyboard"
	call(get, storyboardPriceURL, other.Session.AccessToken, "", nil, 409, nil)
	var storyboardPrice AIPriceVersion
	call(post, priceURL, "", uuid.NewString(), gin.H{"capability": "storyboard", "price_micros": 500000}, 200, &storyboardPrice)
	call(post, priceURL+"/"+storyboardPrice.ID+"/state", "", uuid.NewString(), stateInput{"publish", "应用分镜测试价", storyboardPrice.Revision}, 200, nil)
	var roundPrice struct {
		Amount int64  `json:"amount_per_round"`
		Unit   string `json:"unit"`
	}
	call(get, storyboardPriceURL, other.Session.AccessToken, "", nil, 200, &roundPrice)
	if roundPrice.Amount != 500000 || roundPrice.Unit != aiMoneyUnit {
		t.Fatalf("estimate did not use the effective storyboard retail price: %+v", roundPrice)
	}
	call(post, priceURL, "", uuid.NewString(), gin.H{"capability": "title", "meter": "tokens", "price_micros": 200000}, 200, &price)
	if !strings.HasPrefix(price.Version, "v-") {
		t.Fatal("price version was not generated by the server")
	}
	call(post, priceURL+"/"+price.ID+"/state", "", uuid.NewString(), stateInput{"publish", "", price.Revision}, 400, nil)
	call(post, priceURL+"/"+price.ID+"/state", "", uuid.NewString(), stateInput{"publish", "应用测试价", price.Revision}, 200, nil)
	var jobTask taskDetails
	call(post, desktop+"/tasks", other.Session.AccessToken, uuid.NewString(), taskInput, 200, &jobTask)
	jobTaskPath := desktop + "/tasks/" + jobTask.ID
	var quote AIQuote
	aiInput := gin.H{"original_title": "剧名"}
	quoteRequest := gin.H{
		"episode_id": jobTask.Episodes[0].ID, "capability": "title", "input": aiInput,
	}
	call(post, jobTaskPath+"/ai-quotes", other.Session.AccessToken, uuid.NewString(), quoteRequest, 503, nil)
	costs := []AIModelCost{
		{ProviderModel: expensiveModel, Meter: aiTokenMeter, RateMicros: 500000, OutputRateMicros: 800000},
		{ProviderModel: titleModel, Meter: aiTokenMeter, RateMicros: 40000, OutputRateMicros: 100000},
		{ProviderModel: posterModel, Meter: aiRequestMeter},
		{ProviderModel: videoModel, Meter: aiReceiptMeter, MaximumCostMicros: 80000},
	}
	call(post, providerURL, "", uuid.NewString(), providerInput{
		stateInput: stateInput{"set_model_costs", "录入测试模型成本", provider.Revision}, ModelCosts: costs,
	}, 200, &provider)
	call(post, jobTaskPath+"/ai-quotes", other.Session.AccessToken, uuid.NewString(), quoteRequest, 200, &quote)
	var storedQuote AIQuote
	if err := db.First(&storedQuote, "id = ?", quote.ID).Error; err != nil || storedQuote.ProviderID != nil || storedQuote.Billing == nil || quote.Amount <= 200000 {
		t.Fatalf("quote pinned a vendor or missed the budget: %+v %v", storedQuote, err)
	}
	// Updating the cost table between quote and submission does not invalidate the customer price.
	costs[1].RateMicros = 50000
	call(post, providerURL, "", uuid.NewString(), providerInput{
		stateInput: stateInput{"set_model_costs", "更新测试模型成本", provider.Revision}, ModelCosts: costs,
	}, 200, &provider)
	var submitted AIJob
	jobKey := uuid.NewString()
	jobInput := gin.H{"quote_id": quote.ID, "accepted_amount": quote.Amount, "input": aiInput}
	call(post, jobTaskPath+"/ai-jobs", other.Session.AccessToken, jobKey, jobInput, 200, &submitted)
	var finished jobDetails
	for deadline := time.Now().Add(12 * time.Second); time.Now().Before(deadline); {
		call(get, admin+"/ai/jobs/"+submitted.ID, "", "", nil, 200, &finished)
		if finished.State == "succeeded" {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if finished.State != "succeeded" || finished.SettledAmount == nil || *finished.SettledAmount != 60000 || len(finished.Attempts) != 1 ||
		finished.ResultFileID == nil || !artifactStaged.Load() || finished.Model != "test" || submitted.ProviderID != "" ||
		finished.UsageCostMicros == nil || *finished.UsageCostMicros != 17500 || finished.CostMicros != nil || finished.MarginMicros != nil {
		t.Fatalf("AI result was not verified and settled: %+v", finished)
	}
	var submittedReplay AIJob
	call(post, jobTaskPath+"/ai-jobs", other.Session.AccessToken, jobKey, jobInput, 200, &submittedReplay)
	if submitted.ID != submittedReplay.ID {
		t.Fatal("AI submission replay created another job")
	}
	call(post, desktop+"/artifacts/"+submitted.ID+"/download-grants", other.Session.AccessToken, "", gin.H{}, 200, nil)
	call(post, desktop+"/artifacts/"+submitted.ID+"/download-grants", access, "", gin.H{}, 404, nil)
	call(get, desktop+"/wallets", other.Session.AccessToken, "", nil, 200, &credited)
	if credited[0].Available != 304940000 || credited[0].Reserved != 0 || credited[0].ConsumedNet != 60000 {
		t.Fatalf("AI settlement double counted or did not clear its hold: %+v", credited)
	}
	call(post, admin+"/ai/jobs/"+submitted.ID+"/reviews", "", uuid.NewString(), stateInput{"dispute", "测试争议", finished.Revision}, 200, nil)
	call(get, admin+"/ai/jobs/"+submitted.ID, "", "", nil, 200, &finished)
	if finished.ReconciliationID == nil {
		t.Fatal("missing reconciliation case")
	}
	var dispute ReconciliationCase
	casePath := admin + "/billing/reconciliation/" + *finished.ReconciliationID
	call(get, casePath, "", "", nil, 200, &dispute)
	refundKey := uuid.NewString()
	refund := stateInput{"refund", "完成复核", dispute.Revision}
	call(post, casePath+"/resolve", "", refundKey, refund, 200, nil)
	call(post, casePath+"/resolve", "", refundKey, refund, 200, nil)
	call(get, desktop+"/wallets", other.Session.AccessToken, "", nil, 200, &credited)
	if credited[0].Available != 305000000 || credited[0].Reserved != 0 || credited[0].ConsumedNet != 0 {
		t.Fatalf("refund did not reverse exactly the original charge: %+v", credited)
	}
	var finance struct {
		Finance aiFinancialTotals `json:"finance"`
	}
	call(get, admin+"/ai/jobs?capability=title&cost_status=pending&page=2&limit=1", "", "", nil, 200, &finance)
	if finance.Finance.RevenueMicros != 0 || finance.Finance.UsageCostMicros != 17500 || finance.Finance.CostMicros != 0 ||
		finance.Finance.MarginMicros != 0 || finance.Finance.Pending != 1 || finance.Finance.Confirmed != 0 {
		t.Fatalf("estimated cost was treated as actual in financial totals: %+v", finance)
	}
	var confirmedTitle AIJob
	call(get, admin+"/ai/jobs/"+submitted.ID, "", "", nil, 200, &finished)
	call(post, admin+"/ai/jobs/"+submitted.ID+"/reviews", "", uuid.NewString(), gin.H{
		"action": "confirm_cost", "expected_revision": finished.Revision, "cost_micros": 16000, "reason": "核对标题供应商账单",
	}, 200, &confirmedTitle)
	if confirmedTitle.CostSource != "invoice" || confirmedTitle.MarginMicros == nil || *confirmedTitle.MarginMicros != -16000 ||
		confirmedTitle.UsageCostMicros == nil || *confirmedTitle.UsageCostMicros != 17500 {
		t.Fatalf("confirmed invoice replaced the usage estimate or lost the refund: %+v", confirmedTitle)
	}
	call(post, priceURL, "", uuid.NewString(), gin.H{"capability": "poster", "version": "v1",
		"price_micros": 0, "reason": "测试海报价"}, 200, &price)
	call(post, priceURL+"/"+price.ID+"/state", "", uuid.NewString(), stateInput{"publish", "应用测试价", price.Revision}, 200, nil)
	materialInput := gin.H{
		"title": "样片海报", "kind": "materials", "config_version": "materials-v1", "config_hash": hash("poster-config"),
		"episodes": []gin.H{{"input_fingerprint": hash("poster-config"), "duration_ms": 1000}},
	}
	var materialTask taskDetails
	call(post, desktop+"/tasks", other.Session.AccessToken, uuid.NewString(), materialInput, 200, &materialTask)
	materialPath := desktop + "/tasks/" + materialTask.ID
	var titleQuote AIQuote
	call(post, materialPath+"/ai-quotes", other.Session.AccessToken, uuid.NewString(), gin.H{
		"episode_id": materialTask.Episodes[0].ID, "capability": "title", "input": aiInput,
	}, 200, &titleQuote)
	if titleQuote.Amount != quote.Amount || titleQuote.Unit != aiMoneyUnit {
		t.Fatalf("material title quote did not use the title price: %+v", titleQuote)
	}
	call(post, materialPath+"/ai-quotes", other.Session.AccessToken, uuid.NewString(), gin.H{
		"episode_id": materialTask.Episodes[0].ID, "capability": "erase", "input": aiInput,
	}, 400, nil)
	call(post, materialPath+"/ai-quotes", other.Session.AccessToken, uuid.NewString(), gin.H{
		"episode_id": materialTask.Episodes[0].ID, "capability": "poster", "input": gin.H{"title": "剧名"},
	}, 200, &quote)
	call(post, materialPath+"/ai-jobs", other.Session.AccessToken, uuid.NewString(),
		gin.H{"quote_id": quote.ID, "confirmed": true, "accepted_amount": 99}, 400, nil)
	call(post, materialPath+"/ai-jobs", other.Session.AccessToken, uuid.NewString(),
		gin.H{"quote_id": quote.ID, "confirmed": true, "input": gin.H{"model": "client-selected"}}, 400, nil)
	call(post, materialPath+"/ai-jobs", other.Session.AccessToken, uuid.NewString(),
		gin.H{"quote_id": quote.ID, "confirmed": true}, 200, &submitted)
	for deadline := time.Now().Add(12 * time.Second); time.Now().Before(deadline); {
		call(get, materialPath, other.Session.AccessToken, "", nil, 200, &materialTask)
		if materialTask.State == "succeeded" {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if materialTask.State != "succeeded" || materialTask.CompletedCount != 1 {
		var job jobDetails
		call(get, admin+"/ai/jobs/"+submitted.ID, "", "", nil, 200, &job)
		t.Fatalf("material task did not complete when its AI result was verified: %+v", job)
	}
	call(post, priceURL, "", uuid.NewString(), gin.H{"capability": "video_generation", "version": "v1",
		"price_micros": 100000, "reason": "视频报价"}, 200, &price)
	call(post, priceURL+"/"+price.ID+"/state", "", uuid.NewString(), stateInput{"publish", "应用视频价", price.Revision}, 200, nil)
	call(post, desktop+"/tasks", other.Session.AccessToken, uuid.NewString(), materialInput, 200, &materialTask)
	materialPath = desktop + "/tasks/" + materialTask.ID
	call(post, materialPath+"/ai-quotes", other.Session.AccessToken, uuid.NewString(), gin.H{
		"episode_id": materialTask.Episodes[0].ID, "capability": "video_generation",
		"input": gin.H{"prompt": "生成短剧片头", "duration_ms": 3000},
	}, 200, &quote)
	if quote.Amount != 300000 {
		t.Fatalf("video quote did not reserve the requested duration: %+v", quote)
	}
	// The existing quote stays vendor-neutral. Submission must use the current capability policy.
	const capabilityPath = "/ai/capabilities"
	videoRoutes := admin + capabilityPath + "/video_generation/routes"
	alternateModel := ProviderModel{Capability: videoModel.Capability, Model: "alternate-video", Version: "v2"}
	var alternate AIProvider
	call(post, admin+"/ai/providers", "", uuid.NewString(), providerInput{stateInput: stateInput{Reason: "验证视频候选"},
		Name: "备用视频供应商", Adapter: "TEST", SecretRef: "GINADMIN_AI_TEST_TOKEN", Models: []ProviderModel{alternateModel},
		ModelCosts: []AIModelCost{{ProviderModel: alternateModel, Meter: aiReceiptMeter, MaximumCostMicros: 80000}},
		Priority:   0, Concurrency: 1, TimeoutSeconds: 60}, 200, &alternate)
	call(post, admin+"/ai/providers/"+alternate.ID+"/state", "", uuid.NewString(), stateInput{"enable", "启用测试", alternate.Revision}, 200, &alternate)
	readVideoCard := func() capabilityView {
		t.Helper()
		var catalog struct{ Items []capabilityView }
		call(get, admin+capabilityPath, "", "", nil, 200, &catalog)
		for _, item := range catalog.Items {
			if item.Capability == "video_generation" {
				return item
			}
		}
		t.Fatal("video capability card is missing")
		return capabilityView{}
	}
	if card := readVideoCard(); card.Mode != "auto" || len(card.Models) != 2 || !card.Models[0].Assigned || !card.Models[1].Assigned {
		t.Fatalf("automatic capability did not enroll the new support: %+v", card)
	}
	manualRoute := gin.H{"expected_revision": 0, "reason": "只使用指定视频模型", "routes": []capabilityRoute{routeForModel(provider, videoModel)}}
	var policy AICapabilityPolicy
	call(post, videoRoutes, "", uuid.NewString(), manualRoute, 200, &policy)
	call(post, videoRoutes, "", uuid.NewString(), manualRoute, 409, nil)
	newVersion := alternateModel
	newVersion.Version = "v3"
	call(post, admin+"/ai/providers/"+alternate.ID+"/state", "", uuid.NewString(), providerInput{
		stateInput: stateInput{"set_model_routes", "验证自动接入与手动锁定", alternate.Revision}, Models: []ProviderModel{alternateModel, newVersion},
	}, 200, &alternate)
	call(get, admin+"/ai/providers/"+provider.ID, "", "", nil, 200, &provider)
	call(post, providerURL, "", uuid.NewString(), stateInput{"disable", "验证手动模型停用", provider.Revision}, 200, &provider)
	var disabled, excluded bool
	card := readVideoCard()
	for _, model := range card.Models {
		disabled = disabled || model.ProviderID == provider.ID && model.Assigned && model.State == "provider_disabled"
		excluded = excluded || model.ProviderID == alternate.ID && !model.Assigned && model.State == "ready"
	}
	if card.Mode != "manual" || !disabled || !excluded || len(card.Models) != 3 || slices.ContainsFunc(card.Models, func(model capabilityModelView) bool {
		return model.ProviderID == alternate.ID && model.Assigned
	}) {
		t.Fatalf("manual capability lost its selected provider or enrolled the alternative: %+v", card)
	}
	if fault := call(post, materialPath+"/ai-quotes", other.Session.AccessToken, uuid.NewString(), gin.H{
		"episode_id": materialTask.Episodes[0].ID, "capability": "video_generation",
		"input": gin.H{"prompt": "生成短剧片头", "duration_ms": 3000},
	}, 503, nil); fault != "PROVIDER_UNAVAILABLE" {
		t.Fatalf("quote used an excluded provider: %s", fault)
	}
	submitKey := uuid.NewString()
	if fault := call(post, materialPath+"/ai-jobs", other.Session.AccessToken, submitKey,
		gin.H{"quote_id": quote.ID, "confirmed": true}, 503, nil); fault != "PROVIDER_UNAVAILABLE" {
		t.Fatalf("submission used an excluded provider: %s", fault)
	}
	call(post, providerURL, "", uuid.NewString(), stateInput{"enable", "恢复演示供应商", provider.Revision}, 200, &provider)
	call(post, materialPath+"/ai-jobs", other.Session.AccessToken, submitKey,
		gin.H{"quote_id": quote.ID, "confirmed": true}, 200, &submitted)
	manualRoute["expected_revision"] = policy.Revision
	manualRoute["routes"] = []capabilityRoute{routeForModel(alternate, alternateModel)}
	call(post, videoRoutes, "", uuid.NewString(), manualRoute, 200, &policy)
	if card := readVideoCard(); policy.Revision != 2 || card.Revision != 2 || policy.Routes[0].ProviderID != alternate.ID {
		t.Fatalf("manual reassignment did not persist: %+v %+v", card, policy)
	}
	jobPath := admin + "/ai/jobs/" + submitted.ID
	finished = jobDetails{}
	for deadline := time.Now().Add(12 * time.Second); time.Now().Before(deadline); {
		call(get, jobPath, "", "", nil, 200, &finished)
		if finished.State == "reconciling" {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if finished.ProviderID != provider.ID || finished.Model != videoModel.Model || finished.State != "reconciling" ||
		finished.SettledAmount != nil || finished.Attempts[0].LastError != "provider_budget_exceeded" ||
		finished.CostMicros == nil || *finished.CostMicros != 90000 {
		t.Fatalf("over-budget video was not held for reconciliation: %+v", finished)
	}
	call(get, admin+"/ai/providers/"+provider.ID, "", "", nil, 200, &provider)
	if provider.ModelCosts[3].BlockedReason != "provider_budget_exceeded" {
		t.Fatalf("over-budget video model remained eligible: %+v", provider.ModelCosts)
	}
	call(get, desktop+"/wallets", other.Session.AccessToken, "", nil, 200, &credited)
	if credited[0].Reserved != 300000 || credited[0].ConsumedNet != 0 {
		t.Fatalf("the over-budget reply settled the customer's reservation: %+v", credited)
	}
	var reviewed AIJob
	call(post, jobPath+"/reviews", "", uuid.NewString(), gin.H{
		"action": "confirm_cost", "expected_revision": finished.Revision, "cost_micros": 90000, "reason": "核对原供应商账单",
	}, 200, &reviewed)
	call(post, jobPath+"/reviews", "", uuid.NewString(), stateInput{"check", "核实原作业", reviewed.Revision}, 200, nil)
	for deadline := time.Now().Add(12 * time.Second); time.Now().Before(deadline); {
		call(get, jobPath, "", "", nil, 200, &finished)
		if finished.State == "succeeded" {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if finished.State != "succeeded" || finished.SettledAmount == nil || *finished.SettledAmount != 125000 ||
		finished.CostSource != "invoice" || finished.MarginMicros == nil || *finished.MarginMicros != 35000 {
		t.Fatalf("video was not settled for its actual usage after verifying the invoice: %+v", finished)
	}
	var notice SystemNotice
	call(post, admin+"/system/notices", "", uuid.NewString(), gin.H{"title": "服务公告", "summary": "测试摘要", "body": "公告正文", "audience": "active", "min_version": "1.2.0", "reason": "公告测试"}, 200, &notice)
	if notice.Body != "公告正文" || notice.BodyHTML != "" {
		t.Fatalf("plain notice was changed: %+v", notice)
	}
	call(post, admin+"/system/notices/"+notice.ID+"/state", "", uuid.NewString(), gin.H{
		"action": "edit", "expected_revision": notice.Revision, "reason": "更新排版", "title": notice.Title, "summary": notice.Summary, "audience": notice.Audience, "min_version": notice.MinVersion,
		"body_html": `<h2>更新内容</h2><p class="legacy"><strong>公告</strong>正文<br>下一行</p><ul><li>第一项</li></ul><script>不可见</script>`,
	}, 200, &notice)
	call(post, admin+"/system/notices/"+notice.ID+"/state", "", uuid.NewString(), stateInput{"publish", "确认发布", notice.Revision}, 200, nil)
	call(get, desktop+"/notices/"+notice.ID+"?client_version=1.1.0", access, "", nil, 404, nil)
	var visibleNotice SystemNotice
	call(get, desktop+"/notices/"+notice.ID+"?client_version=1.2.0", access, "", nil, 200, &visibleNotice)
	if visibleNotice.Body != "更新内容\n公告正文\n下一行\n第一项" ||
		visibleNotice.BodyHTML != `<h2>更新内容</h2><p><strong>公告</strong>正文<br/>下一行</p><ul><li>第一项</li></ul>` {
		t.Fatalf("notice did not preserve safe formatting and text fallback: %+v", visibleNotice)
	}
	var listedNotices []SystemNotice
	call(get, desktop+"/notices?client_version=1.2.0", access, "", nil, 200, &listedNotices)
	if len(listedNotices) != 1 || listedNotices[0].BodyHTML != "" || listedNotices[0].Body != visibleNotice.Body {
		t.Fatalf("notice list did not preserve the legacy text: %+v", listedNotices)
	}
	call(get, desktop+"/updates/latest?current_version=1.2.0&platform=win32&arch=x64&channel=stable", "", "", nil, 200, nil)
	releaseDir := t.TempDir()
	t.Setenv("GINADMIN_RELEASE_DIR", releaseDir)
	t.Setenv("GINADMIN_RELEASE_BASE_URL", "https://releases.example.invalid/windows")
	signKey := deviceKey()
	t.Setenv("GINADMIN_RELEASE_PUBLIC_KEY", encoding.EncodeToString(signKey.Public().(ed25519.PublicKey)))
	packageBytes := []byte("signed release fixture")
	manifest := ReleaseManifest{Platform: "win32", Arch: "x64", Channel: "stable", Version: "2.0.0", MinVersion: "1.5.0",
		Artifact: "workbench-2.0.0.exe", SHA256: hash(string(packageBytes)), SizeBytes: int64(len(packageBytes)), Notes: "测试发布"}
	if err := os.WriteFile(filepath.Join(releaseDir, manifest.Artifact), packageBytes, 0600); err != nil {
		t.Fatal(err)
	}
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	signed := encoding.EncodeToString(ed25519.Sign(signKey, manifestJSON))
	var release ClientRelease
	releaseURL := admin + "/system/releases"
	call(post, releaseURL, "", uuid.NewString(), gin.H{"manifest": manifest, "signature": signed, "reason": "录入测试发布包"}, 200, &release)
	releaseURL += "/" + release.ID + "/state"
	call(post, releaseURL, "", uuid.NewString(), stateInput{"verify", "校验测试发布包", release.Revision}, 200, &release)
	if release.State != "candidate" || release.VerifiedAt == nil {
		t.Fatal("release verification was not persisted")
	}
	call(post, releaseURL, "", uuid.NewString(), stateInput{"publish", "发布测试版本", release.Revision}, 200, &release)
	var update struct {
		Available bool   `json:"update_available"`
		Required  bool   `json:"required"`
		Latest    string `json:"latest_version"`
	}
	updateURL := desktop + "/updates/latest?current_version=1.2.0&platform=win32&arch=x64&channel=stable"
	call(get, updateURL, "", "", nil, 200, &update)
	if !update.Available || !update.Required || update.Latest != "2.0.0" {
		t.Fatalf("published version not visible: %+v", update)
	}
	call(post, releaseURL, "", uuid.NewString(), stateInput{"pause", "暂停测试分发", release.Revision}, 200, nil)
	call(get, updateURL, "", "", nil, 200, &update)
	if update.Available || update.Required {
		t.Fatalf("paused version still visible: %+v", update)
	}
	failedSwitch := makeProof(first, "switch", codeExport.Codes[1])
	failedSwitch["new_license_key"] = codeExport.Codes[1]
	call(post, desktop+"/auth/license-switches", access, "", failedSwitch, 403, nil)
	call(get, desktop+"/wallets", access, "", nil, 200, nil)

	refresh := func(private ed25519.PrivateKey, token string, status int) sessionEnvelope {
		t.Helper()
		input := makeProof(private, "refresh", token)
		input["refresh_token"] = token
		input["device_profile"] = deviceProfile{
			Code: "MB-012345-ABCDEF-012345-ABCDEF", Source: "board_serial",
			BoardMaker: "设备制造商", BoardModel: "Test Board", BoardVer: "V1",
			System: &systemProfile{
				OS: "Microsoft Windows 10 专业版 10.0.19045", Architecture: "x64", OSSummary: "Windows 10 x64 专业版",
				GPU: []string{"NVIDIA GeForce RTX 3060"}, GPUHardwareOnly: true,
			},
		}
		var state sessionEnvelope
		call(post, desktop+"/auth/sessions/refresh", "", "", input, status, &state)
		return state
	}
	refresh(second, refreshToken, 401)
	rotation := refresh(first, refreshToken, 200)
	recovery := refresh(first, refreshToken, 200)
	if rotation.Session.RefreshToken != recovery.Session.RefreshToken || refreshToken == recovery.Session.RefreshToken {
		t.Fatal("refresh retry did not recover the rotated credential")
	}
	access = recovery.Session.AccessToken
	if recovery.Device.ID != session.Device.ID || recovery.Device.KeyID != session.Device.KeyID ||
		recovery.Device.DeviceCode != "MB-012345-ABCDEF-012345-ABCDEF" || recovery.Device.Summary != "Windows 10 x64 专业版" {
		t.Fatal("refresh did not update the code and summary on the original binding")
	}
	var deviceDetail struct {
		DeviceCode string         `json:"device_code"`
		LastIP     string         `json:"last_ip"`
		IPRegion   string         `json:"ip_region"`
		Hardware   map[string]any `json:"hardware"`
		System     *systemProfile `json:"system"`
	}
	call(get, admin+"/devices/bindings/"+session.Device.ID, "", "", nil, 200, &deviceDetail)
	if deviceDetail.DeviceCode != recovery.Device.DeviceCode || deviceDetail.Hardware["board_model"] != "Test Board" ||
		deviceDetail.LastIP != "127.0.0.1" || deviceDetail.IPRegion != "本机回环" || deviceDetail.System == nil ||
		len(deviceDetail.System.GPU) != 1 || deviceDetail.System.GPU[0] != "NVIDIA GeForce RTX 3060" {
		t.Fatalf("unexpected admin device information: %+v", deviceDetail)
	}
	legacy := LicenseDevice{SystemInfo: []byte(`{"os_version":"Windows 10","gpu_models":["Todesk Virtual Display Adapter"]}`)}
	legacyDetail, err := json.Marshal(service.deviceDetails(legacy))
	if err != nil || bytes.Contains(legacyDetail, []byte("Todesk Virtual Display Adapter")) {
		t.Fatal("unfiltered legacy GPU data was returned")
	}
	var clientDevices []map[string]any
	call(get, desktop+"/devices", access, "", nil, 200, &clientDevices)
	if len(clientDevices) != 1 || clientDevices[0]["last_ip"] != nil || clientDevices[0]["hardware"] != nil {
		t.Fatal("internal device details leaked into desktop response")
	}

	var list struct {
		Items []cardView
		Total int
	}
	call(get, cards+"?state=active&batch_id="+batch.ID, "", "", nil, 200, &list)
	if list.Total != 2 || len(list.Items) != 2 || list.Items[0].BindingCount == nil || *list.Items[0].BindingCount != 1 {
		t.Fatalf("card list has wrong effective state or binding count: %v", list)
	}
	call(get, cards+"/"+licenseID, "", "", nil, 200, nil)
	call(get, admin+"/devices/bindings?license_id="+licenseID, "", "", nil, 200, nil)
	call(post, admin+"/billing/ledger/export?license_id="+licenseID, "", "", gin.H{}, 200, nil)
	call(get, admin+"/licenses/events?subject_id="+licenseID, "", "", nil, 200, nil)

	call(post, batches+"/"+batch.ID+"/state", "", "", stateInput{"freeze", "暂停发放", batch.Revision}, 200, &batch)
	var summary struct{ License cardView }
	call(get, desktop+"/license", access, "", nil, 200, &summary)
	if summary.License.State != "frozen" {
		t.Fatal("batch freeze was not reflected on card")
	}
	call(get, desktop+"/wallets", access, "", nil, 200, nil)
	call(post, desktop+"/auth/activations", "", "", activation(second, codeExport.Codes[2]), 403, nil)
	call(post, batches+"/"+batch.ID+"/state", "", "", stateInput{"restore", "恢复发放", batch.Revision}, 200, &batch)

	deviceID := session.Device.ID
	call(get, desktop+"/devices/"+deviceID+"/unbind-eligibility", access, "", nil, 200, nil)
	var unbind LicenseUnbind
	req := gin.H{"device_id": deviceID, "reason": "更换电脑", "expected_revision": session.Device.Revision}
	key := uuid.NewString()
	call(post, desktop+"/device-unbind-requests", access, key, req, 202, &unbind)
	call(post, desktop+"/device-unbind-requests", access, key, req, 200, nil)
	call(get, desktop+"/device-unbind-requests/"+unbind.ID, access, "", nil, 200, nil)
	call(get, desktop+"/device-unbind-requests/"+unbind.ID, other.Session.AccessToken, "", nil, 404, nil)
	reviewPath := admin + "/devices/unbind-requests/" + unbind.ID
	call(get, reviewPath, "", "", nil, 200, nil)
	call(post, reviewPath+"/review", "", "", stateInput{"approve", "核实申请", unbind.Revision}, 200, nil)
	call(post, reviewPath+"/review", "", "", stateInput{"approve", "重复审批", unbind.Revision}, 409, nil)
	if call(get, desktop+"/wallets", access, "", nil, 401, nil) != "DEVICE_UNBOUND" {
		t.Fatal("old device still has usable session or wrong error")
	}
	call(post, recoveryPath, "", "", recoverFor(first), 401, nil)
	call(post, desktop+"/auth/activations", "", "", activation(second, codeExport.Codes[0]), 200, &session)
	call(get, desktop+"/wallets", session.Session.AccessToken, "", nil, 200, &wallets)
	if len(wallets) != 1 || wallets[0].Available != initialBalance || len(wallets[0].Grants) != 1 {
		t.Fatal("first-use quotas were granted again after unbind")
	}

	// A staff member with intake permission can register a lost-device request for review.
	var intake LicenseUnbind
	intakePath := admin + "/devices/bindings/" + other.Device.ID + "/unbind-requests"
	call(post, intakePath, "", uuid.NewString(), stateInput{Reason: "原电脑遗失", Revision: other.Device.Revision}, 202, &intake)
	call(post, admin+"/devices/unbind-requests/"+intake.ID+"/review", "", "",
		stateInput{"reject", "信息有待核对", intake.Revision}, 200, &intake)
	if intake.State != "rejected" {
		t.Fatal("rejected unbind did not preserve its result")
	}
	call(get, desktop+"/license", other.Session.AccessToken, "", nil, 200, nil)

	past := time.Now().UTC().Add(-time.Hour)
	if err := db.Model(&LicenseBatch{}).Where("id = ?", batch.ID).Update("activate_by", past).Error; err != nil {
		t.Fatal(err)
	}
	if call(post, desktop+"/auth/activations", "", "", activation(first, codeExport.Codes[2]), 403, nil) != "ACTIVATION_EXPIRED" {
		t.Fatal("unused card ignored activation deadline")
	}
	if err := db.Model(&LicenseCard{}).Where("id = ?", licenseID).Update("valid_until", past).Error; err != nil {
		t.Fatal(err)
	}
	call(get, desktop+"/license", session.Session.AccessToken, "", nil, 200, &summary)
	if summary.License.State != "expired" {
		t.Fatal("expired authorization reported as active")
	}
	call(get, desktop+"/wallets", session.Session.AccessToken, "", nil, 200, nil)
	if call(post, desktop+"/auth/activations", "", "", activation(second, codeExport.Codes[0]), 403, nil) != "LICENSE_EXPIRED" {
		t.Fatal("card with expired validity was reactivated")
	}

	call(post, cards+"/"+licenseID+"/state", "", "", stateInput{"revoke", "撤销测试", session.License.Revision}, 200, nil)
	call(get, desktop+"/license", session.Session.AccessToken, "", nil, 401, nil)
	call(post, desktop+"/auth/activations", "", "", activation(first, codeExport.Codes[0]), 403, nil)

	var historyCodes struct{ Codes []string }
	call(post, batches+"/"+historyBatch.ID+"/export", "", "", gin.H{}, 200, &historyCodes)
	historyDevice := deviceKey()
	var historySession sessionEnvelope
	call(post, desktop+"/auth/activations", "", "", activation(historyDevice, historyCodes.Codes[0]), 200, &historySession)
	call(get, desktop+"/wallets", historySession.Session.AccessToken, "", nil, 200, &wallets)
	if len(wallets) != 1 || wallets[0].Available != 0 || historySession.License.DeviceLimit != 1 {
		t.Fatalf("previously issued card did not keep original terms: %+v %+v", historySession.License, wallets)
	}
	grantsPath := batches + "/" + historyBatch.ID + "/balance-grants"
	gift := gin.H{"kind": "batch_gift", "scope": "activated", "amount_micros": 2000000, "validity_days": 5, "reason": "活动赠金"}
	var giftResult batchGrantView
	call(post, grantsPath, "", uuid.NewString(), gift, 200, &giftResult)
	if giftResult.CreditedCount != 1 || giftResult.PendingCount != 0 {
		t.Fatalf("gift went outside the activated scope: %+v", giftResult)
	}
	compensation := gin.H{"kind": "batch_compensation", "scope": "including_unused", "amount_micros": 5000000, "validity_days": 50, "reason": "历史额度补偿"}
	grantKey := uuid.NewString()
	var grant, sameGrant batchGrantView
	call(post, grantsPath, "", grantKey, compensation, 200, &grant)
	call(post, grantsPath, "", grantKey, compensation, 200, &sameGrant)
	if grant.ID != sameGrant.ID || grant.CreditedCount != 1 || grant.PendingCount != 2 {
		t.Fatalf("grant eligibility or retry was incorrect: %+v %+v", grant, sameGrant)
	}
	call(get, desktop+"/wallets", historySession.Session.AccessToken, "", nil, 200, &wallets)
	if len(wallets) != 1 || wallets[0].Available != 7000000 || len(wallets[0].Grants) != 2 {
		t.Fatalf("active card did not receive exactly one of each grant: %+v", wallets)
	}
	call(post, desktop+"/auth/activations", "", "", activation(historyDevice, historyCodes.Codes[1]), 200, &historySession)
	call(post, desktop+"/auth/activations", "", "", activation(historyDevice, historyCodes.Codes[1]), 200, &historySession)
	call(get, desktop+"/wallets", historySession.Session.AccessToken, "", nil, 200, &wallets)
	if len(wallets) != 1 || wallets[0].Available != 5000000 || len(wallets[0].Grants) != 1 {
		t.Fatalf("pending compensation failed to issue exactly once at activation: %+v", wallets)
	}
	for _, balance := range wallets[0].Grants {
		if balance.Kind == "batch_compensation" && !balance.ExpiresAt.Equal(*historySession.License.ValidUntil) {
			t.Fatalf("compensation expiry exceeded license expiry: %+v", balance)
		}
	}
	call(get, batches+"/"+historyBatch.ID, "", "", nil, 200, &details)
	if len(details.BalanceGrants) != 2 || details.BalanceGrants[0].CreditedCount != 2 || details.BalanceGrants[0].PendingCount != 1 {
		t.Fatalf("batch grant history did not reflect activation: %+v", details.BalanceGrants)
	}
	unusedCard, _, err := findCard(db, "key_digest = ?", service.cardDigest(normalizeCode(historyCodes.Codes[2])), false)
	if err != nil {
		t.Fatal(err)
	}
	call(post, cards+"/"+unusedCard.ID+"/state", "", "", stateInput{"revoke", "撤销无效卡密", unusedCard.Revision}, 200, nil)
	call(get, batches+"/"+historyBatch.ID, "", "", nil, 200, &details)
	if details.BalanceGrants[0].PendingCount != 0 || details.BalanceGrants[0].SkippedCount != 1 {
		t.Fatalf("revoked unused card remained pending: %+v", details.BalanceGrants)
	}
	var newCodes struct{ Codes []string }
	call(post, batches+"/"+newBatch.ID+"/export", "", "", gin.H{}, 200, &newCodes)
	call(post, desktop+"/auth/activations", "", "", activation(historyDevice, newCodes.Codes[0]), 200, &historySession)
	call(get, desktop+"/wallets", historySession.Session.AccessToken, "", nil, 200, &wallets)
	if len(wallets) != 1 || wallets[0].Available != newBalance || historySession.License.DeviceLimit != 2 {
		t.Fatalf("new card did not activate with adjusted terms: %+v %+v", historySession.License, wallets)
	}
}

func TestIPRegionAddressClassification(t *testing.T) {
	for input, expected := range map[string]string{
		"::ffff:127.0.0.1": "本机回环", "::1": "本机回环", "192.168.10.20": "内网地址",
		"100.64.1.2": "内网地址", "fd00::1": "内网地址", "fe80::1": "非公网地址",
		"1.2.3.4": "地区库未配置", "240e:3b7::1": "地区库未配置", "": "",
	} {
		if actual := (ipRegions{}).describe(input); actual != expected {
			t.Errorf("region of %s = %q, expected %q", input, actual, expected)
		}
	}
}
