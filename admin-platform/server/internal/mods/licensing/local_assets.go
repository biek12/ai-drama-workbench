package licensing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	localAssetBackend = "local"
	localTransferPath = "/api/v1/file-transfer"
	maxLocalAssetSize = 2 << 30
)

var errLocalFileMismatch = errors.New("file size or SHA-256 does not match the grant")

type localAssets struct {
	dir     string
	baseURL string
	secret  connectionSecrets
}

func (s *Service) ConfigureLocalAssets(dir, baseURL, staticDir string, useDefault bool) error {
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(absDir, 0700); err != nil {
		return fmt.Errorf("initialize local file storage: %w", err)
	}
	absDir, err = filepath.EvalSymlinks(absDir)
	if err != nil {
		return err
	}
	if staticDir != "" {
		publicDir, err := filepath.Abs(staticDir)
		if err != nil {
			return err
		}
		if resolved, err := filepath.EvalSymlinks(publicDir); err == nil {
			publicDir = resolved
		}
		if rel, err := filepath.Rel(publicDir, absDir); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return errors.New("local file storage directory must be outside the public static directory")
		}
	}
	s.files.local = &localAssets{dir: absDir, baseURL: baseURL, secret: s.mac("local-file-transfer", "v1")}
	s.files.localDefault = useDefault
	return nil
}

type localTransfer struct {
	Key         string `json:"k"`
	SHA256      string `json:"h"`
	Size        int64  `json:"s"`
	ContentType string `json:"t,omitempty"`
	Name        string `json:"n,omitempty"`
	Expires     int64  `json:"e"`
}

func (a *localAssets) transferURL(method string, transfer localTransfer) (string, error) {
	token, err := a.secret.sealConnection("local-file-transfer", method, transfer)
	if err != nil {
		return "", err
	}
	return a.baseURL + localTransferPath + "?token=" + encoding.EncodeToString(token), nil
}

func (a *localAssets) upload(_ context.Context, file CloudAsset) (gin.H, error) {
	now := time.Now().UTC()
	expires := now.Add(5 * time.Minute)
	if file.ExpiresAt.Before(expires) {
		expires = file.ExpiresAt
	}
	expires = expires.Truncate(time.Second)
	if !now.Before(expires) {
		return nil, errConflict
	}
	link, err := a.transferURL(http.MethodPut, localTransfer{Key: file.storageKey(), SHA256: file.SHA256,
		Size: file.SizeBytes, Expires: expires.Unix()})
	if err != nil {
		return nil, errAssetStorage
	}
	return gin.H{"method": http.MethodPut, "url": link, "headers": http.Header{"Content-Type": {file.ContentType}},
		"expires_at": expires, "size_bytes": file.SizeBytes}, nil
}

func (a *localAssets) download(_ context.Context, file CloudAsset, ttl time.Duration) (string, error) {
	if !validSHA(file.StorageVersion) || file.StorageVersion != file.SHA256 {
		return "", errAssetStorage
	}
	return a.transferURL(http.MethodGet, localTransfer{Key: file.storageKey(), SHA256: file.StorageVersion,
		Size: file.SizeBytes, Name: file.Name, ContentType: file.ContentType, Expires: time.Now().Add(ttl).Unix()})
}

func localObjectPath(key, version string) string {
	// Hash the logical key so case-sensitive object names stay distinct on Windows.
	return filepath.Join("objects", hash(key), version)
}

func (a *localAssets) open(key, version string) (*os.File, error) {
	if key == "" || !validSHA(version) {
		return nil, errAssetStorage
	}
	root, err := os.OpenRoot(a.dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	file, err := root.Open(localObjectPath(key, version))
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		file.Close()
		return nil, errAssetStorage
	}
	return file, nil
}

func (a *localAssets) read(_ context.Context, key, version string) (io.ReadCloser, error) {
	return a.open(key, version)
}

func (a *localAssets) verify(ctx context.Context, key, version, sha string, size int64) (string, bool, error) {
	if version == "" {
		version = sha
	}
	if version != sha || size <= 0 || size > maxLocalAssetSize {
		return version, false, nil
	}
	file, err := a.open(key, version)
	if err != nil {
		return "", false, err
	}
	defer file.Close()
	digest := sha256.New()
	count, err := io.Copy(digest, io.LimitReader(contextFileReader{ctx, file}, size+1))
	return version, count == size && hex.EncodeToString(digest.Sum(nil)) == sha, err
}

func (a *localAssets) write(ctx context.Context, file CloudAsset, source io.Reader) error {
	if !validSHA(file.SHA256) || file.SizeBytes <= 0 || file.SizeBytes > maxLocalAssetSize {
		return errLocalFileMismatch
	}
	root, err := os.OpenRoot(a.dir)
	if err != nil {
		return err
	}
	defer root.Close()
	tempName := ".upload-" + newID()
	temp, err := root.OpenFile(tempName, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(tempName)
	defer temp.Close()
	digest := sha256.New()
	count, err := io.Copy(io.MultiWriter(temp, digest), io.LimitReader(contextFileReader{ctx, source}, file.SizeBytes+1))
	if err != nil {
		return err
	}
	if count != file.SizeBytes || hex.EncodeToString(digest.Sum(nil)) != file.SHA256 {
		return errLocalFileMismatch
	}
	if err := temp.Sync(); err != nil {
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	object := localObjectPath(file.storageKey(), file.SHA256)
	if err := root.MkdirAll(filepath.Dir(object), 0700); err != nil {
		return err
	}
	// Publish a complete version once. Retries cannot replace a version already in use.
	if err := root.Link(tempName, object); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	return nil
}

func (a *localAssets) registerTransfer(router *gin.Engine, adminOrigin string) {
	transfer := func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Header("Referrer-Policy", "no-referrer")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Content-Security-Policy", "sandbox; default-src 'none'")
		c.Header("Vary", "Origin")
		if origin := c.GetHeader("Origin"); origin != "" {
			if origin != adminOrigin && origin != a.baseURL {
				c.Status(http.StatusForbidden)
				return
			}
			c.Header("Access-Control-Allow-Origin", origin)
		}
		if c.Request.Method == http.MethodOptions {
			c.Header("Access-Control-Allow-Methods", "PUT, GET")
			c.Header("Access-Control-Allow-Headers", "Content-Type")
			c.Status(http.StatusNoContent)
			return
		}

		query, err := url.ParseQuery(c.Request.URL.RawQuery)
		if err != nil || len(query) != 1 || len(query["token"]) != 1 || len(query.Get("token")) > 4096 {
			c.Status(http.StatusForbidden)
			return
		}
		raw, err := encoding.Strict().DecodeString(query.Get("token"))
		var grant localTransfer
		if err != nil || a.secret.openConnection("local-file-transfer", c.Request.Method, raw, &grant) != nil ||
			grant.Expires <= time.Now().Unix() || grant.Key == "" || !validSHA(grant.SHA256) || grant.Size <= 0 || grant.Size > maxLocalAssetSize {
			c.Status(http.StatusForbidden)
			return
		}

		// Valid file transfers can outlast the default JSON API timeout.
		controller := http.NewResponseController(c.Writer)
		deadline := time.Now().Add(15 * time.Minute)
		_ = controller.SetWriteDeadline(deadline)
		if c.Request.Method == http.MethodPut {
			_ = controller.SetReadDeadline(deadline)
			a.receive(c, grant)
			return
		}
		a.serve(c, grant)
	}
	router.GET(localTransferPath, transfer)
	router.PUT(localTransferPath, transfer)
	router.OPTIONS(localTransferPath, transfer)
}

func (a *localAssets) receive(c *gin.Context, grant localTransfer) {
	if c.Request.ContentLength >= 0 && c.Request.ContentLength != grant.Size {
		c.Status(http.StatusBadRequest)
		return
	}
	file := CloudAsset{ObjectKey: grant.Key, SHA256: grant.SHA256, SizeBytes: grant.Size}
	switch err := a.write(c.Request.Context(), file, c.Request.Body); {
	case err == nil:
		c.Status(http.StatusNoContent)
	case errors.Is(err, errLocalFileMismatch):
		c.Status(http.StatusBadRequest)
	default:
		c.Status(http.StatusServiceUnavailable)
	}
}

func (a *localAssets) serve(c *gin.Context, grant localTransfer) {
	file, err := a.open(grant.Key, grant.SHA256)
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || info.Size() != grant.Size {
		c.Status(http.StatusServiceUnavailable)
		return
	}
	contentType := grant.ContentType
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	c.Header("Content-Type", contentType)
	if grant.Name != "" {
		c.Header("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": grant.Name}))
	}
	http.ServeContent(c.Writer, c.Request, "", time.Time{}, file)
}
