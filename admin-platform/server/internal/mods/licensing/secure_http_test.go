package licensing

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hpke"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
	"github.com/LyricTian/gin-admin/v10/pkg/middleware"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func TestSecureGateway(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "secure.db"), MaxOpenConns: 1, MaxIdleConns: 1})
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
	s := New(db, [32]byte{2})
	if err := s.Init(ctx, true); err != nil {
		t.Fatal(err)
	}
	inner := gin.New()
	inner.GET("/api/v1/admin/probe", func(c *gin.Context) { c.JSON(200, gin.H{"text": "仅用于加密验证"}) })
	s.Register(inner.Group("/api/v1"))
	front := gin.New()
	limiter := middleware.NewRateLimiterMemoryStore(middleware.RateLimiterMemoryConfig{Expiration: time.Minute})
	const origin = "http://127.0.0.1"
	if err := s.RegisterSecureGateway(front, inner, limiter, origin); err != nil {
		t.Fatal(err)
	}
	call := func(method, path string, input []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, bytes.NewReader(input))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		front.ServeHTTP(w, req)
		return w
	}
	if direct := call(http.MethodGet, "/api/v1/admin/probe", nil); direct.Code != http.StatusUpgradeRequired {
		t.Fatal("an unencrypted business route was accepted")
	}
	var advertised struct{ Key string }
	if err := json.Unmarshal(call(http.MethodGet, "/api/v1/secure-key", nil).Body.Bytes(), &advertised); err != nil {
		t.Fatal(err)
	}
	encodedPublic, err := encoding.DecodeString(advertised.Key)
	if err != nil {
		t.Fatal(err)
	}
	public, err := hpke.DHKEM(ecdh.P256()).NewPublicKey(encodedPublic)
	if err != nil {
		t.Fatal(err)
	}
	publicDevice, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	device := deviceIdentity{PublicKey: encoding.EncodeToString(publicDevice), KeyID: uuid.NewSHA1(uuid.NameSpaceOID, publicDevice).String(),
		Code: "MB-012345-ABCDEF-012345-ABCDEF", DeviceID: uuid.NewString(), LicenseID: uuid.NewString(), SessionID: uuid.NewString()}
	batch := LicenseBatch{ID: uuid.NewString(), PlanVersionID: uuid.NewString(), RequestKey: uuid.NewString()}
	until := time.Now().UTC().Add(time.Hour)
	card := LicenseCard{ID: device.LicenseID, BatchID: batch.ID, KeyDigest: hash("demo"), ValidUntil: &until}
	binding := LicenseDevice{ID: device.DeviceID, LicenseID: card.ID, KeyID: device.KeyID, PublicKey: device.PublicKey, DeviceCode: device.Code}
	token := randomToken()
	session := LicenseSession{ID: device.SessionID, DeviceID: device.DeviceID, AccessDigest: hash(token), RefreshDigest: hash("refresh"), AccessUntil: until, RefreshUntil: until}
	for _, record := range []any{&batch, &card, &binding, &session} {
		if err := db.Create(record).Error; err != nil {
			t.Fatal(err)
		}
	}
	request := func(p securePayload, signingKey ed25519.PrivateKey) ([]byte, *hpke.Sender) {
		t.Helper()
		enc, sender, err := hpke.NewSender(public, hpke.HKDFSHA256(), hpke.AES256GCM(), []byte(secureInfo))
		if err != nil {
			t.Fatal(err)
		}
		encodedEnc := encoding.EncodeToString(enc)
		if p.Token != "" && p.SessionData == "" {
			secret, err := sender.Export(p.encryptionContext("request"), 32)
			if err != nil {
				t.Fatal(err)
			}
			block, err := aes.NewCipher(secret)
			if err != nil {
				t.Fatal(err)
			}
			aead, err := cipher.NewGCMWithRandomNonce(block)
			if err != nil {
				t.Fatal(err)
			}
			input, err := json.Marshal(gin.H{"input": p.Input, "query": p.Query, "idempotency_key": p.IdempotencyKey})
			if err != nil {
				t.Fatal(err)
			}
			p.Input, p.Query, p.IdempotencyKey = nil, "", ""
			p.SessionData = encoding.EncodeToString(aead.Seal(nil, nil, input, []byte(secureInfo)))
		}
		payload, err := json.Marshal(p)
		if err != nil {
			t.Fatal(err)
		}
		proof := ""
		if signingKey != nil {
			proof = encoding.EncodeToString(ed25519.Sign(signingKey, []byte("drama-device-request:v1\n"+encodedEnc+"\n"+string(payload))))
		}
		body, _ := json.Marshal(gin.H{"payload": string(payload), "proof": proof})
		ciphertext, err := sender.Seal(nil, body)
		if err != nil {
			t.Fatal(err)
		}
		wire, _ := json.Marshal(gin.H{"version": 1, "enc": encodedEnc, "ciphertext": encoding.EncodeToString(ciphertext)})
		return wire, sender
	}
	check := func(wire []byte, sender *hpke.Sender, label string, code int, expected string) {
		t.Helper()
		w := call(http.MethodPost, "/api/v1/secure", wire)
		if w.Code != 200 {
			t.Fatalf("unexpected outer status %d", w.Code)
		}
		if bytes.Contains(w.Body.Bytes(), []byte(expected)) {
			t.Fatal("response leaked in plaintext")
		}
		var envelope struct{ Ciphertext string }
		if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		raw, err := encoding.DecodeString(envelope.Ciphertext)
		if err != nil {
			t.Fatal(err)
		}
		secret, err := sender.Export(label, 32)
		if err != nil {
			t.Fatal(err)
		}
		block, err := aes.NewCipher(secret)
		if err != nil {
			t.Fatal(err)
		}
		aead, err := cipher.NewGCMWithRandomNonce(block)
		if err != nil {
			t.Fatal(err)
		}
		clear, err := aead.Open(nil, nil, raw, []byte(secureInfo))
		if err != nil {
			t.Fatal(err)
		}
		var inner struct {
			Status int
			Body   json.RawMessage
		}
		if err := json.Unmarshal(clear, &inner); err != nil || inner.Status != code || !bytes.Contains(inner.Body, []byte(expected)) {
			t.Fatalf("expected protected status %d and body containing %q, received %s", code, expected, clear)
		}
	}
	admin := securePayload{Path: "/api/v1/admin/probe", Method: http.MethodGet, Timestamp: time.Now().Unix()}
	wire, sender := request(admin, nil)
	check(wire, sender, admin.encryptionContext("response"), 200, "仅用于加密验证")
	check(wire, sender, admin.encryptionContext("response"), 409, "REQUEST_REPLAY")
	var altered struct {
		Version    int    `json:"version"`
		Enc        string `json:"enc"`
		Ciphertext string `json:"ciphertext"`
	}
	if err := json.Unmarshal(wire, &altered); err != nil {
		t.Fatal(err)
	}
	data, err := encoding.DecodeString(altered.Ciphertext)
	if err != nil {
		t.Fatal(err)
	}
	data[0] ^= 1
	altered.Ciphertext = encoding.EncodeToString(data)
	tampered, _ := json.Marshal(altered)
	if rejected := call(http.MethodPost, "/api/v1/secure", tampered); rejected.Code != 400 || rejected.Body.Len() != 0 {
		t.Fatal("invalid ciphertext was accepted or elicited a data response")
	}
	admin.Timestamp -= 120
	wire, sender = request(admin, nil)
	check(wire, sender, admin.encryptionContext("response"), 400, "INVALID_SECURE_REQUEST")

	protected := securePayload{Path: DesktopPrefix + "/license", Method: http.MethodGet, Token: token, Device: &device, Timestamp: time.Now().Unix()}
	wire, sender = request(protected, private)
	check(wire, sender, protected.encryptionContext("response"), 200, device.Code)
	wire, sender = request(protected, nil)
	check(wire, sender, protected.encryptionContext("response"), 401, "INVALID_DEVICE_PROOF")
	foreign := device
	foreign.LicenseID = uuid.NewString()
	protected.Device = &foreign
	wire, sender = request(protected, private)
	check(wire, sender, protected.encryptionContext("response"), 401, "SESSION_EXPIRED")
	foreign = device
	foreign.Code = "MB-000000-000000-000000-000001"
	wire, sender = request(protected, private)
	check(wire, sender, protected.encryptionContext("response"), 401, "SESSION_EXPIRED")
	protected.Device = &device
	protected.SessionData = "AAAA"
	wire, sender = request(protected, private)
	check(wire, sender, protected.encryptionContext("response"), 400, "INVALID_SECURE_REQUEST")

	enrollment := securePayload{Path: DesktopPrefix + "/auth/activations", Method: http.MethodPost,
		Device: &device, Input: json.RawMessage(`{}`), Timestamp: time.Now().Unix()}
	for range 12 {
		wire, sender = request(enrollment, private)
		check(wire, sender, enrollment.encryptionContext("response"), 403, "LICENSE_UNAVAILABLE")
	}
	wire, sender = request(enrollment, private)
	check(wire, sender, enrollment.encryptionContext("response"), 429, "RATE_LIMITED")
}
