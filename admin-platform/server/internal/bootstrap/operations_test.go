package bootstrap

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hpke"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/internal/config"
	"github.com/LyricTian/gin-admin/v10/internal/mods/licensing"
	"github.com/LyricTian/gin-admin/v10/internal/mods/rbac/schema"
	"github.com/LyricTian/gin-admin/v10/internal/wirex"
	"github.com/google/uuid"
	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"
)

func TestOperationsRuntime(t *testing.T) {
	workdir, err := filepath.Abs("../../configs")
	if err != nil {
		t.Fatal(err)
	}
	previous := config.C
	config.C = new(config.Config)
	t.Cleanup(func() { config.C = previous })
	if err := config.Load(workdir, "dev"); err != nil {
		t.Fatal(err)
	}
	cfg := config.C
	dir := t.TempDir()
	cfg.General.WorkDir = workdir
	cfg.Storage.DB.DSN = filepath.Join(dir, "operations.db")
	cfg.Middleware.Auth.Store.Type = "memory"
	cfg.Middleware.RateLimiter.Store.Type = "memory"
	socket, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg.General.HTTP.Addr = socket.Addr().String()
	_ = socket.Close()
	origin := "http://" + cfg.General.HTTP.Addr
	const phone, password = "13800000001", "isolated-admin-test-password"
	passwordHash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GINADMIN_ROOT_PHONE", phone)
	t.Setenv("GINADMIN_ROOT_PASSWORD_HASH", string(passwordHash))
	t.Setenv("GINADMIN_ORIGIN", origin)
	t.Setenv("GINADMIN_AUTH_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err := cfg.LoadAdminAuth(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GINADMIN_ASSET_STORAGE", "local")
	t.Setenv("GINADMIN_LOCAL_ASSET_DIR", filepath.Join(dir, "assets"))
	t.Setenv("GINADMIN_LOCAL_ASSET_BASE_URL", "")
	for _, name := range []string{"GINADMIN_POSTGRES_DSN", "GINADMIN_REDIS_ADDR", "GINADMIN_REDIS_DB", "GINADMIN_REDIS_USERNAME", "GINADMIN_REDIS_PASSWORD"} {
		t.Setenv(name, "")
	}
	if err := cfg.LoadRuntimeStorage(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	injector, clean, err := wirex.BuildInjector(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer clean()
	if err := injector.M.Init(ctx); err != nil {
		t.Fatal(err)
	}
	defer injector.M.Release(ctx)
	licenses := licensing.New(injector.DB, cfg.LicensingKey)
	local := cfg.Storage.LocalAssets
	if err := licenses.ConfigureLocalAssets(local.Dir, local.BaseURL, "", local.UseDefault); err != nil {
		t.Fatal(err)
	}
	if err := licenses.Init(ctx, true); err != nil {
		t.Fatal(err)
	}
	closeHTTP, err := startHTTPServer(ctx, injector, licenses)
	if err != nil {
		t.Fatal(err)
	}
	defer closeHTTP()

	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Jar: jar, Timeout: 3 * time.Second}
	var key struct{ Key string }
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		response, err := client.Get(origin + "/api/v1/secure-key")
		if err != nil {
			time.Sleep(20 * time.Millisecond)
			continue
		}
		err = json.NewDecoder(response.Body).Decode(&key)
		response.Body.Close()
		if response.StatusCode != 200 || err != nil {
			t.Fatal("secure key discovery failed")
		}
		break
	}
	publicBytes, err := base64.RawURLEncoding.DecodeString(key.Key)
	if err != nil {
		t.Fatal(err)
	}
	public, err := hpke.DHKEM(ecdh.P256()).NewPublicKey(publicBytes)
	if err != nil {
		t.Fatal(err)
	}
	info := []byte("drama-api:hpke:v1")
	call := func(method, path string, input any, status int, dest any) {
		t.Helper()
		target, query, _ := strings.Cut(path, "?")
		enc, sender, err := hpke.NewSender(public, hpke.HKDFSHA256(), hpke.AES256GCM(), info)
		if err != nil {
			t.Fatal(err)
		}
		payload, err := json.Marshal(map[string]any{"method": method, "path": target, "query": query, "input": input,
			"timestamp": time.Now().Unix(), "idempotency_key": uuid.NewString()})
		if err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(map[string]string{"payload": string(payload)})
		sealed, err := sender.Seal(nil, body)
		if err != nil {
			t.Fatal(err)
		}
		wire, _ := json.Marshal(map[string]any{"version": 1, "enc": base64.RawURLEncoding.EncodeToString(enc), "ciphertext": base64.RawURLEncoding.EncodeToString(sealed)})
		request, err := http.NewRequest(http.MethodPost, origin+"/api/v1/secure", bytes.NewReader(wire))
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Origin", origin)
		response, err := client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var box struct{ Ciphertext string }
		if response.StatusCode != 200 || json.NewDecoder(response.Body).Decode(&box) != nil {
			t.Fatalf("invalid secure response for %s, outer status %d", path, response.StatusCode)
		}
		sealed, err = base64.RawURLEncoding.DecodeString(box.Ciphertext)
		if err != nil {
			t.Fatal(err)
		}
		material, err := sender.Export("response:bootstrap", 32)
		if err != nil {
			t.Fatal(err)
		}
		block, err := aes.NewCipher(material)
		if err != nil {
			t.Fatal(err)
		}
		aead, err := cipher.NewGCMWithRandomNonce(block)
		if err != nil {
			t.Fatal(err)
		}
		clear, err := aead.Open(nil, nil, sealed, info)
		if err != nil {
			t.Fatal(err)
		}
		var reply struct {
			Status int
			Body   struct{ Data json.RawMessage }
		}
		if err := json.Unmarshal(clear, &reply); err != nil || reply.Status != status {
			t.Fatalf("%s returned business status %d, want %d", path, reply.Status, status)
		}
		if dest != nil {
			if err := json.Unmarshal(reply.Body.Data, dest); err != nil {
				t.Fatal(err)
			}
		}
	}
	const overviewURL = "/api/v1/admin/overview"
	call(http.MethodGet, overviewURL, nil, 401, nil)
	var challenge schema.LoginChallenge
	call(http.MethodPost, "/api/v1/login", schema.LoginForm{Phone: phone, Password: password}, 200, &challenge)
	code, err := totp.GenerateCode(challenge.Secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	call(http.MethodPost, "/api/v1/login/verify", schema.VerifyLoginForm{Challenge: challenge.Token, Code: code}, 200, nil)
	var menus schema.Menus
	call(http.MethodGet, "/api/v1/current/menus", nil, 200, &menus)
	expected := map[string]string{"home": "/overview", "production-tasks": "/tasks", "ai-jobs": "/ai/jobs", "ai-capabilities": "/ai/capabilities",
		"billing-reconciliation": "/billing/reconciliation", "system-health": "/system/health", "support-issues": "/support/issues",
		"system-file-management": "/system/file-management", "system-files": "/system/files", "system-storage": "/system/file-storage",
	}
	var walk func(schema.Menus)
	walk = func(items schema.Menus) {
		for _, item := range items {
			if expected[item.Code] == item.Path {
				delete(expected, item.Code)
			}
			if item.Children != nil {
				walk(*item.Children)
			}
		}
	}
	walk(menus)
	if len(expected) != 0 {
		t.Fatalf("menu routes missing: %v", expected)
	}
	var overview struct {
		Metrics []struct {
			Key   string
			State string
			Value *int64
		}
	}
	call(http.MethodGet, overviewURL, nil, 200, &overview)
	if len(overview.Metrics) != 7 {
		t.Fatalf("unexpected dashboard metric count: %d", len(overview.Metrics))
	}
	var unifiedBalance bool
	for _, metric := range overview.Metrics {
		unifiedBalance = unifiedBalance || metric.Key == "reserved_cny_micros"
		if metric.State != "available" || metric.Value == nil || *metric.Value != 0 {
			t.Fatalf("fresh database metric should be a measured zero: %+v", metric)
		}
	}
	if !unifiedBalance {
		t.Fatal("missing unified AI balance metric")
	}
	call(http.MethodGet, "/api/v1/admin/tasks", nil, 200, nil)
	call(http.MethodGet, "/api/v1/admin/ai/capabilities", nil, 200, nil)
	var modelOptions struct {
		Items []licensing.ProviderModel `json:"items"`
	}
	call(http.MethodGet, "/api/v1/admin/ai/providers/model-options?adapter=VOLC_ENGINE", nil, 200, &modelOptions)
	if len(modelOptions.Items) == 0 {
		t.Fatal("the secured provider model catalog returned no Volcano options")
	}
	call(http.MethodGet, "/api/v1/admin/system/health", nil, 200, nil)
	call(http.MethodGet, "/api/v1/admin/system/files", nil, 200, nil)
	call(http.MethodGet, "/api/v1/admin/system/file-storage", nil, 200, nil)

	const files = "/api/v1/admin/system/files"
	const fixture = "local file via the secure gateway"
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(fixture)))
	var item licensing.CloudAsset
	call(http.MethodPost, files, map[string]any{
		"name": "本地测试.txt", "size_bytes": len(fixture), "sha256": digest, "reason": "本地存储测试",
	}, 200, &item)
	if item.StorageBackend != "local" || item.StorageProfileID != nil {
		t.Fatalf("expected a local file, got %+v", item)
	}
	filePath := files + "/" + item.ID
	var grant struct {
		URL     string
		Headers http.Header
	}
	call(http.MethodPost, filePath+"/transfer-grants", map[string]any{}, 200, &grant)
	put, err := http.NewRequest(http.MethodPut, grant.URL, strings.NewReader(fixture))
	if err != nil {
		t.Fatal(err)
	}
	put.Header = grant.Headers
	transferClient := &http.Client{Timeout: 3 * time.Second}
	uploaded, err := transferClient.Do(put)
	if err != nil {
		t.Fatal(err)
	}
	uploaded.Body.Close()
	if uploaded.StatusCode != http.StatusNoContent {
		t.Fatalf("local upload returned %d", uploaded.StatusCode)
	}
	call(http.MethodPost, filePath+"/completion", map[string]string{"sha256": digest}, 200, &item)
	if item.State != "ready" {
		t.Fatalf("local file did not complete: %+v", item)
	}
	call(http.MethodPost, filePath+"/download", map[string]string{"reason": "本地下载测试"}, 200, &grant)
	downloaded, err := transferClient.Get(grant.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer downloaded.Body.Close()
	content, err := io.ReadAll(downloaded.Body)
	if err != nil || downloaded.StatusCode != http.StatusOK || string(content) != fixture {
		t.Fatalf("local download returned status %d and content %q: %v", downloaded.StatusCode, content, err)
	}
}
