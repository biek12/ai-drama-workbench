package licensing

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
)

func TestArgolinkMagi2RouteAndVideo(t *testing.T) {
	ctx := context.Background()
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "argolink.db")})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sql.Close()
	if err := db.AutoMigrate(&AIProvider{}, &AICapabilityPolicy{}, &AIJob{}, &AIAttempt{}, &CloudAsset{}); err != nil {
		t.Fatal(err)
	}
	service := New(db, [32]byte{})
	if err := service.ConfigureLocalAssets(t.TempDir(), "http://127.0.0.1:8040", "", true); err != nil {
		t.Fatal(err)
	}
	const apiKey = "argolink-fixture-key"
	model := ProviderModel{Capability: "video_generation", Model: magi2Model, Version: "v1", ExecutionAdapter: argoLink}
	rate := AIModelCost{ProviderModel: model, Meter: aiDurationMeter, RateMicros: 500000}
	provider := AIProvider{ID: newID(), Adapter: argoLink, Enabled: true, Concurrency: 1, TimeoutSeconds: 1200}
	if err := service.configureNativeProvider(&provider, AIProvider{}, providerInput{Models: []ProviderModel{model}, Token: apiKey}); err != nil {
		t.Fatal(err)
	}
	provider.ModelCosts = []AIModelCost{rate}
	if err := db.Create(&provider).Error; err != nil {
		t.Fatal(err)
	}
	endpoint, credentials, ok := service.nativeSettings(provider)
	if !ok || endpoint.String() != "https://argolink.io/v1" || credentials.APIKey != apiKey {
		t.Fatal("ArgoLink did not resolve its server-side connection")
	}
	budget := AIBillingBudget{Meter: aiDurationMeter, PriceMicros: 600000, Limit: AIUsage{DurationMS: 4000}}
	short := json.RawMessage(`{"prompt":"test","duration_ms":3000}`)
	var validation *fault
	if _, _, _, err := service.selectProvider(db, model.Capability, aiRoutingRequest{budget: &budget, input: short}); !errors.As(err, &validation) ||
		!strings.Contains(validation.msg, "4 至 30 秒") {
		t.Fatalf("the route accepted a 3-second request: %v", err)
	}
	const imageBytes = "\x89PNG\r\n\x1a\nfixture"
	taskID, licenseID := newID(), newID()
	asset, err := service.files.register(db, CloudAsset{TaskID: &taskID, LicenseID: &licenseID, Purpose: "reference_image",
		State: "ready", ContentType: "image/png", SizeBytes: int64(len(imageBytes)), SHA256: hash(imageBytes),
		StorageVersion: hash(imageBytes), ExpiresAt: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	if err := service.files.local.write(ctx, asset, strings.NewReader(imageBytes)); err != nil {
		t.Fatal(err)
	}
	file, err := service.files.register(db, CloudAsset{TaskID: &taskID, LicenseID: &licenseID, Purpose: "ai_result", State: "reserved"})
	if err != nil {
		t.Fatal(err)
	}
	input := standardAIInput(model.Capability, json.RawMessage(`{"prompt":"test","duration_ms":4000,"aspect_ratio":"9:16","generate_audio":false}`))
	if selected, route, _, err := service.selectProvider(db, model.Capability,
		aiRoutingRequest{budget: &budget, assets: []CloudAsset{asset}, input: input, dispatch: true}); err != nil ||
		selected.ID != provider.ID || route != model {
		t.Fatalf("ArgoLink was not eligible for a compatible quote: %v", err)
	}
	claim := claimedAttempt{provider: provider, job: AIJob{ID: newID(), TaskID: taskID, LicenseID: licenseID,
		Capability: model.Capability, Model: model.Model, ModelVersion: model.Version, ExecutionAdapter: argoLink,
		Input: input, AssetIDs: []string{asset.ID}, Billing: &budget, CostRate: &rate, ResultFileID: &file.ID},
		attempt: AIAttempt{ID: newID(), JobID: newID(), NextCheck: time.Now().UTC().Truncate(time.Millisecond)}}
	if err := db.Create(&claim.attempt).Error; err != nil {
		t.Fatal(err)
	}
	const mp4Bytes = "\x00\x00\x00\x14ftypisomfixture"
	const mediaURL = "https://media.example.com/reference?sig=signed"
	remoteStatus := `{"request_id":"job-123","status":"pending"}`
	posts := 0
	service.externalHTTP.Transport = fileTestTransport(func(request *http.Request) (*http.Response, error) {
		bearer := request.Header.Get("Authorization")
		if request.URL.Host == endpoint.Host && bearer != "Bearer "+apiKey || request.URL.Host != endpoint.Host && bearer != "" {
			t.Fatalf("unexpected API key handling for %s", request.URL.Host)
		}
		response := func(status int, body string) (*http.Response, error) {
			return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
		}
		switch request.Method + " " + request.URL.Path {
		case "GET /v1/account/balance":
			return response(200, `{"object":"account.balance","currency":"USD","available":0}`)
		case "POST /v1/media/uploads":
			var ticket struct {
				Model       string `json:"model"`
				Type        string `json:"type"`
				ContentType string `json:"content_type"`
				SizeBytes   int    `json:"size_bytes"`
			}
			if json.NewDecoder(request.Body).Decode(&ticket) != nil || ticket.Model != magi2Model || ticket.Type != "image" ||
				ticket.ContentType != "image/png" || ticket.SizeBytes != len(imageBytes) {
				t.Fatalf("incorrect upload ticket request: %+v", ticket)
			}
			return response(201, `{"upload_url":"https://media.example.com/upload?sig=put","media_url":"`+mediaURL+`"}`)
		case "PUT /upload":
			raw, _ := io.ReadAll(request.Body)
			if string(raw) != imageBytes || request.Header.Get("Content-Type") != "image/png" || request.URL.RawQuery != "sig=put" {
				t.Fatal("the presigned upload did not preserve the signature, content type and bytes")
			}
			return response(204, "")
		case "POST /v1/videos/generations":
			posts++
			var sent magi2Request
			if json.NewDecoder(request.Body).Decode(&sent) != nil || sent.Model != magi2Model || sent.Prompt != "test" ||
				sent.Duration != 4 || sent.Resolution != "1080p" || sent.AspectRatio != "9:16" || sent.GenerateAudio == nil ||
				*sent.GenerateAudio || len(sent.ReferenceImages) != 1 || sent.ReferenceImages[0].URL != mediaURL {
				t.Fatalf("incorrect MAGI-2 generation request: %+v", sent)
			}
			return response(202, `{"request_id":"job-123"}`)
		case "GET /v1/videos/job-123":
			return response(200, remoteStatus)
		case "GET /v1/videos/job-123/content":
			reply, _ := response(302, "")
			reply.Header.Set("Location", "https://media.example.com/output?sig=get")
			return reply, nil
		case "GET /output":
			return response(200, mp4Bytes)
		default:
			t.Fatalf("unexpected request: %s %s", request.Method, request.URL)
			return nil, nil
		}
	})
	if got := service.testArgolink(ctx, endpoint, apiKey); got != "healthy" {
		t.Fatalf("ArgoLink connectivity check failed: %s", got)
	}
	submitted, diagnostic := service.checkNativeAttempt(ctx, claim, "ensure", nil)
	if submitted.State != "running" || submitted.ProviderJobID != "job-123" || diagnostic != "" {
		t.Fatalf("submission failed: %+v, %s", submitted, diagnostic)
	}
	if err := db.First(&claim.attempt, "id = ?", claim.attempt.ID).Error; err != nil {
		t.Fatal(err)
	}
	_, diagnostic = service.checkNativeAttempt(ctx, claim, "ensure", nil)
	if diagnostic != "provider_submission_unknown" || posts != 1 {
		t.Fatalf("a submission without a recorded receipt was repeated: %d, %s", posts, diagnostic)
	}
	claim.attempt.ProviderJobID = submitted.ProviderJobID
	pending, diagnostic := service.checkNativeAttempt(ctx, claim, "status", nil)
	if pending.State != "running" || diagnostic != "" {
		t.Fatalf("pending task was not preserved: %+v, %s", pending, diagnostic)
	}
	remoteStatus = `{"request_id":"job-123","status":"done","usage":{"output_seconds":4,"reference_video_seconds":0,"billed_seconds":4}}`
	done, diagnostic := service.checkNativeAttempt(ctx, claim, "status", nil)
	if done.State != "succeeded" || diagnostic != "" || done.ArtifactRef != "generated-mp4" ||
		done.SHA256 != hash(mp4Bytes) || done.DurationMS != 4000 {
		t.Fatalf("video was not staged with its metered usage: %+v, %s", done, diagnostic)
	}
	_, valid, err := service.files.verifyResult(db, ctx, &file.ID, taskID, claim.attempt.ID, done.ArtifactRef, done.SHA256, done.SizeBytes)
	if !valid || err != nil {
		t.Fatalf("staged MP4 did not pass result verification: %v", err)
	}
	settlement := measureAIResult(claim.job, done)
	if settlement.diagnostic != "" || settlement.amount != 2400000 || settlement.usageCost == nil || *settlement.usageCost != 2000000 {
		t.Fatalf("ArgoLink usage did not settle against its duration rate: %+v", settlement)
	}
	remoteStatus = `{"request_id":"job-123","status":"done","usage":{"output_seconds":4,"reference_video_seconds":2,"billed_seconds":6}}`
	if _, diagnostic := service.checkNativeAttempt(ctx, claim, "status", nil); diagnostic != "metering_mismatch" {
		t.Fatalf("unexpected reference-video charges passed validation: %s", diagnostic)
	}
	remoteStatus = `{"request_id":"job-123","status":"failed","error":{"code":"invalid_input"}}`
	failed, diagnostic := service.checkNativeAttempt(ctx, claim, "status", nil)
	if failed.State != "failed" || failed.rejection != "argolink_invalid_input" || diagnostic != "" {
		t.Fatalf("vendor rejection did not terminate the job: %+v, %s", failed, diagnostic)
	}
}
