package licensing

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const cardSecretContext = "drama/license-card:v1"

func formatCode(code string) string {
	return "DR-" + code[:8] + "-" + code[8:16] + "-" + code[16:24] + "-" + code[24:]
}

func (s *Service) cardSecretCipher(salt []byte) (cipher.AEAD, error) {
	if len(salt) != 32 {
		return nil, fmt.Errorf("invalid card secret salt")
	}
	key, err := hkdf.Key(sha256.New, s.key[:], salt, cardSecretContext, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (s *Service) sealCardSecret(id, code string) (LicenseCardSecret, error) {
	secret := LicenseCardSecret{LicenseID: id, Salt: make([]byte, 32)}
	if _, err := rand.Read(secret.Salt); err != nil {
		return secret, err
	}
	aead, err := s.cardSecretCipher(secret.Salt)
	if err != nil {
		return secret, err
	}
	secret.Ciphertext = aead.Seal(nil, nil, []byte(code), []byte(cardSecretContext+":"+id))
	return secret, nil
}

func (s *Service) openCardSecret(secret LicenseCardSecret) (string, error) {
	aead, err := s.cardSecretCipher(secret.Salt)
	if err != nil {
		return "", err
	}
	raw, err := aead.Open(nil, nil, secret.Ciphertext, []byte(cardSecretContext+":"+secret.LicenseID))
	if err != nil {
		return "", err
	}
	code := string(raw)
	if !validCode(code) {
		return "", fmt.Errorf("invalid encrypted card format")
	}
	return formatCode(code), nil
}

func (s *Service) restoreBatchSecrets(tx *gorm.DB, batchID string, codes []string) error {
	var cards []LicenseCard
	secrets := tx.Model(&LicenseCardSecret{}).Select("license_id")
	if err := tx.Select("id", "key_digest").Where("batch_id = ? AND id NOT IN (?)", batchID, secrets).Find(&cards).Error; err != nil {
		return err
	}
	if len(cards) == 0 {
		return nil
	}
	byDigest := make(map[string]string, len(codes))
	for _, value := range codes {
		code := normalizeCode(value)
		if !validCode(code) {
			return fmt.Errorf("invalid card format in batch export")
		}
		byDigest[s.cardDigest(code)] = code
	}
	for _, card := range cards {
		code, ok := byDigest[card.KeyDigest]
		if !ok {
			return fmt.Errorf("card not found in batch export")
		}
		secret, err := s.sealCardSecret(card.ID, code)
		if err != nil {
			return err
		}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&secret).Error; err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) copyCardSecret(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var code string
	err = s.tx(c, func(tx *gorm.DB) error {
		var card LicenseCard
		if err := tx.Select("id").Where("id = ?", id).Take(&card).Error; err != nil {
			return err
		}
		var secret LicenseCardSecret
		if err := tx.Where("license_id = ?", id).Take(&secret).Error; errors.Is(err, gorm.ErrRecordNotFound) {
			return &fault{409, "CARD_SECRET_UNAVAILABLE", "此卡需要使用原始卡密补录后才能复制"}
		} else if err != nil {
			return err
		}
		var err error
		code, err = s.openCardSecret(secret)
		if err != nil {
			return err
		}
		return s.audit(c, tx, id, util.FromUserID(c.Request.Context()), "read_card_secret", "", "", "accessed")
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, gin.H{"license_key": code})
}

func (s *Service) restoreCardSecret(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var input struct {
		Code string `json:"license_key"`
	}
	if !body(c, &input) {
		return
	}
	code := normalizeCode(input.Code)
	if !validCode(code) {
		fail(c, bad("请输入原始完整卡密"))
		return
	}
	err = s.tx(c, func(tx *gorm.DB) error {
		var card LicenseCard
		if err := tx.Select("id", "key_digest").Where("id = ?", id).Take(&card).Error; err != nil {
			return err
		}
		if !hmac.Equal([]byte(s.cardDigest(code)), []byte(card.KeyDigest)) {
			return bad("输入的卡密与当前记录不匹配")
		}
		secret, err := s.sealCardSecret(id, code)
		if err != nil {
			return err
		}
		result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&secret)
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		return s.audit(c, tx, id, util.FromUserID(c.Request.Context()), "restore_card_secret", "", "", "restored")
	})
	if err != nil {
		fail(c, err)
		return
	}
	respond(c, http.StatusOK, gin.H{"copy_available": true})
}
