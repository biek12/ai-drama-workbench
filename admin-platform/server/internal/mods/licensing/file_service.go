package licensing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// fileService centralizes registration, transfer grants and integrity checks.
// Callers authorize the action and scope the file query before requesting a transfer.
type fileService struct {
	legacy       *privateAssets
	local        *localAssets
	localDefault bool
	http         *http.Client
	secrets      connectionSecrets
}

type assetStore interface {
	upload(context.Context, CloudAsset) (gin.H, error)
	download(context.Context, CloudAsset, time.Duration) (string, error)
	verify(ctx context.Context, key, version, sha string, size int64) (string, bool, error)
	read(ctx context.Context, key, version string) (io.ReadCloser, error)
	write(context.Context, CloudAsset, io.Reader) error
}

func (f *fileService) register(tx *gorm.DB, file CloudAsset) (CloudAsset, error) {
	profileID, err := f.defaultStorage(tx)
	if err != nil {
		return file, err
	}
	file.StorageProfileID = profileID
	if f.localDefault {
		file.StorageBackend = localAssetBackend
	}
	return createFileRecord(tx, file)
}

func createFileRecord(tx *gorm.DB, file CloudAsset) (CloudAsset, error) {
	file.ID = newID()
	if file.State == "" {
		file.State = "pending"
		file.ExpiresAt = time.Now().UTC().Add(time.Hour)
	}
	err := tx.Create(&file).Error
	return file, err
}

func (f *fileService) readyInputs(tx *gorm.DB, taskID, licenseID string, ids []string) ([]CloudAsset, error) {
	if len(ids) > 30 {
		return nil, bad("单个作业最多关联 30 个输入文件")
	}
	files := make([]CloudAsset, 0, len(ids))
	for _, id := range ids {
		if !validID(id) {
			return nil, bad("素材编号无效")
		}
	}
	if len(ids) == 0 {
		return files, nil
	}
	err := tx.Where("task_id = ? AND license_id = ? AND state = ? AND id IN ?", taskID, licenseID, "ready", ids).Find(&files).Error
	if err != nil {
		return nil, err
	}
	if len(files) != len(ids) {
		return nil, bad("素材尚未完成校验、重复或不属于当前任务")
	}
	return files, nil
}

func (f *fileService) get(tx *gorm.DB, id string) (CloudAsset, error) {
	var file CloudAsset
	if !validID(id) {
		return file, errNotFound
	}
	err := tx.Where("id = ?", id).Take(&file).Error
	return file, err
}

func (f *fileService) uploadGrant(tx *gorm.DB, ctx context.Context, file CloudAsset) (gin.H, error) {
	if file.State != "pending" || !time.Now().Before(file.ExpiresAt) {
		return nil, errConflict
	}
	store, err := f.storageFor(tx, file)
	if err != nil {
		return nil, err
	}
	return store.upload(ctx, file)
}

func (f *fileService) signedRead(tx *gorm.DB, ctx context.Context, file CloudAsset, ttl time.Duration) (string, error) {
	if file.State != "ready" || file.StorageVersion == "" {
		return "", errNotFound
	}
	store, err := f.storageFor(tx, file)
	if err != nil {
		return "", err
	}
	link, err := store.download(ctx, file, ttl)
	if err != nil {
		return "", errAssetStorage
	}
	return link, nil
}

func (f *fileService) resultStorage(tx *gorm.DB, id *string, taskID string) (assetStore, error) {
	if id == nil {
		return f.storageFor(tx, CloudAsset{})
	}
	file, err := f.get(tx.Where("task_id = ? AND purpose = ?", taskID, "ai_result"), *id)
	if err != nil {
		return nil, err
	}
	return f.storageFor(tx, file)
}

func (f *fileService) releaseFile(tx *gorm.DB, id, sha string, size int64) (CloudAsset, error) {
	var item CloudAsset
	if !validID(id) {
		return item, bad("请选择有效的安装包文件")
	}
	err := tx.Where("id = ? AND purpose = ? AND state = ?", id, "manual", "ready").Take(&item).Error
	if err != nil {
		return item, err
	}
	if item.SHA256 != sha || item.SizeBytes != size {
		return item, bad("安装包文件与签名清单中的摘要或大小不符")
	}
	return item, nil
}

func (f *fileService) verifyReleaseObject(tx *gorm.DB, ctx context.Context, id, sha string, size int64) error {
	file, err := f.releaseFile(tx, id, sha, size)
	if err != nil {
		return err
	}
	store, err := f.storageFor(tx, file)
	if err != nil {
		return err
	}
	if file.StorageVersion == "" {
		return errAssetStorage
	}
	_, matches, err := store.verify(ctx, file.storageKey(), file.StorageVersion, sha, size)
	if err != nil {
		return errAssetStorage
	}
	if !matches {
		return bad("安装包存储对象与签名清单不一致")
	}
	return nil
}

func (f *fileService) verifyResult(tx *gorm.DB, ctx context.Context, id *string, taskID, attemptID, ref, sha string, size int64) (string, bool, error) {
	store, err := f.resultStorage(tx, id, taskID)
	if err != nil {
		return "", false, err
	}
	return store.verify(ctx, outputObject(attemptID, ref), "", sha, size)
}

func (f *fileService) resultUploadGrant(tx *gorm.DB, ctx context.Context, id *string, taskID, attemptID, ref, sha string, size int64) (gin.H, error) {
	store, err := f.resultStorage(tx, id, taskID)
	if err != nil {
		return nil, err
	}
	return store.upload(ctx, CloudAsset{ObjectKey: outputObject(attemptID, ref), ContentType: "application/octet-stream", SHA256: sha,
		SizeBytes: size, ExpiresAt: time.Now().UTC().Add(5 * time.Minute)})
}

func (f *fileService) finishResult(tx *gorm.DB, id, attemptID, ref, version, sha string, size int64) error {
	result := tx.Model(&CloudAsset{}).Where("id = ? AND state = ?", id, "reserved").
		Updates(map[string]any{"state": "ready", "object_key": outputObject(attemptID, ref), "sha256": sha, "size_bytes": size,
			"storage_version": version, "content_type": "application/octet-stream"})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return errConflict
	}
	return nil
}

func (f *fileService) cancelResult(tx *gorm.DB, id *string) error {
	if id == nil {
		return nil
	}
	return tx.Model(&CloudAsset{}).Where("id = ? AND state = ?", *id, "reserved").Update("state", "canceled").Error
}

func (f *fileService) health(tx *gorm.DB, ctx context.Context) (string, string) {
	if f.localDefault {
		root, err := os.OpenRoot(f.local.dir)
		if err != nil {
			return "unavailable", "本地文件存储"
		}
		root.Close()
		return "healthy", "本地文件存储"
	}
	id, err := f.defaultStorage(tx)
	if err == errAssetStorage {
		return "not_configured", ""
	}
	if err != nil {
		return "unavailable", ""
	}
	store, err := f.s3Storage(tx, id)
	if err != nil {
		return "unavailable", ""
	}
	name := ""
	if store.profile != nil {
		name = store.profile.Name
	}
	if err := store.check(ctx); err != nil {
		return "unavailable", name
	}
	return "healthy", name
}

// verifyLocal checks the pre-existing installation-package distribution directory.
func (f *fileService) verifyLocal(ctx context.Context, dir, name, sha string, size int64) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return &fault{503, "RELEASE_STORAGE_UNAVAILABLE", "无法访问发布目录"}
	}
	defer root.Close()
	file, err := root.Open(name)
	if err != nil {
		return bad("发布目录中未找到指定安装包")
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil || !stat.Mode().IsRegular() || stat.Size() != size {
		return bad("安装包大小或类型与清单不符")
	}
	digest := sha256.New()
	written, err := io.Copy(digest, io.LimitReader(contextFileReader{ctx, file}, size+1))
	if err != nil {
		return err
	}
	if written != size || hex.EncodeToString(digest.Sum(nil)) != sha {
		return bad("安装包摘要与签名清单不符")
	}
	return nil
}

func (f *fileService) legacyReleaseURL(name string) (string, error) {
	u, err := url.Parse(os.Getenv("GINADMIN_RELEASE_BASE_URL"))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", &fault{503, "DISTRIBUTION_UNAVAILABLE", "版本分发服务暂不可用"}
	}
	return u.JoinPath(name).String(), nil
}

type contextFileReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextFileReader) Read(buffer []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(buffer)
}
