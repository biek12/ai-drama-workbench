package biz

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"regexp"
	"time"

	"github.com/LyricTian/gin-admin/v10/internal/config"
	"github.com/LyricTian/gin-admin/v10/internal/mods/rbac/schema"
	"github.com/LyricTian/gin-admin/v10/pkg/crypto/hash"
	"github.com/LyricTian/gin-admin/v10/pkg/errors"
	"github.com/LyricTian/gin-admin/v10/pkg/logging"
	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/pquerna/otp/totp"
	"go.uber.org/zap"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	totpIssuer = "AI 短剧管理平台"
	totpPeriod = 30
	loginTTL   = 300
	maxTries   = 5
)

var totpDigits = regexp.MustCompile(`^[0-9]{6}$`)

func (a *Login) BeginLogin(ctx context.Context, input *schema.LoginForm) (*schema.LoginChallenge, error) {
	phone := config.NormalizePhone(input.Phone)
	if !config.ValidPhone(phone) || len(input.Password) == 0 || len(input.Password) > 72 {
		return nil, errors.BadRequest("", "请输入有效的手机号和密码")
	}
	now := time.Now().Unix()
	db := a.UserDAL.DB.WithContext(ctx)
	var allowed bool
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("expires_at <= ?", now).Delete(&schema.LoginRate{}).Error; err != nil {
			return err
		}
		var err error
		allowed, err = takeLoginRate(tx, "password:"+digest(phone), now, 900, 10)
		return err
	})
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, loginLimited()
	}

	account, err := a.accountByPhone(ctx, phone)
	if err != nil {
		return nil, err
	}
	password := config.C.General.Root.Password
	if account != nil {
		password = account.Password
	}
	if hash.CompareHashAndPassword(password, input.Password) != nil ||
		account == nil || account.Status != schema.UserStatusActivated {
		return nil, errors.BadRequest(config.ErrInvalidUsernameOrPassword, "手机号或密码错误")
	}

	var tokenBytes [32]byte
	if _, err := rand.Read(tokenBytes[:]); err != nil {
		return nil, err
	}
	result := &schema.LoginChallenge{
		Token: base64.RawURLEncoding.EncodeToString(tokenBytes[:]), ExpiresIn: loginTTL,
	}
	err = db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("expires_at <= ?", now).Delete(&schema.LoginChallengeRecord{}).Error; err != nil {
			return err
		}
		record := schema.LoginChallengeRecord{
			TokenHash: digest(result.Token), UserID: account.ID,
			Credential: fingerprint(account), ExpiresAt: now + loginTTL,
		}
		if err := tx.Create(&record).Error; err != nil {
			return err
		}
		var factor schema.LoginFactor
		lookup := tx.Where("user_id = ?", account.ID).Find(&factor)
		if lookup.Error != nil {
			return lookup.Error
		}
		if lookup.RowsAffected == 0 {
			passwordKey, err := totp.Generate(totp.GenerateOpts{Issuer: totpIssuer, AccountName: phone})
			if err != nil {
				return err
			}
			encrypted, err := sealTOTP(account.ID, passwordKey.Secret())
			if err != nil {
				return err
			}
			factor = schema.LoginFactor{UserID: account.ID, Secret: encrypted, LastStep: -1}
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&factor).Error; err != nil {
				return err
			}
			if err := tx.Where("user_id = ?", account.ID).Take(&factor).Error; err != nil {
				return err
			}
		}
		if factor.LastStep < 0 {
			result.Secret, err = openTOTP(&factor)
			if err != nil {
				return err
			}
			decoded, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(result.Secret)
			if err != nil {
				return err
			}
			key, err := totp.Generate(totp.GenerateOpts{Issuer: totpIssuer, AccountName: phone, Secret: decoded})
			if err != nil {
				return err
			}
			result.OTPAuth = key.URL()
		}
		return nil
	})
	return result, err
}

func (a *Login) VerifyLogin(ctx context.Context, input *schema.VerifyLoginForm) (*schema.LoginToken, error) {
	if !totpDigits.MatchString(input.Code) || len(input.Challenge) != 43 {
		return nil, errors.BadRequest("", "请输入六位动态验证码")
	}

	now := time.Now().Unix()
	tokenHash := digest(input.Challenge)
	var rejection error
	var verified *schema.User
	err := a.UserDAL.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		claimed := tx.Model(&schema.LoginChallengeRecord{}).
			Where("token_hash = ? AND expires_at > ? AND attempts < ?", tokenHash, now, maxTries).
			UpdateColumn("attempts", gorm.Expr("attempts + 1"))
		if claimed.Error != nil {
			return claimed.Error
		}
		if claimed.RowsAffected != 1 {
			rejection = challengeExpired()
			return nil
		}

		var record schema.LoginChallengeRecord
		if err := tx.Where("token_hash = ?", tokenHash).Take(&record).Error; err != nil {
			return err
		}
		allowed, err := takeLoginRate(tx, "totp:"+record.UserID, now, loginTTL, 10)
		if err != nil {
			return err
		}
		if !allowed {
			rejection = loginLimited()
			return nil
		}
		account, err := a.accountByID(util.NewTrans(ctx, tx), record.UserID)
		if err != nil {
			return err
		}
		if account == nil || account.Status != schema.UserStatusActivated || fingerprint(account) != record.Credential {
			rejection = challengeExpired()
			return nil
		}

		var factor schema.LoginFactor
		if err := tx.Where("user_id = ?", record.UserID).Take(&factor).Error; err != nil {
			return err
		}
		secret, err := openTOTP(&factor)
		if err != nil {
			return err
		}
		step, err := verifyStep(secret, input.Code, now, factor.LastStep)
		if err != nil {
			return err
		}
		if step >= 0 {
			updated := tx.Model(&schema.LoginFactor{}).Where("user_id = ? AND last_step < ?", record.UserID, step).
				UpdateColumn("last_step", step)
			if updated.Error != nil {
				return updated.Error
			}
			if updated.RowsAffected == 1 {
				verified = account
				return tx.Where("token_hash = ?", tokenHash).Delete(&schema.LoginChallengeRecord{}).Error
			}
		}
		rejection = errors.BadRequest("com.invalid.totp", "动态验证码无效或已使用")
		if record.Attempts >= maxTries {
			rejection = challengeExpired()
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if rejection != nil {
		return nil, rejection
	}
	logging.Context(logging.NewUserID(ctx, verified.ID)).Info("Administrator completed two-factor authentication",
		zap.String("user_id", verified.ID))
	return a.genUserToken(ctx, verified)
}

func (a *Login) accountByPhone(ctx context.Context, phone string) (*schema.User, error) {
	if phone == config.C.General.Root.Phone {
		return rootAccount(), nil
	}
	return a.UserDAL.GetByPhone(ctx, phone)
}

func (a *Login) accountByID(ctx context.Context, id string) (*schema.User, error) {
	if id == config.C.General.Root.ID {
		return rootAccount(), nil
	}
	return a.UserDAL.Get(ctx, id)
}

func rootAccount() *schema.User {
	root := config.C.General.Root
	return &schema.User{ID: root.ID, Phone: root.Phone, Password: root.Password, Status: schema.UserStatusActivated}
}

func takeLoginRate(tx *gorm.DB, bucket string, now, period int64, limit int) (bool, error) {
	rate := schema.LoginRate{Bucket: bucket, ExpiresAt: now + period}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rate).Error; err != nil {
		return false, err
	}
	res := tx.Model(&schema.LoginRate{}).Where("bucket = ? AND (expires_at <= ? OR attempts < ?)", bucket, now, limit).
		UpdateColumns(map[string]any{
			"attempts":   gorm.Expr("CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END", now),
			"expires_at": gorm.Expr("CASE WHEN expires_at <= ? THEN ? ELSE expires_at END", now, now+period),
		})
	return res.RowsAffected == 1, res.Error
}

func challengeExpired() error {
	return errors.BadRequest("com.invalid.challenge", "验证已失效，请重新输入手机号和密码")
}

func loginLimited() error {
	return errors.TooManyRequests("com.login.limit", "尝试次数过多，请稍后重试")
}

func fingerprint(user *schema.User) string { return digest(user.Phone + ":" + user.Password) }

func digest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func totpCipher() (cipher.AEAD, error) {
	block, err := aes.NewCipher(config.C.AdminTOTPKey[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func sealTOTP(userID, secret string) ([]byte, error) {
	aead, err := totpCipher()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return aead.Seal(nonce, nonce, []byte(secret), []byte(userID)), nil
}

func openTOTP(factor *schema.LoginFactor) (string, error) {
	aead, err := totpCipher()
	if err != nil {
		return "", err
	}
	size := aead.NonceSize()
	if len(factor.Secret) <= size {
		return "", fmt.Errorf("invalid encrypted TOTP secret")
	}
	plain, err := aead.Open(nil, factor.Secret[:size], factor.Secret[size:], []byte(factor.UserID))
	return string(plain), err
}

func verifyStep(secret, code string, now, last int64) (int64, error) {
	current := now / totpPeriod
	for _, step := range []int64{current, current - 1, current + 1} {
		if step <= last {
			continue
		}
		expected, err := totp.GenerateCode(secret, time.Unix(step*totpPeriod, 0))
		if err != nil {
			return -1, err
		}
		if subtle.ConstantTimeCompare([]byte(code), []byte(expected)) == 1 {
			return step, nil
		}
	}
	return -1, nil
}
