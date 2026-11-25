package licensing

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
	"github.com/gin-gonic/gin"
)

func TestLocalAssetTransfers(t *testing.T) {
	gin.SetMode(gin.TestMode)
	service := &Service{key: [32]byte{5}}
	const base = "http://127.0.0.1:8040"
	const adminOrigin = "http://127.0.0.1:9211"
	if err := service.ConfigureLocalAssets(t.TempDir(), base, "", true); err != nil {
		t.Fatal(err)
	}
	store := service.files.local
	router := gin.New()
	store.registerTransfer(router, adminOrigin)
	request := func(method, target, body string, headers http.Header, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, target, strings.NewReader(body))
		req.Header = headers.Clone()
		resp := httptest.NewRecorder()
		router.ServeHTTP(resp, req)
		if resp.Code != status {
			t.Fatalf("%s returned %d, want %d", method, resp.Code, status)
		}
		return resp
	}
	ctx := context.Background()
	const fixture = "private local bytes"
	file := CloudAsset{ID: newID(), Name: "test.txt", ContentType: "text/plain", SizeBytes: int64(len(fixture)),
		SHA256: hash(fixture), ExpiresAt: time.Now().Add(time.Hour)}
	grant, err := store.upload(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	putURL := grant["url"].(string)
	request(http.MethodGet, base+localTransferPath, "", nil, http.StatusForbidden)
	request(http.MethodGet, base+localTransferPath+"?token=x", "", nil, http.StatusForbidden)
	request(http.MethodGet, putURL, "", nil, http.StatusForbidden)
	request(http.MethodPut, putURL, "short", nil, http.StatusBadRequest)
	request(http.MethodPut, putURL, strings.Repeat("x", len(fixture)), nil, http.StatusBadRequest)
	if _, ok, _ := store.verify(ctx, file.storageKey(), "", file.SHA256, file.SizeBytes); ok {
		t.Fatal("invalid bytes were committed")
	}
	preflight := request(http.MethodOptions, putURL, "", http.Header{"Origin": {adminOrigin}}, http.StatusNoContent)
	if preflight.Header().Get("Access-Control-Allow-Origin") != adminOrigin {
		t.Fatal("local admin is missing cross-origin upload access")
	}
	request(http.MethodPut, putURL, fixture, http.Header{"Origin": {"https://untrusted.invalid"}}, http.StatusForbidden)
	request(http.MethodPut, putURL, fixture, http.Header{"Origin": {adminOrigin}}, http.StatusNoContent)
	request(http.MethodPut, putURL, fixture, nil, http.StatusNoContent)
	version, ok, err := store.verify(ctx, file.storageKey(), "", file.SHA256, file.SizeBytes)
	if err != nil || !ok || version != file.SHA256 {
		t.Fatalf("file verification failed: %s, %t, %v", version, ok, err)
	}
	file.StorageVersion = version
	getURL, err := store.download(ctx, file, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	request(http.MethodPut, getURL, fixture, nil, http.StatusForbidden)
	request(http.MethodGet, getURL+"&key="+newID(), "", nil, http.StatusForbidden)
	tokenPrefix := base + localTransferPath + "?token="
	token := strings.TrimPrefix(getURL, tokenPrefix)
	tampered := "A"
	if strings.HasPrefix(token, tampered) {
		tampered = "B"
	}
	request(http.MethodGet, tokenPrefix+tampered+token[1:], "", nil, http.StatusForbidden)
	expired, err := store.download(ctx, file, -time.Second)
	if err != nil {
		t.Fatal(err)
	}
	request(http.MethodGet, expired, "", nil, http.StatusForbidden)
	other := file
	other.ID = newID()
	otherURL, err := store.download(ctx, other, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	request(http.MethodGet, otherURL, "", nil, http.StatusNotFound)
	if response := request(http.MethodGet, getURL, "", http.Header{"Range": {"bytes=0-6"}}, http.StatusPartialContent); response.Body.String() != fixture[:7] {
		t.Fatal("range read did not return the expected bytes")
	}
	response := request(http.MethodGet, getURL, "", nil, http.StatusOK)
	if response.Body.String() != fixture || response.Header().Get("Cache-Control") != "no-store" ||
		response.Header().Get("Content-Disposition") != "attachment; filename=test.txt" {
		t.Fatal("download did not preserve content and private response headers")
	}
	updated := file
	updated.SHA256, updated.SizeBytes = hash("new content"), int64(len("new content"))
	if err := store.write(ctx, updated, strings.NewReader("new content")); err != nil {
		t.Fatal(err)
	}
	if err := service.ConfigureLocalAssets(store.dir, base, "", false); err != nil {
		t.Fatal(err)
	}
	file.State, file.StorageBackend = "ready", localAssetBackend
	getURL, err = service.files.signedRead(nil, ctx, file, time.Minute)
	if err != nil || request(http.MethodGet, getURL, "", nil, http.StatusOK).Body.String() != fixture {
		t.Fatal("historical file did not retain its local storage and original version", err)
	}
	public := t.TempDir()
	if err := service.ConfigureLocalAssets(filepath.Join(public, "files"), base, public, true); err == nil {
		t.Fatal("storage cannot be under the public static directory")
	}
}

func TestNativeTextArtifactUsesRegisteredLocalStorage(t *testing.T) {
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "assets.db")})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sql.Close()
	if err := db.AutoMigrate(&CloudAsset{}); err != nil {
		t.Fatal(err)
	}
	service := New(db, [32]byte{})
	if err := service.ConfigureLocalAssets(t.TempDir(), "http://127.0.0.1:8040", "", true); err != nil {
		t.Fatal(err)
	}
	missingTempDir := filepath.Join(t.TempDir(), "missing")
	for _, variable := range []string{"TEMP", "TMP", "TMPDIR"} {
		t.Setenv(variable, missingTempDir)
	}
	taskID := newID()
	file, err := service.files.register(db, CloudAsset{TaskID: &taskID, Purpose: "ai_result", State: "reserved"})
	if err != nil {
		t.Fatal(err)
	}
	claim := claimedAttempt{
		job:     AIJob{ID: newID(), TaskID: taskID, Capability: "synopsis", ExecutionAdapter: volcArkResponses, ResultFileID: &file.ID},
		attempt: AIAttempt{ID: newID()},
	}
	ctx := context.Background()
	result := nativeResult{providerReply: providerReply{State: "succeeded"}, text: []byte(`{"intro":"剧情简介"}`)}
	for range 2 {
		reply, diagnostic := service.stageNativeArtifact(ctx, claim, result)
		if diagnostic != "" || reply.State != "succeeded" || reply.ArtifactRef != "generated-text" {
			t.Fatalf("artifact staging failed: %s, %s, %s", diagnostic, reply.State, reply.ArtifactRef)
		}
		_, valid, err := service.files.verifyResult(db, ctx, &file.ID, taskID, claim.attempt.ID, reply.ArtifactRef, reply.SHA256, reply.SizeBytes)
		if err != nil || !valid {
			t.Fatalf("staged result did not pass verification: %t, %v", valid, err)
		}
	}
}
