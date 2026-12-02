package licensing

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
)

func TestOpenDesignMagi2Dispatch(t *testing.T) {
	ctx := context.Background()
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "opendesign.db")})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sql.Close() })
	if err := db.AutoMigrate(&AIProvider{}, &AICapabilityPolicy{}, &AIJob{}, &AIAttempt{}, &CloudAsset{}); err != nil {
		t.Fatal(err)
	}
	service := New(db, [32]byte{})
	if err := service.ConfigureLocalAssets(t.TempDir(), "http://127.0.0.1:8040", "", true); err != nil {
		t.Fatal(err)
	}
	const apiKey = "opendesign-fixture-key"
	model := ProviderModel{Capability: "video_generation", Model: magi2Model, Version: "v1", ExecutionAdapter: openDesign}
	provider := AIProvider{ID: newID(), Adapter: openDesign, Enabled: true, Concurrency: 1, TimeoutSeconds: 1200}
	if err := service.configureNativeProvider(&provider, AIProvider{}, providerInput{Models: []ProviderModel{model}, Token: apiKey}); err != nil {
		t.Fatal(err)
	}
	rate := AIModelCost{ProviderModel: model, Meter: aiDurationMeter, RateMicros: 500000}
	provider.ModelCosts = []AIModelCost{rate}
	if err := db.Create(&provider).Error; err != nil {
		t.Fatal(err)
	}
	endpoint, credentials, ok := service.nativeSettings(provider)
	const basePath = "/api/v1/media"
	if !ok || endpoint.String() != "https://amr-link.open-design.ai"+basePath || credentials.APIKey != apiKey {
		t.Fatal("OpenDesign media connection did not resolve")
	}
	taskID, licenseID := newID(), newID()
	registerImage := func(image string) CloudAsset {
		t.Helper()
		asset, err := service.files.register(db, CloudAsset{TaskID: &taskID, LicenseID: &licenseID, Purpose: "reference_image",
			State: "ready", ContentType: "image/png", SizeBytes: int64(len(image)), SHA256: hash(image),
			StorageVersion: hash(image), ExpiresAt: time.Now().Add(time.Hour)})
		if err != nil {
			t.Fatal(err)
		}
		if err := service.files.local.write(ctx, asset, strings.NewReader(image)); err != nil {
			t.Fatal(err)
		}
		return asset
	}
	const firstImage, secondImage = "\x89PNG\r\n\x1a\nfirst-image", "\x89PNG\r\n\x1a\nother-image"
	second := registerImage(secondImage)
	first := registerImage(firstImage)
	file, err := service.files.register(db, CloudAsset{TaskID: &taskID, LicenseID: &licenseID, Purpose: "ai_result", State: "reserved"})
	if err != nil {
		t.Fatal(err)
	}
	budget := AIBillingBudget{Meter: aiDurationMeter, PriceMicros: 600000, Limit: AIUsage{DurationMS: 4000}}
	input := standardAIInput(model.Capability, json.RawMessage(`{"prompt":"test","duration_ms":4000,"aspect_ratio":"9:16","generate_audio":true,"reference_roles":["first_frame","reference"]}`))
	if selected, route, _, err := service.selectProvider(db, model.Capability,
		aiRoutingRequest{budget: &budget, assets: []CloudAsset{second, first}, input: input, dispatch: true}); err != nil ||
		selected.ID != provider.ID || route != model {
		t.Fatalf("OpenDesign did not qualify for a two-reference quote: %v", err)
	}
	for _, raw := range []string{`{"prompt":"test","duration_ms":6000}`, `{"prompt":"test","duration_ms":4000,"generate_audio":false}`} {
		if _, _, _, err := service.selectProvider(db, model.Capability,
			aiRoutingRequest{budget: &budget, input: json.RawMessage(raw)}); err == nil {
			t.Fatalf("unsupported OpenDesign input was accepted: %s", raw)
		}
	}
	claim := claimedAttempt{provider: provider, job: AIJob{ID: newID(), TaskID: taskID, LicenseID: licenseID,
		Capability: model.Capability, Model: model.Model, ModelVersion: model.Version, ExecutionAdapter: openDesign,
		Input: input, AssetIDs: []string{first.ID, second.ID}, Billing: &budget, CostRate: &rate, ResultFileID: &file.ID},
		attempt: AIAttempt{ID: newID(), JobID: newID(), NextCheck: time.Now().UTC().Truncate(time.Millisecond)}}
	if err := db.Create(&claim.attempt).Error; err != nil {
		t.Fatal(err)
	}
	const mp4 = "\x00\x00\x00\x14ftypisomfixture"
	var uploaded, committed, submitted int
	status := "queued"
	service.externalHTTP.Transport = fileTestTransport(func(request *http.Request) (*http.Response, error) {
		bearer := request.Header.Get("Authorization")
		if request.URL.Host == endpoint.Host && bearer != "Bearer "+apiKey || request.URL.Host != endpoint.Host && bearer != "" {
			t.Fatalf("unexpected authorization for %s", request.URL.Host)
		}
		response := func(status int, body string) (*http.Response, error) {
			return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
		}
		switch request.Method + " " + request.URL.Path {
		case "GET " + basePath + "/models":
			return response(200, `{"models":[{"model":"magi-2","kind":"video"}]}`)
		case "POST " + basePath + "/uploads":
			var ticket struct {
				MIME string `json:"mime_type"`
				Size int    `json:"size_bytes"`
			}
			if json.NewDecoder(request.Body).Decode(&ticket) != nil || ticket.MIME != "image/png" || ticket.Size != len(firstImage) {
				t.Fatalf("incorrect upload ticket: %+v", ticket)
			}
			id := []string{"first", "second"}[uploaded]
			return response(201, `{"asset_id":"`+id+`","upload_url":"https://media.example.com/upload?sig=put"}`)
		case "PUT /upload":
			image, _ := io.ReadAll(request.Body)
			if request.URL.RawQuery != "sig=put" || request.Header.Get("Content-Type") != "image/png" ||
				string(image) != []string{firstImage, secondImage}[uploaded] {
				t.Fatal("upload did not preserve the signature, MIME type or reference order")
			}
			uploaded++
			return response(200, "")
		case "POST " + basePath + "/uploads/first/commit", "POST " + basePath + "/uploads/second/commit":
			committed++
			return response(200, `{}`)
		case "POST " + basePath + "/videos/tasks":
			submitted++
			var sent openDesignVideoRequest
			if json.NewDecoder(request.Body).Decode(&sent) != nil || sent.Model != magi2Model || sent.Prompt != "test" ||
				sent.Duration != 4 || sent.Ratio != "9:16" || sent.Resolution != "1080p" || sent.GenerateAudio == nil || !*sent.GenerateAudio ||
				!slices.Equal(sent.Images, []openDesignImage{{"first", "first_frame"}, {"second", "reference"}}) ||
				request.Header.Get("Idempotency-Key") != claim.attempt.ID || committed != 2 {
				t.Fatalf("incorrect committed video request: %+v", sent)
			}
			return response(202, `{"task_id":"123456789","status":"queued"}`)
		case "GET " + basePath + "/videos/tasks/123456789":
			return response(200, `{"task_id":"123456789","status":"`+status+`","content":{}}`)
		case "GET " + basePath + "/videos/tasks/123456789/content":
			reply, _ := response(302, "")
			reply.Header.Set("Location", "https://media.example.com/sample?sig=get")
			return reply, nil
		case "GET /sample":
			return response(200, mp4)
		default:
			t.Fatalf("unexpected OpenDesign request: %s %s", request.Method, request.URL)
			return nil, nil
		}
	})
	if health := service.testOpenDesign(ctx, endpoint, apiKey); health != "healthy" {
		t.Fatalf("OpenDesign connectivity check failed: %s", health)
	}
	reply, diagnostic := service.checkNativeAttempt(ctx, claim, "ensure", nil)
	if diagnostic != "" || reply.State != "running" || reply.ProviderJobID != "123456789" {
		t.Fatalf("OpenDesign submission failed: %+v, %s", reply, diagnostic)
	}
	if err := db.First(&claim.attempt, "id = ?", claim.attempt.ID).Error; err != nil {
		t.Fatal(err)
	}
	if _, diagnostic := service.checkNativeAttempt(ctx, claim, "ensure", nil); diagnostic != "provider_submission_unknown" || submitted != 1 {
		t.Fatalf("OpenDesign submission could be duplicated: %d, %s", submitted, diagnostic)
	}
	claim.attempt.ProviderJobID = reply.ProviderJobID
	if queued, diagnostic := service.checkNativeAttempt(ctx, claim, "status", nil); diagnostic != "" || queued.State != "running" {
		t.Fatalf("queued task was not tracked: %+v, %s", queued, diagnostic)
	}
	status = "succeeded"
	done, diagnostic := service.checkNativeAttempt(ctx, claim, "status", nil)
	if diagnostic != "" || done.State != "succeeded" || done.ArtifactRef != "generated-mp4" || done.SHA256 != hash(mp4) || done.DurationMS != 4000 {
		t.Fatalf("OpenDesign MP4 did not stage with the requested duration tier: %+v, %s", done, diagnostic)
	}
	if settlement := measureAIResult(claim.job, done); settlement.diagnostic != "" || settlement.amount != 2400000 {
		t.Fatalf("OpenDesign usage did not settle against the fixed duration tier: %+v", settlement)
	}
}
