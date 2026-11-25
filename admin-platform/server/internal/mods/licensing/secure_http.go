package licensing

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hpke"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/middleware"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm/clause"
)

const secureInfo = "drama-api:hpke:v1"
const secureBodyLimit = 2 << 20
const secureClockWindow = 60

type deviceIdentity struct {
	PublicKey string `json:"public_key"`
	KeyID     string `json:"key_id"`
	Code      string `json:"code"`
	DeviceID  string `json:"device_id"`
	LicenseID string `json:"license_id"`
	SessionID string `json:"session_id"`
}

type secureIdentityKey struct{}

func requestDevice(c *gin.Context) *deviceIdentity {
	device, _ := c.Request.Context().Value(secureIdentityKey{}).(*deviceIdentity)
	return device
}

type securePayload struct {
	Method         string          `json:"method"`
	Path           string          `json:"path"`
	Query          string          `json:"query"`
	Input          json.RawMessage `json:"input,omitempty"`
	Token          string          `json:"token"`
	SessionData    string          `json:"session_data"`
	IdempotencyKey string          `json:"idempotency_key"`
	Timestamp      int64           `json:"timestamp"`
	Device         *deviceIdentity `json:"device"`
}

// Use the HPKE exporter to derive a separate response key. Desktop access
// responses bind the key to the access credential and the signed license context.
func (p securePayload) encryptionContext(direction string) string {
	if p.Device != nil && len(p.Token) == 43 {
		device := p.Device
		return direction + ":license:" + hash(strings.Join([]string{device.KeyID, device.Code, device.DeviceID, device.LicenseID, device.SessionID, p.Token}, "\n"))
	}
	return direction + ":bootstrap"
}

func openSessionData(recipient *hpke.Recipient, p *securePayload) bool {
	if p.Token == "" {
		return p.SessionData == ""
	}
	if p.SessionData == "" || p.Query != "" || p.Input != nil || p.IdempotencyKey != "" {
		return false
	}
	key, err := recipient.Export(p.encryptionContext("request"), 32)
	if err != nil {
		return false
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return false
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return false
	}
	data, err := encoding.DecodeString(p.SessionData)
	if err != nil {
		return false
	}
	clear, err := aead.Open(nil, nil, data, []byte(secureInfo))
	if err != nil {
		return false
	}
	var input struct {
		Query          string          `json:"query"`
		Input          json.RawMessage `json:"input"`
		IdempotencyKey string          `json:"idempotency_key"`
	}
	if json.Unmarshal(clear, &input) != nil {
		return false
	}
	p.Query, p.Input, p.IdempotencyKey = input.Query, input.Input, input.IdempotencyKey
	return true
}

type secureResponse struct {
	headers http.Header
	body    bytes.Buffer
	status  int
}

func (w *secureResponse) Header() http.Header { return w.headers }
func (w *secureResponse) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}
func (w *secureResponse) Write(data []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	if w.body.Len()+len(data) > secureBodyLimit {
		return 0, http.ErrContentLength
	}
	return w.body.Write(data)
}

func (s *Service) RegisterSecureGateway(front *gin.Engine, inner http.Handler, limiter middleware.RateLimiterStorer, origin string) error {
	kem := hpke.DHKEM(ecdh.P256())
	key, err := kem.DeriveKeyPair(s.mac("secure-gateway-key", "v1"))
	if err != nil {
		return err
	}
	publicKey := encoding.EncodeToString(key.PublicKey().Bytes())
	if s.files.local != nil {
		s.files.local.registerTransfer(front, origin)
	}
	front.GET("/api/v1/secure-key", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, gin.H{"version": 1, "key": publicKey})
	})
	front.POST("/api/v1/secure", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Header("X-Content-Type-Options", "nosniff")
		ctx := c.Request.Context()
		allowed, err := limiter.Allow(ctx, "wire:ip:"+c.ClientIP(), time.Minute, 240)
		if err != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		if !allowed {
			c.Status(http.StatusTooManyRequests)
			return
		}
		if header := c.GetHeader("Origin"); header != "" && header != origin {
			c.Status(http.StatusForbidden)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 3*secureBodyLimit)
		var wire struct {
			Version    int    `json:"version"`
			Enc        string `json:"enc"`
			Ciphertext string `json:"ciphertext"`
		}
		if c.ShouldBindJSON(&wire) != nil || wire.Version != 1 || len(wire.Enc) != 87 {
			c.Status(http.StatusBadRequest)
			return
		}
		enc, err := encoding.DecodeString(wire.Enc)
		if err != nil || encoding.EncodeToString(enc) != wire.Enc {
			c.Status(http.StatusBadRequest)
			return
		}
		sealed, err := encoding.DecodeString(wire.Ciphertext)
		if err != nil || len(sealed) > secureBodyLimit {
			c.Status(http.StatusBadRequest)
			return
		}
		recipient, err := hpke.NewRecipient(enc, key, hpke.HKDFSHA256(), hpke.AES256GCM(), []byte(secureInfo))
		if err != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		plain, err := recipient.Open(nil, sealed)
		if err != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		var request struct {
			Payload string `json:"payload"`
			Proof   string `json:"proof"`
		}
		var payload securePayload
		if json.Unmarshal(plain, &request) != nil || json.Unmarshal([]byte(request.Payload), &payload) != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		respond := func(status int, body json.RawMessage, headers http.Header) {
			response := struct {
				Status int             `json:"status"`
				Body   json.RawMessage `json:"body"`
			}{status, body}
			encoded, err := json.Marshal(response)
			if err != nil {
				c.Status(http.StatusInternalServerError)
				return
			}
			secret, err := recipient.Export(payload.encryptionContext("response"), 32)
			if err != nil {
				c.Status(http.StatusInternalServerError)
				return
			}
			block, err := aes.NewCipher(secret)
			if err != nil {
				c.Status(http.StatusInternalServerError)
				return
			}
			aead, err := cipher.NewGCMWithRandomNonce(block)
			if err != nil {
				c.Status(http.StatusInternalServerError)
				return
			}
			for _, cookie := range headers.Values("Set-Cookie") {
				c.Writer.Header().Add("Set-Cookie", cookie)
			}
			c.JSON(http.StatusOK, gin.H{"ciphertext": encoding.EncodeToString(aead.Seal(nil, nil, encoded, []byte(secureInfo)))})
		}
		fail := func(status int, code, message string) {
			body, _ := json.Marshal(gin.H{"code": code, "msg": message})
			respond(status, body, nil)
		}
		now := time.Now().UTC()
		if payload.Timestamp < now.Unix()-secureClockWindow || payload.Timestamp > now.Unix()+secureClockWindow || !payload.valid() {
			fail(http.StatusBadRequest, "INVALID_SECURE_REQUEST", "请求格式无效或时间差过大，请检查系统时间")
			return
		}
		desktop := strings.HasPrefix(payload.Path, DesktopPrefix+"/")
		if desktop {
			if !payload.Device.verify(wire.Enc, request.Payload, request.Proof) {
				fail(http.StatusUnauthorized, "INVALID_DEVICE_PROOF", "设备请求签名无效")
				return
			}
			scope, budget := "wire:device:", 120
			if isEnrollment(payload.Path, payload.Method) {
				scope, budget = "wire:activation:", 12
				allowed, err = limiter.Allow(ctx, scope+"ip:"+c.ClientIP(), time.Minute, 30)
			}
			if err == nil && allowed {
				allowed, err = limiter.Allow(ctx, scope+payload.Device.KeyID, time.Minute, budget)
			}
			if err != nil {
				fail(503, "LIMITER_UNAVAILABLE", "请求服务暂不可用")
				return
			}
			if !allowed {
				fail(429, "RATE_LIMITED", "请求过于频繁，请稍后重试")
				return
			}
			if !isDesktopBootstrap(payload.Path, payload.Method) && !payload.Device.hasSession(payload.Token) {
				fail(http.StatusUnauthorized, "SESSION_EXPIRED", "缺少设备绑定授权会话")
				return
			}
		} else if payload.Device != nil || payload.Token != "" || c.GetHeader("Origin") != origin {
			fail(http.StatusForbidden, "PERMISSION_DENIED", "请求来源不受信任")
			return
		}
		if !openSessionData(recipient, &payload) || !payload.valid() {
			fail(http.StatusBadRequest, "INVALID_SECURE_REQUEST", "授权请求密文无效")
			return
		}
		result := s.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&LicenseSecureRequest{
			ID: hash(wire.Enc), ExpiresAt: now.Add(2*time.Minute + time.Second),
		})
		if result.Error != nil {
			fail(503, "REQUEST_UNAVAILABLE", "请求服务暂不可用")
			return
		}
		if result.RowsAffected != 1 {
			fail(409, "REQUEST_REPLAY", "该请求已处理，请重新提交")
			return
		}
		innerRequest := c.Request.Clone(context.WithValue(ctx, secureIdentityKey{}, payload.Device))
		innerRequest.URL = &url.URL{Path: payload.Path, RawQuery: payload.Query}
		innerRequest.Method, innerRequest.RequestURI = payload.Method, payload.Path
		innerRequest.Body = io.NopCloser(bytes.NewReader(payload.Input))
		innerRequest.ContentLength = int64(len(payload.Input))
		innerRequest.Header.Set("Content-Type", "application/json")
		innerRequest.Header.Del("Authorization")
		innerRequest.Header.Del("Idempotency-Key")
		if payload.Token != "" {
			innerRequest.Header.Set("Authorization", "Bearer "+payload.Token)
		}
		if payload.IdempotencyKey != "" {
			innerRequest.Header.Set("Idempotency-Key", payload.IdempotencyKey)
		}
		reply := &secureResponse{headers: make(http.Header)}
		inner.ServeHTTP(reply, innerRequest)
		if reply.status == 0 || !json.Valid(reply.body.Bytes()) {
			if reply.status == http.StatusNotFound {
				fail(404, "NOT_FOUND", "接口不存在")
				return
			}
			fail(500, "INVALID_RESPONSE", "服务响应格式无效")
			return
		}
		respond(reply.status, reply.body.Bytes(), reply.headers)
	})
	front.NoRoute(func(c *gin.Context) {
		if strings.HasPrefix(c.Request.URL.Path, "/api/") || c.Request.URL.Path == "/api" {
			c.Header("Cache-Control", "no-store")
			c.Status(http.StatusUpgradeRequired)
			return
		}
		inner.ServeHTTP(c.Writer, c.Request)
	})
	return nil
}

func (p securePayload) valid() bool {
	switch p.Method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		return false
	}
	if !strings.HasPrefix(p.Path, "/api/v1/") || strings.HasPrefix(p.Path, "/api/v1/secure") ||
		p.Path != path.Clean(p.Path) || strings.ContainsAny(p.Path, "?#%\\\r\n") || len(p.Path) > 512 ||
		len(p.Query) > 4096 || len(p.Input) > 1<<20 || len(p.Token) > 43 || len(p.IdempotencyKey) > 64 {
		return false
	}
	_, err := url.ParseQuery(p.Query)
	return err == nil
}

func (d *deviceIdentity) verify(enc, payload, proof string) bool {
	if d == nil || len(proof) != 86 || len(d.PublicKey) != 43 ||
		(d.Code != "" && !deviceCodePattern.MatchString(d.Code)) {
		return false
	}
	for _, id := range []string{d.KeyID, d.DeviceID, d.LicenseID, d.SessionID} {
		if id != "" && !validID(id) {
			return false
		}
	}
	publicKey := canonicalKey(d.PublicKey)
	if publicKey == nil || d.KeyID != uuid.NewSHA1(uuid.NameSpaceOID, publicKey).String() {
		return false
	}
	signature, err := encoding.DecodeString(proof)
	return err == nil && ed25519.Verify(publicKey, []byte("drama-device-request:v1\n"+enc+"\n"+payload), signature)
}

func (d *deviceIdentity) hasSession(token string) bool {
	return len(token) == 43 && d.DeviceID != "" && d.LicenseID != "" && d.SessionID != ""
}

func isEnrollment(path, method string) bool {
	return method == http.MethodPost && (path == DesktopPrefix+"/auth/activations" ||
		path == DesktopPrefix+"/auth/license-switches" || path == DesktopPrefix+"/auth/sessions/recover")
}

func isDesktopBootstrap(path, method string) bool {
	if method == http.MethodGet {
		return path == DesktopPrefix+"/updates/latest"
	}
	return method == http.MethodPost && (path == DesktopPrefix+"/auth/challenges" ||
		path == DesktopPrefix+"/auth/activations" || path == DesktopPrefix+"/auth/sessions/refresh" ||
		path == DesktopPrefix+"/auth/sessions/recover")
}
