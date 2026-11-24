package config

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net"
	"net/url"
	"os"
	"regexp"
	"strings"

	"golang.org/x/crypto/bcrypt"
)

var phonePattern = regexp.MustCompile(`^1[3-9][0-9]{9}$`)

func NormalizePhone(value string) string {
	return strings.TrimPrefix(strings.TrimSpace(value), "+86")
}

func ValidPhone(value string) bool {
	return phonePattern.MatchString(value)
}

func (c *Config) LoadAdminAuth() error {
	c.General.Root.Phone = NormalizePhone(os.Getenv("GINADMIN_ROOT_PHONE"))
	c.General.Root.Password = os.Getenv("GINADMIN_ROOT_PASSWORD_HASH")
	if !ValidPhone(c.General.Root.Phone) {
		return fmt.Errorf("GINADMIN_ROOT_PHONE 必须是有效的中国大陆手机号")
	}
	if cost, err := bcrypt.Cost([]byte(c.General.Root.Password)); err != nil || cost < bcrypt.DefaultCost || cost > 14 {
		return fmt.Errorf("请使用 hash-password 命令生成 GINADMIN_ROOT_PASSWORD_HASH")
	}
	key, err := base64.StdEncoding.DecodeString(os.Getenv("GINADMIN_AUTH_KEY"))
	if err != nil || len(key) != 32 {
		return fmt.Errorf("请使用 generate-key 命令生成 GINADMIN_AUTH_KEY")
	}
	c.AdminTOTPKey = sha256.Sum256(append(key, "gin-admin/totp"...))
	c.LicensingKey = sha256.Sum256(append(key, "drama/licensing"...))
	jwtKey := sha256.Sum256(append(key, "gin-admin/jwt"...))
	c.Middleware.Auth.SigningKey = base64.StdEncoding.EncodeToString(jwtKey[:])
	c.Middleware.Auth.OldSigningKey = ""
	c.Middleware.Auth.Disable = false
	c.Middleware.Casbin.Disable = false
	c.General.DisablePrintConfig = true

	c.AdminOrigin = os.Getenv("GINADMIN_ORIGIN")
	if c.AdminOrigin == "" {
		c.AdminOrigin = "http://127.0.0.1:9211"
	}
	origin, err := url.Parse(c.AdminOrigin)
	if err != nil || origin.Hostname() == "" || origin.User != nil || origin.Path != "" ||
		origin.RawQuery != "" || origin.ForceQuery || origin.Fragment != "" {
		return fmt.Errorf("GINADMIN_ORIGIN 必须是浏览器访问的完整源，末尾不加斜杠")
	}
	c.AdminSecureCookies = origin.Scheme == "https"
	host, _, listenErr := net.SplitHostPort(c.General.HTTP.Addr)
	if listenErr != nil || (!isLoopback(host) && (c.General.HTTP.CertFile == "" || c.General.HTTP.KeyFile == "")) {
		return fmt.Errorf("非本机 API 监听地址必须配置 TLS 证书和密钥")
	}
	if !c.AdminSecureCookies {
		if origin.Scheme != "http" || !isLoopback(origin.Hostname()) || !isLoopback(host) {
			return fmt.Errorf("HTTP 管理端仅可使用本机回环地址，其他环境必须使用 HTTPS")
		}
	}
	return nil
}

func isLoopback(host string) bool {
	return host == "localhost" || net.ParseIP(host).IsLoopback()
}

func (c *Config) AdminCookieName() string {
	if c.AdminSecureCookies {
		return "__Host-drama_admin"
	}
	return "drama_admin_dev"
}
