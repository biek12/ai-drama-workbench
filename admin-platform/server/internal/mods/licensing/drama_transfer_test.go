package licensing

import (
	"bytes"
	"compress/gzip"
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
	schema := []any{&LicenseBatch{}, &LicenseCard{}, &LicenseDevice{}, &LicenseSession{}, &LicenseEvent{}, &OperationReceipt{}, &ProductionTask{}, &ProductionEpisode{}, &ProductionEvent{},
		&AIProvider{}, &AICapabilityPolicy{}, &AIPriceVersion{}, &AIQuote{}, &AIJob{}, &AIAttempt{}, &ReconciliationCase{}, &CloudAsset{},
		&AssetStorageProfile{}, &AssetStorageDefault{}, &LicenseWallet{}, &LicenseLedgerEntry{}, &AIBalanceGrant{}, &AIBalanceAllocation{}, &DramaResultCache{}}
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
	for _, record := range []any{&licenseBatch, &card, &device, &login, &provider, &price} {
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
	register := func(size int64, status int) taskDetails {
		t.Helper()
		var task taskDetails
		call("POST", desktop+"/tasks", gin.H{"title": "fixture", "kind": "materials", "config_version": dramaMaterialConfig,
			"config_hash": hash("test-config"), "episodes": []gin.H{{"input_fingerprint": videoHash, "duration_ms": 2000,
				"source_size_bytes": size, "source_content_type": "video/mp4"}}}, status, &task)
		return task
	}
	register(0, 400)
	registered := register(int64(len(video)), 200)
	task := registered.ProductionTask
	if len(registered.Episodes) != 1 || !registered.Episodes[0].matchesDramaSource(dramaSourceFingerprint{videoHash, int64(len(video)), "video/mp4"}) {
		t.Fatalf("task did not return the registered source: %+v", registered.Episodes)
	}
	episode := registered.Episodes[0]
	taskPath := desktop + "/tasks/" + task.ID
	uploadInput := gin.H{"task_id": task.ID, "purpose": "source_video", "content_type": "video/mp4", "sha256": videoHash,
		"size_bytes": len(video), "consented": true}
	checkSource := func(taskID, episodeID string, source dramaSourceFingerprint, status int, result any) {
		t.Helper()
		call("POST", desktop+"/tasks/"+taskID+"/ai-quotes", gin.H{"episode_id": episodeID, "capability": dramaAnalysis,
			"drama_source": source,
			"input":        gin.H{"provider": "volc"}}, status, result)
	}
	preflight := func(taskID, episodeID string, status int, result any) {
		t.Helper()
		checkSource(taskID, episodeID, dramaSourceFingerprint{videoHash, int64(len(video)), "video/mp4"}, status, result)
	}
	preflight(task.ID, episode.ID, 409, nil)
	service.files.localDefault = true
	objectStore := service.files.legacy
	service.files.legacy = nil
	// Mismatches must be rejected before any storage lookup or grant.
	for _, source := range []dramaSourceFingerprint{{hash("different"), int64(len(video)), "video/mp4"},
		{videoHash, int64(len(video)) + 1, "video/mp4"}, {videoHash, int64(len(video)), "video/quicktime"}} {
		checkSource(task.ID, episode.ID, source, 409, nil)
		call("POST", desktop+"/uploads", gin.H{"task_id": task.ID, "purpose": "source_video", "content_type": source.ContentType,
			"sha256": source.SHA256, "size_bytes": source.SizeBytes, "consented": true}, 409, nil)
	}
	var pending int64
	if err := db.Model(&CloudAsset{}).Where("task_id = ?", task.ID).Count(&pending).Error; err != nil || pending != 0 {
		t.Fatalf("mismatched sources created file records: %d %v", pending, err)
	}
	call("POST", desktop+"/uploads", uploadInput, 503, nil)
	service.files.legacy = objectStore
	// Registration accepts the desktop's 2 GiB limit without transporting that fixture.
	limitTask := register(2<<30, 200)
	uploadInput["task_id"] = limitTask.ID
	uploadInput["size_bytes"] = int64(2 << 30)
	call("POST", desktop+"/uploads", uploadInput, 200, nil)
	uploadInput["task_id"] = task.ID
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
	if err := db.Take(&source, "id = ?", source.ID).Error; err != nil {
		t.Fatal(err)
	}
	var reused CloudAsset
	call("POST", desktop+"/uploads", uploadInput, 200, &reused)
	if err := db.Take(&reused, "id = ?", reused.ID).Error; err != nil || reused.State != "ready" ||
		reused.storageKey() != source.storageKey() || reused.StorageVersion != source.StorageVersion {
		t.Fatalf("verified source was not reused: %+v %v", reused, err)
	}
	// A storage setting change must not redirect an in-flight job's archive to the API host.
	service.files.localDefault = true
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
	if err := db.Take(&heartbeat, "id = ?", attempt.ID).Error; err != nil || heartbeat.State != "running" || !heartbeat.Deadline.After(time.Now()) ||
		heartbeat.ProviderState == nil || *heartbeat.ProviderState != "running" {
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
		submissions != 1 || polls != 3 || archiveDownloads != 1 || ranges.Load() < 2 || settled.InputProbeBytes != transferred.Load() || transferred.Load() >= int64(len(video)) {
		t.Fatalf("incomplete lifecycle %s: submissions=%d polls=%d range=%d transferred=%d", settled.State, submissions, polls, ranges.Load(), transferred.Load())
	}
	t.Logf("source bytes=%d, verification bytes=%d, provider submissions=%d, polls=%d", len(video), transferred.Load(), submissions, polls)
	var statuses []struct {
		ID            string    `json:"job_id"`
		State         string    `json:"state"`
		NextCheck     time.Time `json:"next_check_at"`
		ProviderState string    `json:"provider_state"`
		CachedResult  bool      `json:"cached_result"`
	}
	call("POST", desktop+"/ai-job-statuses", gin.H{"job_ids": []string{job.ID, newID()}}, 200, &statuses)
	if len(statuses) != 1 || statuses[0].ID != job.ID || statuses[0].State != "succeeded" || statuses[0].NextCheck.IsZero() ||
		statuses[0].ProviderState != "completed" || statuses[0].CachedResult {
		t.Fatalf("batch status has unexpected rows: %+v", statuses)
	}
	var get struct {
		URL    string `json:"url"`
		SHA256 string `json:"sha256"`
	}
	call("POST", desktop+"/artifacts/"+job.ID+"/download-grants", gin.H{}, 200, &get)
	result, err := storageHTTP.Get(get.URL)
	if err != nil || result.StatusCode != http.StatusOK || !validSHA(get.SHA256) {
		t.Fatalf("no usable signed archive download: %v", err)
	}
	resultBytes, err := io.ReadAll(result.Body)
	result.Body.Close()
	if err != nil || hash(string(resultBytes)) != get.SHA256 {
		t.Fatalf("archive integrity mismatch: %v", err)
	}
	if reader, err := gzip.NewReader(bytes.NewReader(resultBytes)); err != nil {
		t.Fatal("the provider result was not archived as a gzip package", err)
	} else {
		reader.Close()
	}
	call("GET", "/admin/ai/jobs/"+job.ID, nil, 200, &settled)
	if settled.InputFileBytes != int64(len(video)) || len(settled.Files) != 2 {
		t.Fatalf("job's verified files not visible: %+v", settled.Files)
	}
	var settleCount int64
	if err := db.Model(&LicenseLedgerEntry{}).Where("source_id = ? AND kind = ?", job.ID, "settle").Count(&settleCount).Error; err != nil || settleCount != 1 {
		t.Fatal(fmt.Errorf("expected one settlement, got %d: %v", settleCount, err))
	}
	var entry DramaResultCache
	if err := db.Take(&entry).Error; err != nil || entry.Scope != dramaSharedResults || !entry.ExpiresAt.Equal(entry.CompletedAt.AddDate(0, 6, 0)) {
		t.Fatalf("completed result was not indexed for six months: %+v %v", entry, err)
	}

	// A second licensed account owns its own verified input and receives its own grant.
	originalToken := token
	otherCard := LicenseCard{ID: newID(), BatchID: licenseBatch.ID, KeyDigest: hash("second-license"), ActivatedAt: &now, ValidUntil: &expiry}
	otherDevice := LicenseDevice{ID: newID(), LicenseID: otherCard.ID, KeyID: newID()}
	otherToken := randomToken()
	otherLogin := LicenseSession{ID: newID(), DeviceID: otherDevice.ID, AccessDigest: hash(otherToken), RefreshDigest: hash(randomToken()), AccessUntil: expiry, RefreshUntil: expiry}
	for _, row := range []any{&otherCard, &otherDevice, &otherLogin} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	preflightTask := ProductionTask{ID: newID(), LicenseID: otherCard.ID, BatchID: licenseBatch.ID, DeviceID: otherDevice.ID, Kind: "materials", State: "waiting", EpisodeCount: 1, Revision: 1}
	preflightEpisode := ProductionEpisode{ID: newID(), TaskID: preflightTask.ID, Number: 1, Fingerprint: videoHash, DurationMS: 2000, State: "waiting"}
	for _, row := range []any{&preflightTask, &preflightEpisode} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	token = otherToken
	preflight(preflightTask.ID, preflightEpisode.ID, 409, nil)
	createNext := func(licenseID, deviceID, accessToken string, amount int64) AIJob {
		t.Helper()
		token = accessToken
		next := ProductionTask{ID: newID(), LicenseID: licenseID, BatchID: licenseBatch.ID, DeviceID: deviceID, Kind: "materials", State: "waiting", EpisodeCount: 1, Revision: 1}
		nextEpisode := ProductionEpisode{ID: newID(), TaskID: next.ID, Number: 1, Fingerprint: videoHash, DurationMS: 2000, State: "waiting"}
		verified := source
		verified.ID, verified.TaskID, verified.LicenseID, verified.ObjectKey = newID(), &next.ID, &licenseID, source.storageKey()
		for _, row := range []any{&next, &nextEpisode, &verified} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		path := desktop + "/tasks/" + next.ID
		var price AIQuote
		call("POST", path+"/ai-quotes", gin.H{"episode_id": nextEpisode.ID, "capability": dramaAnalysis, "asset_ids": []string{verified.ID},
			"input": gin.H{"provider": "volc"}}, 200, &price)
		if price.Amount != amount {
			t.Fatalf("quote amount: got %d, want %d", price.Amount, amount)
		}
		var result AIJob
		call("POST", path+"/ai-jobs", gin.H{"quote_id": price.ID, "confirmed": true}, 200, &result)
		return result
	}
	callBefore := get.SHA256
	service.files.localDefault = false
	replay := createNext(otherCard.ID, otherDevice.ID, otherToken, 0)
	call("POST", desktop+"/artifacts/"+job.ID+"/download-grants", gin.H{}, 404, nil)
	call("POST", desktop+"/artifacts/"+replay.ID+"/download-grants", gin.H{}, 404, nil)
	call("POST", desktop+"/ai-job-statuses", gin.H{"job_ids": []string{replay.ID}}, 200, &statuses)
	if len(statuses) != 1 || statuses[0].State != "queued" || !statuses[0].CachedResult || statuses[0].NextCheck.Before(time.Now()) {
		t.Fatalf("cache replay was not delayed: %+v", statuses)
	}
	duplicate := createNext(otherCard.ID, otherDevice.ID, otherToken, 0)
	if duplicate.ID != replay.ID {
		t.Fatal("a duplicate submission did not reuse the pending job")
	}
	if err := db.Model(&AIJob{}).Where("id = ?", replay.ID).Update("drama_cache_ready_at", time.Now().UTC().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	if err := service.finishCachedDrama(ctx); err != nil {
		t.Fatal(err)
	}
	call("POST", desktop+"/artifacts/"+replay.ID+"/download-grants", gin.H{}, 200, &get)
	if get.SHA256 != callBefore || submissions != 1 || archiveDownloads != 1 {
		t.Fatal("cache replay did not use the already archived result")
	}
	var priorReplayQuote AIQuote
	preflight(preflightTask.ID, preflightEpisode.ID, 200, &priorReplayQuote)
	if priorReplayQuote.Amount != 0 {
		t.Fatal("an account that already accessed this result should not have to transfer the source again")
	}
	refresh := createNext(card.ID, device.ID, originalToken, quote.Amount)
	if refresh.ID == job.ID || refresh.State != "queued" {
		t.Fatalf("same-card retry did not queue a new paid job: %+v", refresh)
	}
	linked := createNext(card.ID, device.ID, originalToken, 0)
	if linked.ID != refresh.ID {
		t.Fatal("repeated submissions while refreshing did not join the same job")
	}
	job, attempt = refresh, AIAttempt{}
	if err := db.Where("job_id = ?", refresh.ID).Take(&attempt).Error; err != nil {
		t.Fatal(err)
	}
	tick(6, false)
	tick(7, false)
	tick(8, false)
	call("GET", desktop+"/ai-jobs/"+refresh.ID, nil, 200, &settled)
	if settled.State != "succeeded" || submissions != 2 || archiveDownloads != 2 {
		t.Fatal("the same-account refresh did not complete with a single new provider submission")
	}
	if err := db.Take(&entry).Error; err != nil || settled.ResultFileID == nil || entry.FileID != *settled.ResultFileID {
		t.Fatal("the refresh result did not replace the cached package", err)
	}
	if again := createNext(card.ID, device.ID, originalToken, 0); again.ID == refresh.ID || again.State != "queued" {
		t.Fatal("a further repeat in the same refresh window did not replay the new result")
	}
	ownTask := ProductionTask{ID: newID(), LicenseID: card.ID, BatchID: licenseBatch.ID, DeviceID: device.ID, Kind: "materials", State: "waiting", EpisodeCount: 1, Revision: 1}
	ownEpisode := ProductionEpisode{ID: newID(), TaskID: ownTask.ID, Number: 1, Fingerprint: videoHash, DurationMS: 2000, State: "waiting"}
	for _, row := range []any{&ownTask, &ownEpisode} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	var ownQuote AIQuote
	preflight(ownTask.ID, ownEpisode.ID, 200, &ownQuote)
	if ownQuote.Amount != 0 {
		t.Fatal("fingerprint lookup unexpectedly charged for an existing result")
	}
	var joined AIJob
	call("POST", desktop+"/tasks/"+ownTask.ID+"/ai-jobs", gin.H{"quote_id": ownQuote.ID, "confirmed": true}, 200, &joined)
	if joined.ID == "" || submissions != 2 {
		t.Fatal("fingerprint lookup submitted another upstream task")
	}
}
