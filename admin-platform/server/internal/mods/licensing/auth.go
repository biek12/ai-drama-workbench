package licensing

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	challengeLife = 2 * time.Minute
	accessLife    = 10 * time.Minute
	refreshLife   = 30 * 24 * time.Hour
)

type principal struct {
	card    LicenseCard
	batch   LicenseBatch
	device  LicenseDevice
	session LicenseSession
}

type sessionEnvelope struct {
	License cardView      `json:"license"`
	Device  deviceView    `json:"device"`
	Session sessionTokens `json:"session"`
}

type sessionTokens struct {
	LicenseSession
	AccessToken  string   `json:"access_token"`
	RefreshToken string   `json:"refresh_token"`
	Scopes       []string `json:"scopes"`
}

var errChallenge = &fault{401, "INVALID_DEVICE_PROOF", "设备验证已失效，请重试"}

func randomToken() string {
	var seed [32]byte
	rand.Read(seed[:])
	return encoding.EncodeToString(seed[:])
}

func canonicalKey(value string) []byte {
	key, err := encoding.DecodeString(value)
	if err != nil || len(key) != ed25519.PublicKeySize || encoding.EncodeToString(key) != value {
		return nil
	}
	return key
}

func (s *Service) challenge(c *gin.Context) {
	var input struct {
		Purpose     string `json:"purpose"`
		PublicKey   string `json:"device_public_key"`
		DeviceKeyID string `json:"device_key_id"`
	}
	if !body(c, &input) {
		return
	}
	if input.Purpose != "activate" && input.Purpose != "switch" && input.Purpose != "refresh" && input.Purpose != "recover" {
		fail(c, bad("设备验证用途无效"))
		return
	}
	db := s.db.WithContext(c.Request.Context())
	if input.PublicKey == "" && validID(input.DeviceKeyID) && input.Purpose == "refresh" {
		var device LicenseDevice
		if err := db.Where("key_id = ?", input.DeviceKeyID).Take(&device).Error; err != nil {
			fail(c, err)
			return
		}
		input.PublicKey = device.PublicKey
	}
	if canonicalKey(input.PublicKey) == nil {
		fail(c, bad("设备公钥无效"))
		return
	}
	if device := requestDevice(c); device != nil && device.PublicKey != input.PublicKey {
		fail(c, errChallenge)
		return
	}
	item := LicenseChallenge{uuid.NewString(), input.Purpose, randomToken(), input.PublicKey, time.Now().UTC().Add(challengeLife)}
	if err := db.Create(&item).Error; err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusCreated, gin.H{
		"challenge_id": item.ID, "nonce": item.Nonce, "expires_at": item.ExpiresAt, "signing_context": proofContext(item),
	})
}

func proofContext(item LicenseChallenge) string {
	return "drama-desktop:v1\n" + item.Purpose + "\n" + item.ID + "\n" + item.Nonce + "\n" + item.PublicKey
}

func (s *Service) useProof(c *gin.Context, purpose, id, proof, key, value string) (string, error) {
	if !validID(id) || len(proof) != 86 {
		return "", errChallenge
	}
	signature, err := encoding.DecodeString(proof)
	if err != nil {
		return "", errChallenge
	}
	var item LicenseChallenge
	err = s.tx(c, func(tx *gorm.DB) error {
		now := time.Now().UTC()
		if err := lock(tx).Where("id = ? AND purpose = ? AND expires_at > ?", id, purpose, now).Take(&item).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errChallenge
			}
			return err
		}
		publicKey := canonicalKey(item.PublicKey)
		if device := requestDevice(c); device != nil && device.PublicKey != item.PublicKey {
			return errChallenge
		}
		if publicKey == nil || (key != "" && item.PublicKey != key) ||
			!ed25519.Verify(publicKey, []byte(proofContext(item)+"\n"+hash(value)), signature) {
			return errChallenge
		}
		result := tx.Delete(&item)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errChallenge
		}
		return nil
	})
	return item.PublicKey, err
}

type activationInput struct {
	Key         string         `json:"license_key"`
	NewKey      string         `json:"new_license_key"`
	ChallengeID string         `json:"challenge_id"`
	Proof       string         `json:"proof"`
	PublicKey   string         `json:"device_public_key"`
	Summary     string         `json:"device_summary"`
	Profile     *deviceProfile `json:"device_profile"`
}

func (s *Service) activate(c *gin.Context)   { s.activateCard(c, "activate") }
func (s *Service) switchCard(c *gin.Context) { s.activateCard(c, "switch") }

func normalizeCode(value string) string {
	value = strings.TrimPrefix(strings.ToUpper(strings.TrimSpace(value)), "DR-")
	return strings.NewReplacer("-", "", " ", "").Replace(value)
}

func validCode(code string) bool {
	return len(code) == 32 && strings.Trim(code, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") == ""
}

func (s *Service) activateCard(c *gin.Context, purpose string) {
	var input activationInput
	if !body(c, &input) {
		return
	}
	if purpose == "switch" {
		input.Key = input.NewKey
	}
	key := normalizeCode(input.Key)
	if !validCode(key) {
		fail(c, errLicense)
		return
	}
	if err := input.Profile.validate(); err != nil {
		fail(c, err)
		return
	}
	if device := requestDevice(c); device != nil && input.Profile != nil && device.Code != input.Profile.Code {
		fail(c, errChallenge)
		return
	}
	publicKey, err := s.useProof(c, purpose, input.ChallengeID, input.Proof, input.PublicKey, input.Key)
	if err != nil {
		fail(c, err)
		return
	}

	var data sessionEnvelope
	err = s.tx(c, func(tx *gorm.DB) error {
		var old principal
		if purpose == "switch" {
			var err error
			old, err = s.authenticate(c, tx)
			if err != nil {
				return err
			}
			if old.device.PublicKey != publicKey {
				return errChallenge
			}
		}

		card, batch, err := findCard(tx, "key_digest = ?", s.cardDigest(key), true)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return errLicense
		}
		if err != nil {
			return err
		}
		if card.ID == old.card.ID {
			return bad("请输入不同的卡密")
		}
		now := time.Now().UTC()
		switch cardState(card, batch, now) {
		case "revoked":
			return errLicense
		case "activation_expired":
			return &fault{403, "ACTIVATION_EXPIRED", "卡密已超过激活截止时间"}
		case "expired":
			return errExpired
		case "frozen":
			return errFrozen
		}

		var device LicenseDevice
		isNewBinding := false
		err = tx.Where("license_id = ? AND public_key = ? AND unbound_at IS NULL", card.ID, publicKey).Take(&device).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			var count int64
			if err := tx.Model(&LicenseDevice{}).Where("license_id = ? AND unbound_at IS NULL", card.ID).Count(&count).Error; err != nil {
				return err
			}
			if count >= int64(batch.DeviceLimit) {
				return &fault{403, "DEVICE_LIMIT", "绑定设备已达上限，请从原设备申请解绑或联系发卡方"}
			}
			summary := strings.TrimSpace(input.Summary)
			if summary == "" {
				summary = "桌面工作台"
			}
			if utf8.RuneCountInString(summary) > 80 {
				return bad("设备摘要过长")
			}
			device = LicenseDevice{ID: uuid.NewString(), LicenseID: card.ID, PublicKey: publicKey, Summary: summary,
				KeyID:   uuid.NewSHA1(uuid.NameSpaceOID, canonicalKey(publicKey)).String(),
				BoundAt: now, LastVerified: now, Revision: 1}
			if err := tx.Create(&device).Error; err != nil {
				return err
			}
			isNewBinding = true
		case err != nil:
			return err
		}
		if card.ActivatedAt == nil {
			card.ActivatedAt = &now
			expires := now.AddDate(0, 0, batch.DurationDays)
			card.ValidUntil = &expires
			card.Revision++
			if err := tx.Model(&card).Updates(map[string]any{"activated_at": now, "valid_until": expires, "revision": card.Revision}).Error; err != nil {
				return err
			}
			if err := grantInitial(tx, card, batch, now); err != nil {
				return err
			}
			if err := grantPendingBatchBalance(tx, card, batch, now); err != nil {
				return err
			}
			if err := s.audit(c, tx, card.ID, device.ID, "activate_card", "", "unused", "active"); err != nil {
				return err
			}
		}
		if isNewBinding {
			if err := s.audit(c, tx, card.ID, device.ID, "bind_device", "", "", "bound"); err != nil {
				return err
			}
		}
		if purpose == "switch" {
			if err := s.audit(c, tx, card.ID, device.ID, "switch_card", "", "", "active"); err != nil {
				return err
			}
		}
		if err := tx.Where("device_id = ?", device.ID).Delete(&LicenseSession{}).Error; err != nil {
			return err
		}
		session := LicenseSession{ID: uuid.NewString(), DeviceID: device.ID}
		data, err = s.issue(c, tx, card, batch, device, session, randomToken(), "", now, input.Profile)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, data)
}

func (s *Service) issue(c *gin.Context, tx *gorm.DB, card LicenseCard, batch LicenseBatch, device LicenseDevice, session LicenseSession, refresh, previous string, now time.Time, profile *deviceProfile) (sessionEnvelope, error) {
	access := randomToken()
	session.AccessDigest, session.RefreshDigest = hash(access), hash(refresh)
	session.AccessUntil, session.RefreshUntil = now.Add(accessLife), now.Add(refreshLife)
	session.PreviousDigest = previous
	if previous != "" {
		session.PreviousUntil = now.Add(time.Minute)
	}
	if err := tx.Save(&session).Error; err != nil {
		return sessionEnvelope{}, err
	}
	if err := recordDeviceVerification(c, tx, &device, now, profile); err != nil {
		return sessionEnvelope{}, err
	}
	view := viewCard(card, batch, now)
	return sessionEnvelope{view, viewDevice(device, device.ID), sessionTokens{session, access, refresh, view.Actions}}, nil
}

func (s *Service) refresh(c *gin.Context) {
	var input struct {
		RefreshToken string         `json:"refresh_token"`
		ChallengeID  string         `json:"challenge_id"`
		Proof        string         `json:"proof"`
		Profile      *deviceProfile `json:"device_profile"`
	}
	if !body(c, &input) {
		return
	}
	if len(input.RefreshToken) != 43 {
		fail(c, errAuth)
		return
	}
	if err := input.Profile.validate(); err != nil {
		fail(c, err)
		return
	}
	if device := requestDevice(c); device != nil && input.Profile != nil && device.Code != input.Profile.Code {
		fail(c, errChallenge)
		return
	}
	publicKey, err := s.useProof(c, "refresh", input.ChallengeID, input.Proof, "", input.RefreshToken)
	if err != nil {
		fail(c, err)
		return
	}
	digest := hash(input.RefreshToken)
	var data sessionEnvelope
	err = s.tx(c, func(tx *gorm.DB) error {
		now := time.Now().UTC()
		var session LicenseSession
		err := tx.Where("refresh_digest = ? OR (previous_digest = ? AND previous_until > ?)", digest, digest, now).Take(&session).Error
		if err != nil {
			return authError(err)
		}
		p, err := loadPrincipal(tx, session, true)
		if err != nil {
			return err
		}
		// Read again under the card lock so a concurrent rotation cannot overwrite this session.
		if err := lock(tx).Where("id = ?", session.ID).Take(&session).Error; err != nil {
			return authError(err)
		}
		if p.device.PublicKey != publicKey || !now.Before(session.RefreshUntil) {
			return errAuth
		}
		rotated := encoding.EncodeToString(s.mac("refresh:"+session.ID, input.RefreshToken))
		switch {
		case session.RefreshDigest == digest:
			// Rotate normally.
		case session.PreviousDigest == digest && now.Before(session.PreviousUntil) && session.RefreshDigest == hash(rotated):
			// Retry after a new challenge proves device possession. Keep the original retry deadline.
			data, err = s.issue(c, tx, p.card, p.batch, p.device, session, rotated, digest, now, input.Profile)
			if err != nil {
				return err
			}
			return tx.Model(&session).Update("previous_until", session.PreviousUntil).Error
		default:
			return errAuth
		}
		data, err = s.issue(c, tx, p.card, p.batch, p.device, session, rotated, digest, now, input.Profile)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, data)
}

func authError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return errAuth
	}
	return err
}

func (s *Service) recoverSession(c *gin.Context) {
	var input struct {
		PublicKey   string         `json:"device_public_key"`
		ChallengeID string         `json:"challenge_id"`
		Proof       string         `json:"proof"`
		Profile     *deviceProfile `json:"device_profile"`
	}
	if !body(c, &input) {
		return
	}
	if canonicalKey(input.PublicKey) == nil {
		fail(c, errChallenge)
		return
	}
	if err := input.Profile.validate(); err != nil {
		fail(c, err)
		return
	}
	if proof := requestDevice(c); proof != nil && input.Profile != nil && proof.Code != input.Profile.Code {
		fail(c, errChallenge)
		return
	}
	publicKey, err := s.useProof(c, "recover", input.ChallengeID, input.Proof, input.PublicKey, input.PublicKey)
	if err != nil {
		fail(c, err)
		return
	}
	var data sessionEnvelope
	err = s.tx(c, func(tx *gorm.DB) error {
		now := time.Now().UTC()
		// A device may only recover a still-valid session already held by that key.
		// Logout and unbind remove those sessions, so possession of the key alone
		// cannot create a binding or bring a revoked session back.
		var sessions []LicenseSession
		devices := tx.Model(&LicenseDevice{}).Select("id").Where("public_key = ? AND unbound_at IS NULL", publicKey)
		if err := tx.Where("device_id IN (?) AND refresh_until > ?", devices, now).Order("device_id").Find(&sessions).Error; err != nil {
			return err
		}
		var chosen *principal
		for _, candidate := range sessions {
			p, err := loadPrincipal(tx, candidate, true)
			if err != nil {
				var failure *fault
				if errors.As(err, &failure) && failure.status == http.StatusUnauthorized {
					continue
				}
				return err
			}
			if p.device.PublicKey != publicKey || cardState(p.card, p.batch, now) != "active" {
				continue
			}
			if p.device.DeviceCode != "" && (input.Profile == nil || input.Profile.Code != p.device.DeviceCode) {
				continue
			}
			if err := lock(tx).Where("id = ? AND refresh_until > ?", candidate.ID, now).Take(&p.session).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					continue
				}
				return err
			}
			if chosen != nil {
				return &fault{409, "RECOVERY_MULTIPLE_LICENSES", "本机有多份可用授权，请输入要使用的卡密"}
			}
			chosen = &p
		}
		if chosen == nil {
			return &fault{401, "RECOVERY_UNAVAILABLE", "当前服务找不到本机仍可恢复的授权会话"}
		}
		if err := s.audit(c, tx, chosen.card.ID, chosen.device.ID, "recover_session", "", "", "active"); err != nil {
			return err
		}
		var err error
		data, err = s.issue(c, tx, chosen.card, chosen.batch, chosen.device, chosen.session, randomToken(), "", now, input.Profile)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, data)
}

func loadPrincipal(tx *gorm.DB, session LicenseSession, write bool) (principal, error) {
	p := principal{session: session}
	if err := tx.Where("id = ?", session.DeviceID).Take(&p.device).Error; err != nil {
		return p, authError(err)
	}
	card, batch, err := findCard(tx, "id = ?", p.device.LicenseID, write)
	if err != nil {
		return p, authError(err)
	}
	p.card, p.batch = card, batch
	if write {
		if err := lock(tx).Where("id = ?", session.DeviceID).Take(&p.device).Error; err != nil {
			return p, authError(err)
		}
	}
	if p.device.UnboundAt != nil {
		return p, &fault{401, "DEVICE_UNBOUND", "该设备已解除绑定，请重新激活"}
	}
	if card.Revoked {
		return p, &fault{401, "LICENSE_REVOKED", "当前卡密已撤销，请更换卡密"}
	}
	return p, nil
}

func (s *Service) authenticate(c *gin.Context, tx *gorm.DB) (principal, error) {
	token, ok := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
	if !ok || len(token) != 43 {
		return principal{}, errAuth
	}
	var session LicenseSession
	if err := tx.Where("access_digest = ? AND access_until > ?", hash(token), time.Now().UTC()).Take(&session).Error; err != nil {
		return principal{}, authError(err)
	}
	p, err := loadPrincipal(tx, session, false)
	if err != nil {
		return p, err
	}
	if device := requestDevice(c); device != nil && (device.PublicKey != p.device.PublicKey || device.KeyID != p.device.KeyID ||
		device.DeviceID != p.device.ID || device.LicenseID != p.card.ID || device.SessionID != p.session.ID || device.Code != p.device.DeviceCode) {
		return principal{}, errAuth
	}
	return p, nil
}

func (s *Service) withPrincipal(c *gin.Context, action func(*gorm.DB, principal) error) error {
	return s.tx(c, func(tx *gorm.DB) error {
		p, err := s.authenticate(c, tx)
		if err != nil {
			return err
		}
		return action(tx, p)
	})
}

func (s *Service) revokeSession(c *gin.Context) {
	var input struct {
		SessionID string `json:"session_id"`
	}
	if !body(c, &input) {
		return
	}
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		if p.session.ID != input.SessionID {
			return errAuth
		}
		return tx.Where("id = ?", p.session.ID).Delete(&LicenseSession{}).Error
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, nil)
}

func (s *Service) currentCard(c *gin.Context) {
	var data gin.H
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		now := time.Now().UTC()
		if err := recordDeviceVerification(c, tx, &p.device, now, nil); err != nil {
			return err
		}
		data = gin.H{"license": viewCard(p.card, p.batch, now), "device": viewDevice(p.device, p.device.ID)}
		return nil
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, data)
}
