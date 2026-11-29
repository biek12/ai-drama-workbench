package licensing

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/credentials"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/gin-gonic/gin"
)

func dramaTransferVideo(t *testing.T) []byte {
	t.Helper()
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe is required to exercise the production duration check")
	}
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg is required to create a real MP4 fixture")
	}
	file := filepath.Join(t.TempDir(), "episode.mp4")
	if raw, err := exec.Command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=25:d=2",
		"-c:v", "mpeg4", file).CombinedOutput(); err != nil {
		t.Fatalf("video fixture: %s %v", raw, err)
	}
	original, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	offset := bytes.LastIndex(original, []byte("moov")) - 4
	if offset < 0 {
		t.Fatal("fixture has no moov")
	}
	// Force a range seek for metadata beyond the probe's whole-file byte budget.
	padding := make([]byte, 20<<20)
	binary.BigEndian.PutUint32(padding, uint32(len(padding)))
	copy(padding[4:], "free")
	return bytes.Join([][]byte{original[:offset], padding, original[offset:]}, nil)
}

func TestDramaSignedTransferAndSettlement(t *testing.T) {
	gin.SetMode(gin.TestMode)
	video := dramaTransferVideo(t)
	packageBytes := dramaTestPackage(t, map[string]string{"result.json": `{"Plot":"测试剧情","Scenes":[]}`, "script.md": "# 测试"})
	videoHash := hash(string(video))
	schema := []any{&LicenseBatch{}, &LicenseCard{}, &LicenseDevice{}, &LicenseSession{}, &LicenseEvent{}, &OperationReceipt{}, &ProductionTask{}, &ProductionEpisode{},
		&AIProvider{}, &AICapabilityPolicy{}, &AIPriceVersion{}, &AIQuote{}, &AIJob{}, &AIAttempt{}, &ReconciliationCase{}, &CloudAsset{},
		&AssetStorageProfile{}, &AssetStorageDefault{}, &LicenseWallet{}, &LicenseLedgerEntry{}, &AIBalanceGrant{}, &AIBalanceAllocation{}}
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "transfers.db"), MaxOpenConns: 1, MaxIdleConns: 1})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := db.AutoMigrate(schema...); err != nil {
		t.Fatal(err)
	}
	service := New(db, [32]byte{7})
	if err := service.files.initialize(db); err != nil {
		t.Fatal(err)
	}
	objects := map[string][]byte{}
	var objectsMu sync.Mutex
	var ranges, transferred atomic.Int64
	storageHTTP := &http.Client{Transport: fileTestTransport(func(req *http.Request) (*http.Response, error) {
		// The real HTTP wire canonicalizes header names before the object server reads them.
		headers := make(http.Header, len(req.Header))
		for name, values := range req.Header {
			headers[http.CanonicalHeaderKey(name)] = values
		}
		req = req.Clone(req.Context())
		req.Header = headers
		w := httptest.NewRecorder()
		key := req.URL.Path
		objectsMu.Lock()
		content, exists := objects[key]
		objectsMu.Unlock()
		version := req.URL.Query().Get("versionId")
		switch req.Method {
		case http.MethodPut:
			raw, err := io.ReadAll(req.Body)
			req.Body.Close()
			if err != nil || !req.URL.Query().Has("X-Amz-Signature") || req.ContentLength != int64(len(raw)) ||
				req.Header.Get("X-Amz-Checksum-Sha256") != checksumHeader(hash(string(raw))) {
				t.Fatal("unsigned or corrupt direct object write", err)
			}
			objectsMu.Lock()
			objects[key] = raw
			objectsMu.Unlock()
			w.Header().Set("X-Amz-Version-Id", "test-version")
		case http.MethodHead, http.MethodGet:
			if !exists {
				w.WriteHeader(http.StatusNotFound)
				break
			}
			if req.Method == http.MethodGet && version != "test-version" {
				t.Error("read was not pinned to the verified version")
			}
			if req.Method == http.MethodGet && (req.Header.Get("Range") != "") == req.URL.Query().Has("X-Amz-Signature") {
				t.Error("expected an authenticated SDK range read or a direct signed GET")
			}
			w.Header().Set("X-Amz-Checksum-Sha256", checksumHeader(hash(string(content))))
			w.Header().Set("X-Amz-Version-Id", "test-version")
			w.Header().Set("Content-Type", "application/octet-stream")
			http.ServeContent(w, req, "", time.Time{}, bytes.NewReader(content))
			if req.Header.Get("Range") != "" {
				ranges.Add(1)
				transferred.Add(int64(w.Body.Len()))
			}
		default:
			t.Fatalf("unexpected storage method %s", req.Method)
		}
		return w.Result(), nil
	})}
	bucket, err := session.NewSession(aws.NewConfig().WithEndpoint("https://objects.example.test").WithS3ForcePathStyle(true).
		WithRegion("us-east-1").WithCredentials(credentials.NewStaticCredentials("fake-id", "fake-key", "")).
		WithHTTPClient(storageHTTP).WithMaxRetries(0))
	if err != nil {
		t.Fatal(err)
	}
	service.files.legacy = &privateAssets{client: s3.New(bucket), bucket: "private-fixtures"}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	now := time.Now().UTC().Truncate(time.Millisecond)
	expiry := now.Add(time.Hour)
	token := randomToken()
	licenseBatch := LicenseBatch{ID: newID(), PlanVersionID: newID(), Plan: "fixture-plan", RequestKey: newID()}
	card := LicenseCard{ID: newID(), BatchID: licenseBatch.ID, KeyDigest: hash("test-license"), ActivatedAt: &now, ValidUntil: &expiry}
	device := LicenseDevice{ID: newID(), LicenseID: card.ID, KeyID: newID()}
	login := LicenseSession{ID: newID(), DeviceID: device.ID, AccessDigest: hash(token), AccessUntil: expiry, RefreshUntil: expiry}
	provider := AIProvider{ID: newID(), Name: "MediaKit fixture", Adapter: volcEngine, Enabled: true, Concurrency: 1, TimeoutSeconds: 600, Revision: 1}
	if err := service.configureNativeProvider(&provider, AIProvider{}, providerInput{Token: "provider-key",
		Models: []ProviderModel{{Capability: dramaAnalysis, Model: "drama-script", Version: "v1"}}}); err != nil {
		t.Fatal(err)
	}
	rates := initialOfficialTariffs()
	key := officialTariffKey{volcMediaKit, "drama-script"}
	rate := rates[key]
	rate.CheckedAt = now
	rates[key] = rate
	service.officialRates.Store(&rates)
	priceMicros := int64(60000)
	price := AIPriceVersion{ID: newID(), Capability: dramaAnalysis, Version: "fixture", Unit: aiMoneyUnit, Meter: aiDurationMeter,
		PriceMicros: &priceMicros, State: "published", EffectiveAt: &now}
	task := ProductionTask{ID: newID(), LicenseID: card.ID, BatchID: licenseBatch.ID, DeviceID: device.ID, Kind: "materials", State: "waiting", EpisodeCount: 1, Revision: 1}
	episode := ProductionEpisode{ID: newID(), TaskID: task.ID, Number: 1, Fingerprint: videoHash, DurationMS: 2000, State: "waiting"}
	for _, record := range []any{&licenseBatch, &card, &device, &login, &provider, &price, &task, &episode} {
		if err := db.Create(record).Error; err != nil {
			t.Fatal(err)
		}
	}
	wallet, err := aiWallet(db, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = creditAIBalance(db, wallet, "activation_grant", newID(), licenseBatch.Plan, 1000000, expiry, now); err != nil {
		t.Fatal(err)
	}
	engine := gin.New()
	service.Register(engine.Group("/api/v1"))
	call := func(method, path string, body any, status int, result any) {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", newID())
		resp := httptest.NewRecorder()
		engine.ServeHTTP(resp, req)
		if resp.Code != status {
			t.Fatalf("%s %s got %d, want %d: %s", method, path, resp.Code, status, resp.Body)
		}
		if result != nil {
			var payload struct{ Data json.RawMessage }
			if err := json.Unmarshal(resp.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(payload.Data, result); err != nil {
				t.Fatal(err)
			}
		}
	}
	const desktop = "/desktop"
	type grant struct {
		URL     string
		Method  string
		Headers http.Header
		SHA256  string
	}
	uploadInput := gin.H{"task_id": task.ID, "purpose": "source_video", "content_type": "video/mp4", "sha256": videoHash,
		"size_bytes": len(video), "consented": true}
	service.files.localDefault = true
	call("POST", desktop+"/uploads", uploadInput, 503, nil)
	service.files.localDefault = false
	// Registration accepts the desktop's 2 GiB limit without transporting that fixture.
	uploadInput["size_bytes"] = int64(2 << 30)
	call("POST", desktop+"/uploads", uploadInput, 200, nil)
	uploadInput["size_bytes"] = len(video)
	var source CloudAsset
	call("POST", desktop+"/uploads", uploadInput, 200, &source)
	upload := desktop + "/uploads/" + source.ID
	var put grant
	call("POST", upload+"/transfer-grants", gin.H{}, 200, &put)
	request, err := http.NewRequest(http.MethodPut, put.URL, bytes.NewReader(video))
	if err != nil || put.Method != "PUT" || request.URL.Hostname() != "objects.example.test" {
		t.Fatalf("upload isn't a direct object-storage grant: %v", err)
	}
	request.Header = put.Headers
	response, err := storageHTTP.Do(request)
	if err != nil || response.StatusCode != 200 {
		t.Fatalf("object-storage PUT failed: %v", err)
	}
	response.Body.Close()
	call("POST", upload+"/completion", gin.H{"sha256": videoHash}, 200, &source)
	if source.State != "ready" {
		t.Fatal("direct PUT was not confirmed")
	}
	// A storage setting change must not redirect an in-flight job's archive to the API host.
	service.files.localDefault = true
	taskPath := desktop + "/tasks/" + task.ID
	var quote AIQuote
	call("POST", taskPath+"/ai-quotes", gin.H{"episode_id": episode.ID, "capability": dramaAnalysis, "asset_ids": []string{source.ID},
		"input": gin.H{"provider": "volc", "direct_result": true}}, 200, &quote)
	var job AIJob
	call("POST", taskPath+"/ai-jobs", gin.H{"quote_id": quote.ID, "confirmed": true}, 200, &job)
	const providerJob = "fixture-amk"
	var submissions, polls, archiveDownloads int
	statusUnavailable := false
	service.externalHTTP = &http.Client{Transport: fileTestTransport(func(req *http.Request) (*http.Response, error) {
		var payload []byte
		switch req.URL.Path {
		case "/api/v1/tools/drama-script":
			submissions++
			var input struct {
				URLs []string `json:"video_urls"`
				Full bool     `json:"return_pkg"`
			}
			if err := json.NewDecoder(req.Body).Decode(&input); err != nil || len(input.URLs) != 1 || !input.Full ||
				req.Header.Get("Authorization") != "Bearer provider-key" {
				t.Fatal("MediaKit did not receive the signed source and full-result request")
			}
			sourceResponse, err := storageHTTP.Get(input.URLs[0])
			if err != nil || sourceResponse.StatusCode != http.StatusOK {
				t.Fatalf("MediaKit could not fetch the signed source: %v", err)
			}
			file, _ := io.ReadAll(sourceResponse.Body)
			sourceResponse.Body.Close()
			if !bytes.Equal(file, video) {
				t.Fatal("MediaKit got different source bytes")
			}
			payload = []byte(`{"success":true,"task_id":"fixture-amk"}`)
		case "/api/v1/tasks/" + providerJob:
			polls++
			if statusUnavailable {
				return nil, fmt.Errorf("temporary upstream outage")
			}
			if polls < 3 {
				payload = []byte(`{"success":true,"task_id":"fixture-amk","status":"running"}`)
			} else {
				payload = []byte(fmt.Sprintf(`{"success":true,"task_id":"fixture-amk","status":"completed","finished_at":%d,"result":{"result_url":"https://results.example.test/fixture.tar.gz","duration":2}}`, now.Unix()))
			}
		case "/fixture.tar.gz":
			archiveDownloads++
			payload = packageBytes
		default:
			t.Fatalf("unexpected provider route %s", req.URL.Path)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(payload))}, nil
	})}
	var attempt AIAttempt
	if err := db.Where("job_id = ?", job.ID).Take(&attempt).Error; err != nil {
		t.Fatal(err)
	}
	tick := func(step int, deadlinePassed bool) {
		t.Helper()
		updates := map[string]any{"next_check": time.Now().UTC().Add(-time.Second)}
		if deadlinePassed {
			updates["deadline"] = time.Now().UTC().Add(-time.Hour)
		}
		if err := db.Model(&attempt).Updates(updates).Error; err != nil {
			t.Fatal(err)
		}
		claim, err := service.claimAttempt(ctx, attempt.ID, job.ID)
		if err != nil {
			var current jobDetails
			call("GET", desktop+"/ai-jobs/"+job.ID, nil, 200, &current)
			t.Fatalf("worker step %d: %v, state=%s attempts=%+v ranges=%d bytes=%d", step, err, current.State, current.Attempts, ranges.Load(), transferred.Load())
		}
		if err := service.checkAttempt(ctx, claim); err != nil {
			t.Fatalf("worker step %d: %v", step, err)
		}
	}
	tick(1, false)
	tick(2, false)
	tick(3, true)
	var heartbeat AIAttempt
	if err := db.Take(&heartbeat, "id = ?", attempt.ID).Error; err != nil || heartbeat.State != "running" || !heartbeat.Deadline.After(time.Now()) {
		t.Fatal("a confirmed running job was timed out", err)
	}
	statusUnavailable = true
	tick(4, true)
	var stalled jobDetails
	call("GET", desktop+"/ai-jobs/"+job.ID, nil, 200, &stalled)
	if stalled.State != "reconciling" {
		t.Fatalf("expected a stopped observation, got %s", stalled.State)
	}
	statusUnavailable = false
	call("POST", desktop+"/ai-jobs/"+job.ID+"/resume-observation", gin.H{}, 200, nil)
	tick(5, false)
	var settled jobDetails
	call("GET", desktop+"/ai-jobs/"+job.ID, nil, 200, &settled)
	if settled.State != "succeeded" || settled.SettledAmount == nil || *settled.SettledAmount != 120000 ||
		submissions != 1 || polls != 3 || archiveDownloads != 0 || ranges.Load() < 2 || settled.InputProbeBytes != transferred.Load() || transferred.Load() >= int64(len(video)) {
		t.Fatalf("incomplete lifecycle %s: submissions=%d polls=%d range=%d transferred=%d", settled.State, submissions, polls, ranges.Load(), transferred.Load())
	}
	t.Logf("source bytes=%d, verification bytes=%d, provider submissions=%d, polls=%d", len(video), transferred.Load(), submissions, polls)
	var statuses []struct {
		ID        string    `json:"job_id"`
		State     string    `json:"state"`
		NextCheck time.Time `json:"next_check_at"`
	}
	call("POST", desktop+"/ai-job-statuses", gin.H{"job_ids": []string{job.ID, newID()}}, 200, &statuses)
	if len(statuses) != 1 || statuses[0].ID != job.ID || statuses[0].State != "succeeded" || statuses[0].NextCheck.IsZero() {
		t.Fatalf("batch status has unexpected rows: %+v", statuses)
	}
	var get struct {
		URL     string          `json:"url"`
		Receipt json.RawMessage `json:"receipt"`
	}
	call("POST", desktop+"/artifacts/"+job.ID+"/download-grants", gin.H{}, 200, &get)
	result, err := service.externalHTTP.Get(get.URL)
	if err != nil || result.StatusCode != http.StatusOK || len(get.Receipt) == 0 {
		t.Fatalf("no usable signed archive download: %v", err)
	}
	resultBytes, err := io.ReadAll(result.Body)
	result.Body.Close()
	if err != nil || !bytes.Equal(packageBytes, resultBytes) {
		t.Fatalf("archive integrity mismatch: %v", err)
	}
	call("GET", "/admin/ai/jobs/"+job.ID, nil, 200, &settled)
	if settled.InputFileBytes != int64(len(video)) || len(settled.Files) != 1 {
		t.Fatalf("job's verified files not visible: %+v", settled.Files)
	}
	var settleCount int64
	if err := db.Model(&LicenseLedgerEntry{}).Where("source_id = ? AND kind = ?", job.ID, "settle").Count(&settleCount).Error; err != nil || settleCount != 1 {
		t.Fatal(fmt.Errorf("expected one settlement, got %d: %v", settleCount, err))
	}
}
