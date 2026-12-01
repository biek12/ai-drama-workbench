package licensing

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/credentials"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type AssetStorageProfile struct {
	ID          string     `gorm:"type:uuid;primaryKey" json:"storage_profile_id"`
	Name        string     `gorm:"size:80" json:"name"`
	Region      string     `gorm:"size:50" json:"region"`
	Bucket      string     `gorm:"size:63" json:"bucket"`
	Endpoint    string     `gorm:"size:500" json:"endpoint,omitempty"`
	PathStyle   bool       `json:"path_style"`
	State       string     `gorm:"size:16;index" json:"state"`
	CheckState  string     `gorm:"size:50" json:"check_state"`
	CheckedAt   *time.Time `json:"checked_at"`
	Credentials []byte     `json:"-"`
	Revision    int        `json:"revision"`
	CreatedAt   time.Time  `gorm:"index" json:"created_at"`
}

type AssetStorageDefault struct {
	ID        string  `gorm:"primaryKey;size:15"`
	ProfileID *string `gorm:"type:uuid"`
	Online    bool
}

const storageDefaultID = "default"

type storageCredentials struct {
	AccessKey string `json:"access_key"`
	SecretKey string `json:"secret_key"`
}

type storageInput struct {
	stateInput
	Name      string `json:"name"`
	Region    string `json:"region"`
	Bucket    string `json:"bucket"`
	Endpoint  string `json:"endpoint"`
	PathStyle bool   `json:"path_style"`
	storageCredentials
}

var storageBucketName = regexp.MustCompile("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")
var storageRegionName = regexp.MustCompile("^[a-z0-9-]{1,50}$")

func (f *fileService) initialize(tx *gorm.DB) error {
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&AssetStorageDefault{ID: storageDefaultID}).Error
}

func (f *fileService) defaultStorage(tx *gorm.DB) (*string, error) {
	if f.localDefault {
		return nil, nil
	}
	return f.defaultObjectStorage(tx)
}

// defaultObjectStorage bypasses the local development override for inputs that a cloud vendor must fetch.
func (f *fileService) defaultObjectStorage(tx *gorm.DB) (*string, error) {
	var selected AssetStorageDefault
	if err := tx.Where("id = ?", storageDefaultID).Take(&selected).Error; err != nil {
		return nil, err
	}
	if selected.ProfileID == nil && (selected.Online || f.legacy == nil) {
		return nil, errAssetStorage
	}
	return selected.ProfileID, nil
}

func (f *fileService) managedStorage(profile AssetStorageProfile) (*privateAssets, error) {
	var credentialsValue storageCredentials
	if err := f.secrets.openConnection("file-storage", profile.ID, profile.Credentials, &credentialsValue); err != nil {
		return nil, errAssetStorage
	}
	cfg := aws.NewConfig().WithRegion(profile.Region).WithHTTPClient(f.http).WithMaxRetries(0).
		WithCredentials(credentials.NewStaticCredentials(credentialsValue.AccessKey, credentialsValue.SecretKey, ""))
	if profile.Endpoint != "" {
		cfg.WithEndpoint(profile.Endpoint)
	}
	cfg.WithS3ForcePathStyle(profile.PathStyle)
	sess, err := session.NewSession(cfg)
	if err != nil {
		return nil, errAssetStorage
	}
	return &privateAssets{client: s3.New(sess), bucket: profile.Bucket, profile: &profile}, nil
}

func (f *fileService) storageFor(tx *gorm.DB, file CloudAsset) (assetStore, error) {
	switch file.StorageBackend {
	case localAssetBackend:
		if f.local == nil {
			return nil, errAssetStorage
		}
		return f.local, nil
	case "":
		return f.s3Storage(tx, file.StorageProfileID)
	default:
		return nil, errAssetStorage
	}
}

func (f *fileService) s3Storage(tx *gorm.DB, profileID *string) (*privateAssets, error) {
	if profileID == nil {
		if f.legacy == nil {
			return nil, errAssetStorage
		}
		return f.legacy, nil
	}
	var profile AssetStorageProfile
	if err := tx.Where("id = ?", *profileID).Take(&profile).Error; err != nil {
		return nil, errAssetStorage
	}
	return f.managedStorage(profile)
}

func (f *fileService) probeManagedStorage(ctx context.Context, profile AssetStorageProfile) string {
	store, err := f.managedStorage(profile)
	if err != nil {
		return "configuration_invalid"
	}
	ctx, cancel := context.WithTimeout(ctx, 9*time.Second)
	defer cancel()
	versioning, err := store.client.GetBucketVersioningWithContext(ctx, &s3.GetBucketVersioningInput{Bucket: &store.bucket})
	if err != nil {
		return "storage_unreachable"
	}
	if aws.StringValue(versioning.Status) != s3.BucketVersioningStatusEnabled {
		return "storage_versioning_required"
	}
	const content = "drama-storage-verification"
	key := "production/probe/" + newID()
	digest := hash(content)
	checksum := checksumHeader(digest)
	uploaded, err := store.client.PutObjectWithContext(ctx, &s3.PutObjectInput{
		Bucket: &store.bucket, Key: &key, Body: bytes.NewReader([]byte(content)), ChecksumSHA256: &checksum, ContentType: aws.String("application/octet-stream"),
	})
	if err != nil {
		return "storage_write_failed"
	}
	if versionID := aws.StringValue(uploaded.VersionId); versionID != "" && versionID != "null" {
		defer func() {
			clean, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
			defer cancel()
			_, _ = store.client.DeleteObjectWithContext(clean, &s3.DeleteObjectInput{Bucket: &store.bucket, Key: &key, VersionId: &versionID})
		}()
	}
	version, verified, err := store.verify(ctx, key, "", digest, int64(len(content)))
	if err != nil || !verified {
		return "storage_checksum_failed"
	}
	signed, err := store.download(ctx, CloudAsset{ObjectKey: key, StorageVersion: version}, time.Minute)
	if err != nil {
		return "storage_read_failed"
	}
	signedRequest, err := http.NewRequestWithContext(ctx, http.MethodGet, signed, nil)
	if err != nil {
		return "storage_read_failed"
	}
	reply, err := f.http.Do(signedRequest)
	if err != nil {
		return "storage_read_failed"
	}
	value, readErr := io.ReadAll(io.LimitReader(reply.Body, int64(len(content)+1)))
	reply.Body.Close()
	if reply.StatusCode != http.StatusOK || readErr != nil || string(value) != content {
		return "storage_read_failed"
	}
	u, err := url.Parse(signed)
	if err != nil {
		return "storage_read_failed"
	}
	u.RawQuery = ""
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "storage_read_failed"
	}
	reply, err = f.http.Do(req)
	if err != nil {
		return "storage_read_failed"
	}
	reply.Body.Close()
	if reply.StatusCode != 403 && reply.StatusCode != 404 {
		return "storage_private_required"
	}
	return "healthy"
}

func (f *fileService) applyStorageEdit(profile *AssetStorageProfile, input storageInput) error {
	input.Name, input.Region, input.Bucket, input.Endpoint = strings.TrimSpace(input.Name), strings.TrimSpace(input.Region), strings.TrimSpace(input.Bucket), strings.TrimSpace(input.Endpoint)
	if !boundedText(input.Name, 80) || !storageRegionName.MatchString(input.Region) || !storageBucketName.MatchString(input.Bucket) || strings.Contains(input.Bucket, "..") {
		return bad("请填写名称、有效的区域及存储桶名称")
	}
	if input.Endpoint != "" {
		u, ok := connectionURL(input.Endpoint)
		if !ok || (u.Path != "" && u.Path != "/") {
			return bad("请填写 S3 的公网 HTTPS 节点根地址")
		}
		input.Endpoint = strings.TrimSuffix(u.String(), "/")
	}
	if len(profile.Credentials) == 0 || input.AccessKey != "" || input.SecretKey != "" {
		if !validConnectionCredential(input.AccessKey, 250) || !validConnectionCredential(input.SecretKey, 500) {
			return bad("请同时填写访问密钥 ID 与私密访问密钥")
		}
		var err error
		profile.Credentials, err = f.secrets.sealConnection("file-storage", profile.ID, input.storageCredentials)
		if err != nil {
			return err
		}
	} else if input.Endpoint != profile.Endpoint || input.Bucket != profile.Bucket || input.Region != profile.Region {
		return bad("变更存储地址、存储桶或区域时请重新填写访问凭证")
	}
	profile.Name, profile.Region, profile.Bucket, profile.Endpoint, profile.PathStyle = input.Name, input.Region, input.Bucket, input.Endpoint, input.PathStyle
	profile.CheckState, profile.CheckedAt = "unchecked", nil
	return nil
}

func (s *Service) changeStorage(c *gin.Context) {
	adminMutation(s, c, "storage", func(tx *gorm.DB, actor string, input storageInput) (AssetStorageProfile, error) {
		var item AssetStorageProfile
		reason := strings.TrimSpace(input.Reason)
		if reason != "" && !validReason(reason) {
			return item, bad("操作原因最多 500 字")
		}
		var selected AssetStorageDefault
		if err := lock(tx).Where("id = ?", storageDefaultID).Take(&selected).Error; err != nil {
			return item, err
		}
		action := input.Action
		if c.Param("id") == "" {
			item = AssetStorageProfile{ID: newID(), State: "draft"}
			action = "create"
		} else {
			var err error
			item, err = findRecord[AssetStorageProfile](lock(tx), c)
			if err != nil {
				return item, err
			}
			if item.Revision != input.Revision {
				return item, errConflict
			}
		}
		before := item.State
		switch action {
		case "create", "edit":
			if item.State != "draft" {
				return item, errConflict
			}
			if err := s.files.applyStorageEdit(&item, input); err != nil {
				return item, err
			}
		case "test":
			now := time.Now().UTC()
			item.CheckState, item.CheckedAt = s.files.probeManagedStorage(c.Request.Context(), item), &now
		case "rotate":
			if item.State == "draft" {
				return item, errConflict
			}
			if !validConnectionCredential(input.AccessKey, 250) || !validConnectionCredential(input.SecretKey, 500) {
				return item, bad("请填写新的访问密钥 ID 与私密访问密钥")
			}
			var err error
			item.Credentials, err = s.files.secrets.sealConnection("file-storage", item.ID, input.storageCredentials)
			if err != nil {
				return item, err
			}
			now := time.Now().UTC()
			item.CheckState, item.CheckedAt = s.files.probeManagedStorage(c.Request.Context(), item), &now
			if item.CheckState != "healthy" {
				return item, &fault{409, "STORAGE_ROTATION_FAILED", "新凭证未通过验证，原连接继续使用"}
			}
		case "activate":
			if item.CheckState != "healthy" {
				return item, &fault{409, "STORAGE_TEST_REQUIRED", "请先通过当前配置的连接与私有桶校验"}
			}
			if selected.ProfileID != nil && *selected.ProfileID != item.ID {
				if err := tx.Model(&AssetStorageProfile{}).Where("id = ?", *selected.ProfileID).
					Updates(map[string]any{"state": "historical", "revision": gorm.Expr("revision + 1")}).Error; err != nil {
					return item, err
				}
			}
			item.State = "default"
			if err := tx.Model(&selected).Updates(map[string]any{"profile_id": item.ID, "online": true}).Error; err != nil {
				return item, err
			}
		case "pause":
			if selected.ProfileID == nil || *selected.ProfileID != item.ID {
				return item, errConflict
			}
			if err := tx.Model(&selected).Update("profile_id", nil).Error; err != nil {
				return item, err
			}
			item.State = "historical"
		default:
			return item, bad("存储操作无效")
		}
		item.Revision++
		if err := tx.Save(&item).Error; err != nil {
			return item, err
		}
		after := item.State
		if action == "test" || action == "rotate" {
			after = item.CheckState
		}
		return item, s.audit(c, tx, item.ID, actor, action+"_storage", reason, before, after)
	})
}

func (s *Service) adminFileDownload(c *gin.Context) {
	actor := util.FromUserID(c.Request.Context())
	var input stateInput
	if !body(c, &input) {
		return
	}
	reason := strings.TrimSpace(input.Reason)
	if !validReason(reason) {
		fail(c, bad("请填写下载用途"))
		return
	}
	var grant gin.H
	err := s.tx(c, func(tx *gorm.DB) error {
		file, err := findRecord[CloudAsset](tx, c)
		if err != nil {
			return err
		}
		if file.Name == "" {
			file.Name = file.ID
		}
		grant, err = s.files.fileDownloadGrant(tx, c.Request.Context(), file)
		if err != nil {
			return err
		}
		return s.audit(c, tx, file.ID, actor, "download_managed_file", reason, "ready", "granted")
	})
	complete(c, grant, err)
}

type adminFileInput struct {
	Name      string `json:"name"`
	SizeBytes int64  `json:"size_bytes"`
	SHA256    string `json:"sha256"`
	Reason    string `json:"reason"`
}

func (s *Service) adminFileCreate(c *gin.Context) {
	adminMutation(s, c, "admin_create_file", func(tx *gorm.DB, actor string, input adminFileInput) (CloudAsset, error) {
		name := strings.TrimSpace(input.Name)
		reason := strings.TrimSpace(input.Reason)
		if !boundedText(name, 180) || strings.ContainsAny(name, "/\\\r\n\x00") || (reason != "" && !validReason(reason)) ||
			input.SizeBytes <= 0 || input.SizeBytes > 2<<30 || !validSHA(input.SHA256) {
			return CloudAsset{}, bad("请检查文件名、大小和校验和，单次上传上限为 2 GiB")
		}
		item, err := s.files.register(tx, CloudAsset{Name: name, CreatedBy: actor, Purpose: "manual", ContentType: "application/octet-stream",
			SizeBytes: input.SizeBytes, SHA256: input.SHA256})
		if err != nil {
			return item, err
		}
		return item, s.audit(c, tx, item.ID, actor, "create_managed_file", reason, "", "pending")
	})
}

func (s *Service) adminFileTransfer(c *gin.Context) {
	db := s.db.WithContext(c.Request.Context())
	actor := util.FromUserID(c.Request.Context())
	item, err := findRecord[CloudAsset](db.Where("purpose = ? AND created_by = ?", "manual", actor), c)
	if err != nil {
		fail(c, err)
		return
	}
	grant, err := s.files.uploadGrant(db, c.Request.Context(), item)
	complete(c, grant, err)
}

func (s *Service) adminFileComplete(c *gin.Context) {
	type input struct {
		SHA256 string `json:"sha256"`
	}
	adminMutation(s, c, "admin_complete_file", func(tx *gorm.DB, actor string, input input) (CloudAsset, error) {
		item, err := findRecord[CloudAsset](lock(tx).Where("purpose = ? AND created_by = ?", "manual", actor), c)
		if err != nil {
			return item, err
		}
		if input.SHA256 != item.SHA256 {
			return item, errConflict
		}
		if item.State == "ready" {
			return item, nil
		}
		if item.State != "pending" || !time.Now().Before(item.ExpiresAt) {
			return item, errConflict
		}
		if err := s.files.finishFileUpload(tx, c.Request.Context(), &item); err != nil {
			return item, err
		}
		return item, s.audit(c, tx, item.ID, actor, "complete_managed_file", "", "pending", "ready")
	})
}
