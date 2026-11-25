package licensing

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
	"github.com/gin-gonic/gin"
)

func TestMaterialTaskConsoleShowsReconciliation(t *testing.T) {
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "tasks.db"), TablePrefix: "ga_"})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sql.Close()
	if err := db.AutoMigrate(&ProductionTask{}, &ProductionEpisode{}, &ProductionEvent{}, &AIJob{}, &AIAttempt{}, &LicenseEvent{}); err != nil {
		t.Fatal(err)
	}
	task := ProductionTask{ID: newID(), Kind: "materials", State: "running", LicenseID: newID(), BatchID: newID(), DeviceID: newID(), Revision: 1}
	job := AIJob{ID: newID(), TaskID: task.ID, State: "reconciling", Capability: "title", Model: arkLiteModel}
	attempt := AIAttempt{ID: newID(), JobID: job.ID, Number: 1, State: job.State, SubmitStarted: true,
		LastError: "provider_submission_unknown", ProviderDiagnostic: "provider_http_error", ProviderHTTPStatus: 503}
	event := LicenseEvent{ID: newID(), SubjectID: job.ID, Actor: "ai-worker", Action: "apply_provider_result", Before: "running", After: job.State, Reason: attempt.LastError}
	other := LicenseEvent{ID: newID(), SubjectID: newID(), Action: event.Action}
	for _, row := range []any{&task, &job, &attempt, &event, &other} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if err := backfillMaterialTaskReconciliation(db); err != nil {
			t.Fatal(err)
		}
	}
	service := New(db, [32]byte{})
	router := gin.New()
	router.GET("/tasks/:id", service.adminTask)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/tasks/"+task.ID, nil))
	var body struct{ Data adminTaskDetails }
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil {
		t.Fatalf("could not load task console: %d %s", response.Code, response.Body)
	}
	got := body.Data
	if got.State != "reconciling" || got.Revision != 2 || len(got.AIAttempts) != 1 || len(got.AIEvents) != 1 ||
		got.AIAttempts[0].ProviderHTTPStatus != 503 || got.AIAttempts[0].JobState != "reconciling" || got.AIEvents[0].ID != event.ID {
		t.Fatalf("unexpected task console: %+v", got)
	}
	if err := refreshMaterialTask(db, got.ProductionTask); err != nil {
		t.Fatal(err)
	}
	var updated ProductionTask
	if err := db.Take(&updated, "id = ?", task.ID).Error; err != nil || updated.State != "reconciling" {
		t.Fatalf("task refresh did not retain reconciliation: %+v %v", updated, err)
	}
}
