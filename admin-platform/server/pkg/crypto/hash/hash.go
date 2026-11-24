package hash

import (
	"crypto/md5"
	"crypto/sha1"
	"fmt"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
)

func ValidatePassword(password string) error {
	if utf8.RuneCountInString(password) < 12 || len(password) > 72 {
		return fmt.Errorf("密码至少 12 个字符，且不超过 72 字节")
	}
	return nil
}

// md5 hash
func MD5(b []byte) string {
	h := md5.New()
	_, _ = h.Write(b)
	return fmt.Sprintf("%x", h.Sum(nil))
}

// md5 hash
func MD5String(s string) string {
	return MD5([]byte(s))
}

// sha1 hash
func SHA1(b []byte) string {
	h := sha1.New()
	_, _ = h.Write(b)
	return fmt.Sprintf("%x", h.Sum(nil))
}

// sha1 hash
func SHA1String(s string) string {
	return SHA1([]byte(s))
}

// Use bcrypt generate password hash
func GeneratePassword(password string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// Use bcrypt compare hash password and password
func CompareHashAndPassword(hashedPassword, password string) error {
	return bcrypt.CompareHashAndPassword([]byte(hashedPassword), []byte(password))
}
