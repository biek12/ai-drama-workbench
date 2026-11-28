package licensing

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
)

func TestAIQueuesIsolateRoutesAndBalanceCompatibleProviders(t *testing.T) {
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "ai-queue.db"), TablePrefix: "ga_"})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sql.Close()
	if err := db.AutoMigrate(&AIJob{}, &AIAttempt{}, &AIProvider{}, &AICapabilityPolicy{}, &ProductionTask{}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GINADMIN_AI_QUEUE_TEST_URL", "https://adapter.invalid")
	t.Setenv("GINADMIN_AI_QUEUE_TEST_TOKEN", "fixture")
	service := New(db, [32]byte{})
	title := ProviderModel{Capability: "title", Model: "shared", Version: "v1"}
	synopsis := ProviderModel{Capability: "synopsis", Model: title.Model, Version: title.Version}
	newVersion := ProviderModel{Capability: title.Capability, Model: title.Model, Version: "v2"}
	models := []ProviderModel{title, synopsis, newVersion}
	costs := []AIModelCost{
		{ProviderModel: title, Meter: aiRequestMeter, RateMicros: 10},
		{ProviderModel: synopsis, Meter: aiRequestMeter, RateMicros: 10},
		{ProviderModel: newVersion, Meter: aiRequestMeter, RateMicros: 20},
	}
	primary := AIProvider{ID: newID(), Name: "primary", Adapter: "QUEUE_TEST", SecretRef: "GINADMIN_AI_QUEUE_TEST_TOKEN",
		Models: models, ModelCosts: costs, Enabled: true, Preferred: true, Concurrency: 1, TimeoutSeconds: 60}
	secondary := AIProvider{ID: newID(), Name: "secondary", Adapter: primary.Adapter, SecretRef: primary.SecretRef,
		Models: []ProviderModel{title}, ModelCosts: costs[:1], Enabled: true, Priority: 100, Concurrency: 2, TimeoutSeconds: 60}
	task := ProductionTask{ID: newID(), LicenseID: newID(), DeviceID: newID(), BatchID: newID(), State: "running"}
	for _, row := range []any{&primary, &secondary, &task} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	now := time.Now().UTC()
	makeAttempt := func(provider AIProvider, model ProviderModel, state string, due time.Time) AIAttempt {
		t.Helper()
		job := AIJob{ID: newID(), TaskID: task.ID, EpisodeID: newID(), LicenseID: task.LicenseID, PriceID: newID(),
			ProviderID: provider.ID, Capability: model.Capability, Model: model.Model, ModelVersion: model.Version, State: state, Revision: 1}
		attempt := AIAttempt{ID: newID(), JobID: job.ID, Number: 1, State: state, NextCheck: due}
		if err := db.Create(&job).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&attempt).Error; err != nil {
			t.Fatal(err)
		}
		return attempt
	}

	running := makeAttempt(primary, title, "running", now)
	waiting := makeAttempt(primary, title, "queued", now)
	otherCapability := makeAttempt(primary, synopsis, "queued", now)
	otherVersion := makeAttempt(primary, newVersion, "queued", now)
	otherProvider := makeAttempt(secondary, title, "queued", now)
	candidates, err := dueAIAttempts(db, now.Add(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	byID := make(map[string]dueAIAttempt)
	for _, candidate := range candidates {
		byID[candidate.ID] = candidate
	}
	if len(byID) != 4 || byID[running.ID].Queue.ProviderID != primary.ID || byID[waiting.ID].ID != "" ||
		byID[otherCapability.ID].Queue.Capability != synopsis.Capability || byID[otherVersion.ID].Queue.ModelVersion != newVersion.Version ||
		byID[otherProvider.ID].Queue.ProviderID != secondary.ID {
		t.Fatalf("wrong attempts eligible for dispatch: %+v", candidates)
	}
	if claim, err := service.claimAttempt(context.Background(), waiting.ID, waiting.JobID); err != nil || claim.attempt.ID != "" {
		t.Fatalf("a full queue accepted another attempt: %v, %v", claim.attempt.ID, err)
	}
	if claim, err := service.claimAttempt(context.Background(), otherCapability.ID, otherCapability.JobID); err != nil ||
		claim.attempt.ID != otherCapability.ID || claim.job.State != "running" {
		t.Fatalf("unrelated capability could not claim its slot: %v, %v", claim.attempt.ID, err)
	}
	if err := db.Model(&AIJob{}).Where("id = ?", otherVersion.JobID).Update("state", "succeeded").Error; err != nil {
		t.Fatal(err)
	}

	budget := AIBillingBudget{Meter: aiRequestMeter, PriceMicros: 30}
	request := aiRoutingRequest{dispatch: true, budget: &budget}
	if provider, model, _, err := service.selectProvider(db, title.Capability, request); err != nil || provider.ID != primary.ID || model != newVersion {
		t.Fatalf("the available model version was not selected: %v, %+v, %v", provider.ID, model, err)
	}
	budget.PriceMicros = 15
	if provider, model, _, err := service.selectProvider(db, title.Capability, request); err != nil || provider.ID != secondary.ID || model != title {
		t.Fatalf("the compatible supplier with available capacity was not selected: %v, %+v, %v", provider.ID, model, err)
	}
	if err := db.Model(&AIJob{}).Where("id IN ?", []string{running.JobID, waiting.JobID}).Update("state", "succeeded").Error; err != nil {
		t.Fatal(err)
	}
	budget.PriceMicros = 30
	if provider, model, _, err := service.selectProvider(db, title.Capability, request); err != nil || provider.ID != primary.ID || model != title {
		t.Fatalf("an unrelated capability affected routing or the lowest-cost idle model lost: %v, %+v, %v", provider.ID, model, err)
	}
	policy := AICapabilityPolicy{ID: newID(), Capability: title.Capability, Revision: 1,
		Routes: []capabilityRoute{routeForModel(primary, newVersion), routeForModel(secondary, title)}}
	if err := db.Create(&policy).Error; err != nil {
		t.Fatal(err)
	}
	if provider, model, _, err := service.selectProvider(db, title.Capability, request); err != nil || provider.ID != primary.ID || model != newVersion {
		t.Fatalf("manual routing selected an unlisted version: %v, %+v, %v", provider.ID, model, err)
	}
	makeAttempt(primary, newVersion, "queued", now)
	if provider, model, _, err := service.selectProvider(db, title.Capability, request); err != nil || provider.ID != secondary.ID || model != title {
		t.Fatalf("manual routing did not balance across the selected providers: %v, %+v, %v", provider.ID, model, err)
	}
}
