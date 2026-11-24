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
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
)

type fileTestTransport func(*http.Request) (*http.Response, error)

func (f fileTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func TestManagedFileStorage(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "files.db"), MaxOpenConns: 1, MaxIdleConns: 1})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	service := New(db, [32]byte{3})
	const probeContent = "drama-storage-verification"
	const fixture = "signed install package bytes"
	objectBody := fixture
	service.files.http = &http.Client{Transport: fileTestTransport(func(request *http.Request) (*http.Response, error) {
		content, code := "", http.StatusOK
		headers := make(http.Header)
		isProbe := strings.Contains(request.URL.Path, "/production/probe/")
		switch request.Method {
		case "PUT":
			if !isProbe || request.Header.Get("Authorization") == "" {
				code = 403
			} else {
				headers.Set("X-Amz-Version-Id", "probe-version")
			}
		case "HEAD":
			body, version := objectBody, "file-version"
			if isProbe {
				body, version = probeContent, "probe-version"
			}
			headers.Set("X-Amz-Checksum-Sha256", checksumHeader(hash(body)))
			headers.Set("X-Amz-Version-Id", version)
			headers.Set("Content-Length", strconv.Itoa(len(body)))
		case "GET":
			_, versioning := request.URL.Query()["versioning"]
			if versioning {
				content = "<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>"
			} else if isProbe && request.URL.Query().Has("X-Amz-Signature") {
				content = probeContent
			} else {
				code = 403
			}
		case "DELETE":
			code = 204
		default:
			code = 405
		}
		size := int64(len(content))
		if request.Method == "HEAD" {
			size, _ = strconv.ParseInt(headers.Get("Content-Length"), 10, 64)
		}
		return &http.Response{StatusCode: code, Header: headers, Body: io.NopCloser(strings.NewReader(content)), ContentLength: size, Request: request}, nil
	})}
	service.externalHTTP = &http.Client{Transport: fileTestTransport(func(request *http.Request) (*http.Response, error) {
		var content string
		switch request.URL.Hostname() {
		case "adapter.example.test":
			if request.Header.Get("Authorization") != "Bearer test-adapter-token" {
				t.Fatal("invalid adapter credentials")
			}
			switch {
			case request.Method == http.MethodPost && request.URL.Path == "/api/health":
				content = `{"state":"healthy"}`
			case request.Method == http.MethodGet && request.URL.Path == "/api/models":
				content = `{"data":[{"id":"model-z"},{"id":"demo","display_name":"演示模型"},{"id":"demo","display_name":"演示模型"}]}`
			default:
				t.Fatal("unexpected adapter request")
			}
		case "generativelanguage.googleapis.com":
			if request.Method != http.MethodGet || request.URL.Path != "/v1beta/models" ||
				request.Header.Get("x-goog-api-key") != "test-gemini-key" || request.Header.Get("Authorization") != "" {
				t.Fatal("invalid Gemini model discovery request")
			}
			switch request.URL.Query().Get("pageToken") {
			case "":
				content = `{"models":[{"name":"models/gemini-first","displayName":"Gemini First"}],"nextPageToken":"second"}`
			case "second":
				content = `{"models":[{"name":"models/gemini-second"}]}`
			default:
				t.Fatal("unexpected Gemini page")
			}
		default:
			t.Fatal("unexpected outbound request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(content)), Request: request}, nil
	})}
	if err := service.Init(ctx, true); err != nil {
		t.Fatal(err)
	}
	engine := gin.New()
	group := engine.Group("/api/v1", func(c *gin.Context) {
		c.Request = c.Request.WithContext(util.NewUserID(c.Request.Context(), "test-admin"))
	})
	service.Register(group)
	call := func(method, path string, input any, status int, dest any) string {
		t.Helper()
		raw, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(raw))
		request.Header.Set("Idempotency-Key", newID())
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, request)
		if response.Code != status {
			t.Fatalf("%s %s got %d want %d: %s", method, path, response.Code, status, response.Body.String())
		}
		if dest != nil {
			var reply struct{ Data json.RawMessage }
			if err := json.Unmarshal(response.Body.Bytes(), &reply); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(reply.Data, dest); err != nil {
				t.Fatal(err)
			}
		}
		return response.Body.String()
	}
	const profiles = "/admin/system/file-storage"
	const files = "/admin/system/files"
	secret := "test-private-storage-secret"
	addProfile := func(name, bucket string) AssetStorageProfile {
		t.Helper()
		var profile AssetStorageProfile
		input := storageInput{Name: name, Bucket: bucket, Region: "us-test-1", Endpoint: "https://storage.example.test",
			PathStyle: true, storageCredentials: storageCredentials{"test-storage-id", secret}}
		raw := call("POST", profiles, input, 200, &profile)
		if strings.Contains(raw, secret) || strings.Contains(raw, "test-storage-id") {
			t.Fatal("storage credentials leaked")
		}
		path := profiles + "/" + profile.ID + "/state"
		call("POST", path, stateInput{"activate", "暂未校验", profile.Revision}, 409, nil)
		call("POST", path, stateInput{"test", "校验私有桶", profile.Revision}, 200, &profile)
		if profile.CheckState != "healthy" {
			t.Fatalf("storage probe returned %s", profile.CheckState)
		}
		call("POST", path, stateInput{"activate", "启用默认连接", profile.Revision}, 200, &profile)
		return profile
	}
	first := addProfile("第一个桶", "bucket-one")
	var stored AssetStorageProfile
	if err := db.First(&stored, "id = ?", first.ID).Error; err != nil {
		t.Fatal(err)
	}
	if len(stored.Credentials) == 0 || bytes.Contains(stored.Credentials, []byte(secret)) {
		t.Fatal("storage credentials were not encrypted")
	}
	var incoming CloudAsset
	var grant struct {
		URL     string
		Headers http.Header
	}
	call("POST", files, adminFileInput{"installer.exe", int64(len(fixture)), hash(fixture), "安装包"}, 200, &incoming)
	path := files + "/" + incoming.ID
	call("POST", path+"/transfer-grants", gin.H{}, 200, &grant)
	if !strings.Contains(grant.URL, "/bucket-one/") || (grant.Headers.Get("X-Amz-Checksum-Sha256") != checksumHeader(hash(fixture)) &&
		len(grant.Headers["x-amz-checksum-sha256"]) == 0) {
		t.Fatalf("incorrect scoped upload grant: %+v", grant)
	}
	second := addProfile("第二个桶", "bucket-two")
	call("POST", path+"/completion", gin.H{"sha256": hash(fixture)}, 200, &incoming)
	if incoming.State != "ready" || incoming.StorageProfileID == nil || *incoming.StorageProfileID != first.ID {
		t.Fatalf("file changed storage after switching default: %+v", incoming)
	}
	call("POST", path+"/download", stateInput{Reason: "回看安装包"}, 200, &grant)
	if !strings.Contains(grant.URL, "/bucket-one/") || !strings.Contains(grant.URL, "versionId=file-version") {
		t.Fatal("history was not pinned to the original object")
	}
	var next CloudAsset
	call("POST", files, adminFileInput{"next.exe", int64(len(fixture)), hash(fixture), "后续安装包"}, 200, &next)
	if next.StorageProfileID == nil || *next.StorageProfileID != second.ID {
		t.Fatal("new file did not use the new default")
	}
	call("POST", profiles+"/"+second.ID+"/state", stateInput{"pause", "暂停新文件", second.Revision}, 200, nil)
	call("POST", files, adminFileInput{"paused.exe", int64(len(fixture)), hash(fixture), "验证暂停"}, 503, nil)
	call("POST", path+"/download", stateInput{Reason: "回看安装包"}, 200, &grant)

	key, signer, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GINADMIN_RELEASE_PUBLIC_KEY", encoding.EncodeToString(key))
	manifest := ReleaseManifest{Platform: "win32", Arch: "x64", Channel: "stable", Version: "2.0.0", MinVersion: "1.0.0",
		Artifact: "installer.exe", SHA256: hash(fixture), SizeBytes: int64(len(fixture)), Notes: "安装包更新"}
	message, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	releases := "/admin/system/releases"
	var release ClientRelease
	call("POST", releases, gin.H{"file_id": incoming.ID, "manifest": manifest, "signature": encoding.EncodeToString(ed25519.Sign(signer, message)),
		"reason": "安装包测试"}, 200, &release)
	actionPath := releases + "/" + release.ID + "/state"
	call("POST", actionPath, stateInput{"verify", "测试安装包", release.Revision}, 200, &release)
	call("POST", actionPath, stateInput{"publish", "发布安装包", release.Revision}, 200, &release)
	update := call("GET", "/desktop/updates/latest?current_version=1.0.0&platform=win32&arch=x64&channel=stable", nil, 200, nil)
	if !strings.Contains(update, "/bucket-one/") || !strings.Contains(update, `"update_available":true`) {
		t.Fatal("version download did not use the file record")
	}

	var provider AIProvider
	providers := "/admin/ai/providers"
	input := providerInput{Name: "在线 AI 连接", Adapter: "ONLINE", Endpoint: "https://adapter.example.test/api",
		Token: "test-adapter-token", Priority: 1, Concurrency: 1, TimeoutSeconds: 60, Models: []ProviderModel{{Capability: "title", Model: "demo", Version: "v1"}}}
	raw := call("POST", providers, input, 200, &provider)
	if strings.Contains(raw, input.Token) {
		t.Fatal("provider token leaked")
	}
	providerPath := providers + "/" + provider.ID + "/state"
	call("POST", providerPath, stateInput{"enable", "暂未校验", provider.Revision}, 409, nil)
	call("POST", providerPath, stateInput{"test", "验证在线令牌", provider.Revision}, 200, &provider)
	call("POST", providerPath, stateInput{"enable", "启用在线配置", provider.Revision}, 200, &provider)
	if !provider.Enabled || provider.Health != "healthy" {
		t.Fatal("provider could not be changed online")
	}
	var discovery struct {
		Items   []discoveredModel
		Partial bool
	}
	discoveryPath := providers + "/model-discovery"
	call("POST", discoveryPath, modelDiscoveryInput{"ONLINE", "https://127.0.0.1/api", "private-token"}, 400, nil)
	raw = call("POST", discoveryPath, modelDiscoveryInput{"ONLINE", input.Endpoint, input.Token}, 200, &discovery)
	if strings.Contains(raw, input.Token) || discovery.Partial || len(discovery.Items) != 2 ||
		discovery.Items[0] != (discoveredModel{ID: "demo", Name: "演示模型"}) {
		t.Fatalf("unexpected model discovery response: %+v", discovery)
	}
	call("POST", discoveryPath, modelDiscoveryInput{"GEMINI", "https://generativelanguage.googleapis.com/v1beta", "test-gemini-key"}, 200, &discovery)
	if discovery.Partial || len(discovery.Items) != 2 || discovery.Items[1].ID != "gemini-second" {
		t.Fatalf("unexpected Gemini model listing: %+v", discovery)
	}
}
