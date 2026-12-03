package licensing

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
)

func TestUnacceptedDispatchFailureDoesNotKeepTheLane(t *testing.T) {
	diagnostic, reply := failUnacceptedAttempt("input_storage_unavailable", providerReply{})
	if diagnostic != "" || reply.State != "failed" || !reply.notSubmitted || reply.rejection != "input_storage_unavailable" {
		t.Fatalf("input failure stayed retryable: %s %+v", diagnostic, reply)
	}
	diagnostic, reply = failUnacceptedAttempt("provider_submission_unknown", providerReply{httpStatus: 503, diagnostic: "provider_http_error"})
	if diagnostic != "" || reply.State != "failed" || reply.rejection != "provider_submission_unknown" || reply.httpStatus != 503 {
		t.Fatalf("unknown submission stayed open: %s %+v", diagnostic, reply)
	}
	diagnostic, reply = failUnacceptedAttempt("provider_unreachable", providerReply{ProviderJobID: "fixture-job"})
	if diagnostic != "provider_unreachable" || reply.State != "" || reply.ProviderJobID != "fixture-job" {
		t.Fatalf("accepted job was failed closed: %s %+v", diagnostic, reply)
	}
	diagnostic, reply = failUnacceptedAttempt("provider_budget_exceeded", providerReply{})
	if diagnostic != "provider_budget_exceeded" || reply.State != "" {
		t.Fatalf("billing hold was failed closed: %s %+v", diagnostic, reply)
	}
}

func TestAIBatchQueueAdmissionAndExpiry(t *testing.T) {
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "batch.db"), MaxOpenConns: 1})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := db.AutoMigrate(&AIJob{}, &AIAttempt{}, &AIProvider{}, &ProductionTask{}, &LicenseEvent{}, &ReconciliationCase{}, &CloudAsset{},
		&LicenseWallet{}, &LicenseLedgerEntry{}, &AIBalanceGrant{}, &AIBalanceAllocation{}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	provider := AIProvider{ID: newID(), Name: "test MediaKit", Adapter: volcEngine, Enabled: true, Concurrency: 20, TimeoutSeconds: 120}
	if err := db.Create(&provider).Error; err != nil {
		t.Fatal(err)
	}
	var jobs []AIJob
	var attempts []AIAttempt
	for customer := range 10 {
		task := ProductionTask{ID: newID(), LicenseID: newID(), DeviceID: newID(), BatchID: newID(), Kind: "materials", State: "waiting", Revision: 1}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
		for episode := range 50 {
			job := AIJob{ID: newID(), LicenseID: task.LicenseID, TaskID: task.ID, EpisodeID: newID(), ProviderID: provider.ID,
				PriceID: newID(), Capability: dramaAnalysis, Model: "drama-script", ModelVersion: "v1", ExecutionAdapter: volcMediaKit, State: "queued", Revision: 1}
			since := now.Add(time.Duration(customer*50+episode-501) * time.Millisecond)
			jobs = append(jobs, job)
			attempts = append(attempts, AIAttempt{ID: newID(), JobID: job.ID, State: "queued", Number: 1, CreatedAt: since, NextCheck: since})
		}
	}
	if err := db.CreateInBatches(jobs, 100).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.CreateInBatches(attempts, 100).Error; err != nil {
		t.Fatal(err)
	}
	due, err := dueAIAttempts(db, now)
	if err != nil || len(due) != 20 {
		t.Fatalf("free slots: %d %v", len(due), err)
	}
	licenses := map[string]int{}
	ctx := context.Background()
	service := New(db, [32]byte{})
	for _, candidate := range due {
		claim, err := service.claimAttempt(ctx, candidate.ID, candidate.JobID)
		if err != nil || claim.attempt.ID == "" || candidate.Poll {
			t.Fatal("cannot claim a free lane", err)
		}
		licenses[claim.job.LicenseID]++
	}
	if len(licenses) != 10 {
		t.Fatal("one customer's large batch blocked other customers", licenses)
	}
	for _, admitted := range licenses {
		if admitted != 2 {
			t.Fatal("uneven admission", licenses)
		}
	}
	expiring := attempts[49]
	expiringJob := jobs[49]
	expiringJob.Unit, expiringJob.Amount = aiMoneyUnit, 90
	wallet, err := aiWallet(db, expiringJob.LicenseID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := creditAIBalance(db, wallet, "activation_grant", newID(), "test", 100, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if err := moveJobQuota(db, &expiringJob, "reserve"); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&expiringJob).Updates(map[string]any{"unit": expiringJob.Unit, "amount": expiringJob.Amount,
		"reservation_id": expiringJob.ReservationID}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&expiring).Update("created_at", now.Add(-31*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	due, err = dueAIAttempts(db, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, candidate := range due {
		if candidate.ID == expiring.ID {
			t.Fatal("a full route admitted a waiting job just because it had waited")
		}
	}
	var releases int64
	if err := db.Model(&LicenseLedgerEntry{}).Where("source_id = ? AND kind = ?", expiring.JobID, "release").Count(&releases).Error; err != nil || releases != 0 {
		t.Fatalf("waiting job released its reservation: %d %v", releases, err)
	}
	if err := db.Model(&AIJob{}).Where("state = ?", "running").Update("state", "succeeded").Error; err != nil {
		t.Fatal(err)
	}
	due, err = dueAIAttempts(db, now)
	if err != nil {
		t.Fatal(err)
	}
	admitted := false
	for _, candidate := range due {
		if candidate.ID == expiring.ID {
			admitted = true
			break
		}
	}
	if !admitted {
		t.Fatal("opening a slot did not admit the job that had been waiting")
	}
	claim, err := service.claimAttempt(ctx, expiring.ID, expiring.JobID)
	if err != nil || claim.attempt.ID == "" || claim.job.State != "running" {
		t.Fatal("waiting job was not dispatched after a slot opened", err)
	}
	if err := db.Take(&expiring, "id = ?", expiring.ID).Error; err != nil || expiring.State != "running" || expiring.SubmitStarted {
		t.Fatalf("waiting job did not stay dispatchable: %+v %v", expiring, err)
	}
}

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
