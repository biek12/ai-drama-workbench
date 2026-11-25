package config

import (
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// LoadRuntimeStorage applies per-machine service settings after loading TOML.
func (c *Config) LoadRuntimeStorage() error {
	if err := c.loadLocalAssets(); err != nil {
		return err
	}
	if dsn := os.Getenv("GINADMIN_POSTGRES_DSN"); dsn != "" {
		parsed, err := url.Parse(dsn)
		if err != nil || (parsed.Scheme != "postgres" && parsed.Scheme != "postgresql") ||
			parsed.Hostname() == "" || parsed.Path == "" || parsed.Path == "/" {
			return fmt.Errorf("GINADMIN_POSTGRES_DSN must be a PostgreSQL connection URI")
		}
		c.Storage.DB.Type = "postgres"
		c.Storage.DB.DSN = dsn
		c.Storage.DB.MaxOpenConns = 8
		c.Storage.DB.MaxIdleConns = 3
		if c.Storage.DB.TablePrefix == "" {
			c.Storage.DB.TablePrefix = "ga_"
		}
		for _, hook := range c.Logger.Hooks {
			if hook == nil || hook.Type != "gorm" || !hook.Enable {
				continue
			}
			if hook.Options == nil {
				hook.Options = make(map[string]string)
			}
			hook.Options["DBType"] = "postgres"
			hook.Options["DSN"] = dsn
		}
	}

	addr := strings.TrimSpace(os.Getenv("GINADMIN_REDIS_ADDR"))
	db := strings.TrimSpace(os.Getenv("GINADMIN_REDIS_DB"))
	user := os.Getenv("GINADMIN_REDIS_USERNAME")
	password := os.Getenv("GINADMIN_REDIS_PASSWORD")
	if addr == "" && db == "" && user == "" && password == "" {
		return nil
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil || host == "" || port == "" {
		return fmt.Errorf("GINADMIN_REDIS_ADDR must be host:port")
	}
	index, err := strconv.Atoi(db)
	if err != nil || index < 0 {
		return fmt.Errorf("GINADMIN_REDIS_DB must specify the selected nonnegative database number")
	}

	c.Storage.Cache.Type = "redis"
	c.Storage.Cache.Redis.Addr, c.Storage.Cache.Redis.DB = addr, index
	c.Storage.Cache.Redis.Username, c.Storage.Cache.Redis.Password = user, password
	c.Middleware.Auth.Store.Type = "redis"
	c.Middleware.Auth.Store.Redis.Addr, c.Middleware.Auth.Store.Redis.DB = addr, index
	c.Middleware.Auth.Store.Redis.Username, c.Middleware.Auth.Store.Redis.Password = user, password
	c.Middleware.RateLimiter.Store.Type = "redis"
	c.Middleware.RateLimiter.Store.Redis.Addr, c.Middleware.RateLimiter.Store.Redis.DB = addr, index
	c.Middleware.RateLimiter.Store.Redis.Username, c.Middleware.RateLimiter.Store.Redis.Password = user, password
	return nil
}

func (c *Config) loadLocalAssets() error {
	assets := &c.Storage.LocalAssets
	mode := strings.TrimSpace(os.Getenv("GINADMIN_ASSET_STORAGE"))
	if mode != "" && mode != "oss" && mode != "local" {
		return fmt.Errorf("GINADMIN_ASSET_STORAGE must be local or oss")
	}
	assets.UseDefault = mode == "local"
	assets.Dir = strings.TrimSpace(os.Getenv("GINADMIN_LOCAL_ASSET_DIR"))
	if assets.Dir == "" {
		if !assets.UseDefault {
			return nil
		}
		assets.Dir = "data/local-assets"
	}

	base := strings.TrimSpace(os.Getenv("GINADMIN_LOCAL_ASSET_BASE_URL"))
	if base == "" {
		host, port, err := net.SplitHostPort(c.General.HTTP.Addr)
		if err != nil || !isLoopback(host) {
			return fmt.Errorf("GINADMIN_LOCAL_ASSET_BASE_URL is required for a non-loopback listener")
		}
		scheme := "http"
		if c.General.HTTP.CertFile != "" && c.General.HTTP.KeyFile != "" {
			scheme = "https"
		}
		base = scheme + "://" + net.JoinHostPort(host, port)
	}
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" ||
		(u.Path != "" && u.EscapedPath() != "/") || (u.Scheme != "https" && !(u.Scheme == "http" && isLoopback(u.Hostname()))) {
		return fmt.Errorf("GINADMIN_LOCAL_ASSET_BASE_URL must be an HTTPS origin or a loopback HTTP origin")
	}
	u.Path = ""
	assets.BaseURL = u.String()
	return nil
}
