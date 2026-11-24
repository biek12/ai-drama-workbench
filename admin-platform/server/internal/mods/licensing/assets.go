package licensing

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"mime"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type CloudAsset struct {
	ID               string    `gorm:"type:uuid;primaryKey" json:"asset_id"`
	LicenseID        *string   `gorm:"type:uuid;index" json:"-"`
	TaskID           *string   `gorm:"type:uuid;index" json:"task_id,omitempty"`
	Name             string    `gorm:"size:180" json:"name,omitempty"`
	CreatedBy        string    `gorm:"size:64" json:"created_by,omitempty"`
	Purpose          string    `gorm:"size:32" json:"purpose"`
	ContentType      string    `gorm:"size:80" json:"content_type"`
	SizeBytes        int64     `json:"size_bytes"`
	SHA256           string    `gorm:"size:64" json:"sha256"`
	StorageVersion   string    `json:"-"`
	StorageProfileID *string   `gorm:"type:uuid;index" json:"storage_profile_id,omitempty"`
	ObjectKey        string    `gorm:"size:250" json:"-"`
	State            string    `gorm:"size:16;index" json:"state"`
	ExpiresAt        time.Time `json:"expires_at"`
	CreatedAt        time.Time `json:"created_at"`
}

type privateAssets struct {
	client  *s3.S3
	bucket  string
	profile *AssetStorageProfile
}

func configuredAssets() *privateAssets {
	bucket := strings.TrimSpace(os.Getenv("GINADMIN_ASSET_BUCKET"))
	region := strings.TrimSpace(os.Getenv("GINADMIN_ASSET_REGION"))
	if bucket == "" || region == "" {
		return nil
	}
	cfg := aws.NewConfig().WithRegion(region).WithHTTPClient(&http.Client{Timeout: 5 * time.Second})
	sess, err := session.NewSession(cfg)
	if err != nil {
		return nil
	}
	return &privateAssets{client: s3.New(sess), bucket: bucket}
}

var errAssetStorage = &fault{503, "STORAGE_UNAVAILABLE", "私有素材存储暂不可用"}

func checksumHeader(sha string) string {
	digest, _ := hex.DecodeString(sha)
	return base64.StdEncoding.EncodeToString(digest)
}

func (a *privateAssets) verify(ctx context.Context, key, sha string, size int64) (string, bool, error) {
	if a == nil {
		return "", false, errAssetStorage
	}
	result, err := a.client.HeadObjectWithContext(ctx, &s3.HeadObjectInput{
		Bucket: &a.bucket, Key: &key, ChecksumMode: aws.String(s3.ChecksumModeEnabled),
	})
	if err != nil {
		return "", false, err
	}
	version := aws.StringValue(result.VersionId)
	if version == "" || version == "null" {
		return "", false, errAssetStorage
	}
	return version, aws.Int64Value(result.ContentLength) == size && aws.StringValue(result.ChecksumSHA256) == checksumHeader(sha), nil
}

func (a *privateAssets) download(ctx context.Context, key, version string, ttl time.Duration, attachment string) (string, error) {
	if a == nil || version == "" {
		return "", errAssetStorage
	}
	input := &s3.GetObjectInput{Bucket: &a.bucket, Key: &key, VersionId: &version}
	if attachment != "" {
		input.ResponseContentDisposition = aws.String(mime.FormatMediaType("attachment", map[string]string{"filename": attachment}))
	}
	request, _ := a.client.GetObjectRequest(input)
	request.SetContext(ctx)
	return request.Presign(ttl)
}

func inputObject(id string) string { return "production/input/" + id }
func outputObject(attemptID, artifactRef string) string {
	return "production/result/" + attemptID + "/" + artifactRef
}

func (file CloudAsset) storageKey() string {
	if file.ObjectKey != "" {
		return file.ObjectKey
	}
	return inputObject(file.ID)
}

func allowedContent(purpose, mime string) bool {
	switch purpose {
	case "source_video":
		return mime == "video/mp4" || mime == "video/quicktime" || mime == "video/webm"
	case "source_audio":
		return mime == "audio/wav" || mime == "audio/mpeg" || mime == "audio/mp4"
	case "reference_image", "storyboard_frame":
		return mime == "image/png" || mime == "image/jpeg" || mime == "image/webp"
	case "source_text":
		return mime == "text/plain" || mime == "application/json"
	}
	return false
}

func (s *Service) createUpload(c *gin.Context) {
	type payload struct {
		TaskID      string `json:"task_id"`
		Purpose     string `json:"purpose"`
		ContentType string `json:"content_type"`
		SizeBytes   int64  `json:"size_bytes"`
		SHA256      string `json:"sha256"`
		Consented   bool   `json:"consented"`
	}
	desktopMutation(s, c, "create_upload", func(tx *gorm.DB, p principal, input payload) (CloudAsset, error) {
		p, err := requireActive(tx, p)
		if err != nil {
			return CloudAsset{}, err
		}
		task, err := loadTask(tx, input.TaskID, p.card.ID, true)
		if err != nil {
			return CloudAsset{}, err
		}
		if p.device.ID != task.DeviceID || (task.State != "waiting" && task.State != "running") {
			return CloudAsset{}, errConflict
		}
		max := int64(1 << 30)
		if input.Purpose == "source_text" {
			max = 2 << 20
		}
		if input.Purpose == "reference_image" || input.Purpose == "storyboard_frame" {
			max = 10 << 20
		}
		if !input.Consented || !allowedContent(input.Purpose, input.ContentType) || !validSHA(input.SHA256) || input.SizeBytes <= 0 || input.SizeBytes > max {
			return CloudAsset{}, bad("请确认上传授权并检查文件类型、大小和 SHA-256")
		}
		return s.files.register(tx, CloudAsset{LicenseID: &p.card.ID, TaskID: &task.ID, Purpose: input.Purpose, ContentType: input.ContentType,
			SizeBytes: input.SizeBytes, SHA256: input.SHA256})
	})
}

func (s *Service) uploadGrant(c *gin.Context) {
	var item CloudAsset
	var grant gin.H
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		p, err := requireActive(tx, p)
		if err != nil {
			return err
		}
		item, err = findRecord[CloudAsset](tx.Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return err
		}
		task, err := loadOwnedAssetTask(tx, item, p)
		if err != nil {
			return err
		}
		if p.device.ID != task.DeviceID || (task.State != "waiting" && task.State != "running") || item.State != "pending" || !time.Now().Before(item.ExpiresAt) {
			return errConflict
		}
		grant, err = s.files.uploadGrant(tx, c.Request.Context(), item)
		return err
	})
	complete(c, grant, err)
}

func (store *privateAssets) upload(ctx context.Context, item CloudAsset) (gin.H, error) {
	checksum := checksumHeader(item.SHA256)
	key := item.storageKey()
	req, _ := store.client.PutObjectRequest(&s3.PutObjectInput{
		Bucket: &store.bucket, Key: &key, ContentLength: &item.SizeBytes, ContentType: &item.ContentType, ChecksumSHA256: &checksum,
	})
	req.NotHoist = true
	req.SetContext(ctx)
	ttl := min(5*time.Minute, time.Until(item.ExpiresAt))
	if ttl <= 0 {
		return nil, errConflict
	}
	uploadURL, headers, err := req.PresignRequest(ttl)
	if err != nil {
		return nil, errAssetStorage
	}
	return gin.H{"method": "PUT", "url": uploadURL, "headers": headers, "expires_at": time.Now().UTC().Add(ttl), "size_bytes": item.SizeBytes}, nil
}

func loadOwnedAssetTask(tx *gorm.DB, item CloudAsset, p principal) (ProductionTask, error) {
	if item.TaskID == nil {
		return ProductionTask{}, errNotFound
	}
	return loadTask(tx, *item.TaskID, p.card.ID, false)
}

func (s *Service) completeUpload(c *gin.Context) {
	type payload struct {
		SHA256 string `json:"sha256"`
	}
	desktopMutation(s, c, "complete_upload", func(tx *gorm.DB, p principal, input payload) (CloudAsset, error) {
		p, err := requireActive(tx, p)
		if err != nil {
			return CloudAsset{}, err
		}
		item, err := findRecord[CloudAsset](lock(tx).Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return item, err
		}
		task, err := loadOwnedAssetTask(tx, item, p)
		if err != nil {
			return item, err
		}
		if p.device.ID != task.DeviceID || input.SHA256 != item.SHA256 {
			return item, errConflict
		}
		if item.State == "ready" {
			return item, nil
		}
		if item.State != "pending" || !time.Now().Before(item.ExpiresAt) || (task.State != "waiting" && task.State != "running") {
			return item, errConflict
		}
		err = s.files.finishFileUpload(tx, c.Request.Context(), &item)
		return item, err
	})
}

func (s *Service) cancelUpload(c *gin.Context) {
	desktopMutation(s, c, "cancel_upload", func(tx *gorm.DB, p principal, input struct{}) (CloudAsset, error) {
		item, err := findRecord[CloudAsset](lock(tx).Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return item, err
		}
		task, err := loadOwnedAssetTask(tx, item, p)
		if err != nil {
			return item, err
		}
		if p.device.ID != task.DeviceID || item.State != "pending" {
			return item, errConflict
		}
		item.State = "canceled"
		return item, tx.Model(&item).Update("state", item.State).Error
	})
}

func (f *fileService) finishFileUpload(tx *gorm.DB, ctx context.Context, item *CloudAsset) error {
	store, err := f.storageFor(tx, item.StorageProfileID)
	if err != nil {
		return err
	}
	version, verified, err := store.verify(ctx, item.storageKey(), item.SHA256, item.SizeBytes)
	if err != nil {
		return errAssetStorage
	}
	if !verified {
		return bad("存储对象大小或 SHA-256 与声明不一致")
	}
	item.State, item.StorageVersion = "ready", version
	return tx.Model(item).Updates(map[string]any{"state": item.State, "storage_version": item.StorageVersion}).Error
}

func (s *Service) downloadAIArtifact(c *gin.Context) {
	var job AIJob
	var grant gin.H
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		var err error
		job, err = findRecord[AIJob](tx.Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return err
		}
		if job.State != "succeeded" {
			return errNotFound
		}
		file := CloudAsset{State: "ready", StorageVersion: job.StorageVersion, ObjectKey: outputObject(job.ResultAttemptID, job.ArtifactRef),
			SizeBytes: job.ArtifactBytes, SHA256: job.ArtifactSHA256}
		if job.ResultFileID != nil {
			file, err = s.files.get(tx.Where("license_id = ?", p.card.ID), *job.ResultFileID)
			if err != nil {
				return err
			}
		} else if !validID(job.ResultAttemptID) {
			return errNotFound
		}
		grant, err = s.files.fileDownloadGrant(tx, c.Request.Context(), file)
		return err
	})
	complete(c, grant, err)
}

func (f *fileService) fileDownloadGrant(tx *gorm.DB, ctx context.Context, file CloudAsset) (gin.H, error) {
	link, err := f.signedRead(tx, ctx, file, 5*time.Minute)
	if err != nil {
		return nil, err
	}
	return gin.H{"method": "GET", "url": link, "expires_at": time.Now().UTC().Add(5 * time.Minute), "sha256": file.SHA256, "size_bytes": file.SizeBytes}, nil
}
