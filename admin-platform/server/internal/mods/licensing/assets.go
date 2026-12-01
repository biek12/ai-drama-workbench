package licensing

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"io"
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
	StorageBackend   string    `gorm:"size:16" json:"storage_backend,omitempty"`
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
var errDramaObjectStorage = &fault{503, "DRAMA_OBJECT_STORAGE_REQUIRED", "服务端未配置可用的公网 HTTPS 私有对象存储，无法上传新的剧情解析原片"}

func checksumHeader(sha string) string {
	digest, _ := hex.DecodeString(sha)
	return base64.StdEncoding.EncodeToString(digest)
}

func (a *privateAssets) verify(ctx context.Context, key, version, sha string, size int64) (string, bool, error) {
	if a == nil {
		return "", false, errAssetStorage
	}
	input := &s3.HeadObjectInput{
		Bucket: &a.bucket, Key: &key, ChecksumMode: aws.String(s3.ChecksumModeEnabled),
	}
	if version != "" {
		input.VersionId = &version
	}
	result, err := a.client.HeadObjectWithContext(ctx, input)
	if err != nil {
		return "", false, err
	}
	if version == "" {
		version = aws.StringValue(result.VersionId)
	}
	if version == "" || version == "null" {
		return "", false, errAssetStorage
	}
	return version, result.ContentLength != nil && result.ChecksumSHA256 != nil &&
		*result.ContentLength == size && *result.ChecksumSHA256 == checksumHeader(sha), nil
}

func (a *privateAssets) download(ctx context.Context, file CloudAsset, ttl time.Duration) (string, error) {
	if a == nil || file.StorageVersion == "" {
		return "", errAssetStorage
	}
	input := &s3.GetObjectInput{Bucket: &a.bucket, Key: aws.String(file.storageKey()), VersionId: &file.StorageVersion}
	if file.Name != "" {
		input.ResponseContentDisposition = aws.String(mime.FormatMediaType("attachment", map[string]string{"filename": file.Name}))
	}
	request, _ := a.client.GetObjectRequest(input)
	request.SetContext(ctx)
	return request.Presign(ttl)
}

func (a *privateAssets) check(ctx context.Context) error {
	_, err := a.client.HeadBucketWithContext(ctx, &s3.HeadBucketInput{Bucket: &a.bucket})
	return err
}

func (a *privateAssets) read(ctx context.Context, key, version string) (io.ReadCloser, error) {
	object, err := a.client.GetObjectWithContext(ctx, &s3.GetObjectInput{Bucket: &a.bucket, Key: &key, VersionId: &version})
	if err != nil {
		return nil, err
	}
	return object.Body, nil
}

func (a *privateAssets) write(ctx context.Context, file CloudAsset, source io.Reader) error {
	grant, err := a.upload(ctx, file)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, grant["url"].(string), source)
	if err != nil {
		return err
	}
	request.Header, request.ContentLength = grant["headers"].(http.Header), file.SizeBytes
	client := *a.client.Config.HTTPClient
	client.Timeout = 2 * time.Minute
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return errAssetStorage
	}
	return nil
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
		directVideo := task.Kind == "materials" && input.Purpose == "source_video"
		if directVideo {
			max = 2 << 30
			if input.ContentType != "video/mp4" && input.ContentType != "video/quicktime" {
				return CloudAsset{}, bad("剧情解析仅接收 MP4 或 MOV 原片")
			}
		}
		if input.Purpose == "source_text" {
			max = 2 << 20
		}
		if input.Purpose == "reference_image" || input.Purpose == "storyboard_frame" {
			max = 10 << 20
		}
		if !input.Consented || !allowedContent(input.Purpose, input.ContentType) || !validSHA(input.SHA256) || input.SizeBytes <= 0 || input.SizeBytes > max {
			return CloudAsset{}, bad("请确认上传授权并检查文件类型、大小和 SHA-256")
		}
		if task.ConfigVersion == dramaMaterialConfig {
			if !directVideo {
				return CloudAsset{}, bad("原片校验任务仅接收分集原片")
			}
			var episode ProductionEpisode
			if err := tx.Where("task_id = ? AND number = 1", task.ID).Take(&episode).Error; err != nil {
				return CloudAsset{}, err
			}
			if !episode.matchesDramaSource(dramaSourceFingerprint{input.SHA256, input.SizeBytes, input.ContentType}) {
				return CloudAsset{}, errDramaSourceMismatch
			}
		}
		file := CloudAsset{LicenseID: &p.card.ID, TaskID: &task.ID, Purpose: input.Purpose, ContentType: input.ContentType,
			SizeBytes: input.SizeBytes, SHA256: input.SHA256}
		if directVideo {
			return s.registerDramaUpload(tx, file)
		}
		return s.files.register(tx, file)
	})
}

func (s *Service) registerDramaUpload(tx *gorm.DB, file CloudAsset) (CloudAsset, error) {
	var candidates []CloudAsset
	if err := tx.Where("license_id = ? AND purpose = 'source_video' AND state = 'ready' AND sha256 = ? AND size_bytes = ? AND content_type = ? AND COALESCE(storage_backend, '') = '' AND storage_version <> ''",
		*file.LicenseID, file.SHA256, file.SizeBytes, file.ContentType).
		Order("created_at DESC").Limit(12).Find(&candidates).Error; err != nil {
		return file, err
	}
	ctx := tx.Statement.Context
	for _, candidate := range candidates {
		store, err := s.files.storageFor(tx, candidate)
		if err != nil {
			continue
		}
		link, err := store.download(ctx, candidate, time.Minute)
		if err != nil || !validDramaSourceURL(link) {
			continue
		}
		if _, verified, err := store.verify(ctx, candidate.storageKey(), candidate.StorageVersion, file.SHA256, file.SizeBytes); err == nil && verified {
			file.State, file.StorageProfileID, file.ObjectKey, file.StorageVersion = "ready", candidate.StorageProfileID, candidate.storageKey(), candidate.StorageVersion
			return createFileRecord(tx, file)
		}
	}
	if s.files.localDefault {
		allowed, err := s.canUploadDramaSample(tx, file)
		if err != nil {
			return file, err
		}
		if allowed {
			// Compatibility for earlier clients uploading configured samples before quoting.
			return s.files.register(tx, file)
		}
	}
	profile, err := s.files.defaultObjectStorage(tx)
	if err != nil {
		return file, errDramaObjectStorage
	}
	store, err := s.files.s3Storage(tx, profile)
	if err != nil {
		return file, errDramaObjectStorage
	}
	// Check the advertised origin before registering a pending object or asking the desktop to send bytes.
	probe := file
	probe.ID, probe.ExpiresAt = newID(), time.Now().UTC().Add(time.Minute)
	grant, err := store.upload(ctx, probe)
	link, _ := grant["url"].(string)
	if err != nil || !validDramaSourceURL(link) {
		return file, errDramaObjectStorage
	}
	file.StorageProfileID = profile
	return createFileRecord(tx, file)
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
		if err == nil && task.Kind == "materials" && item.Purpose == "source_video" {
			link, _ := grant["url"].(string)
			if item.StorageBackend == localAssetBackend {
				allowed, err := s.canUploadDramaSample(tx, item)
				if err != nil {
					return err
				}
				if allowed {
					grant["delivery"] = "verified_drama_sample"
					return nil
				}
			}
			if item.StorageBackend != "" || !validDramaSourceURL(link) {
				return errDramaObjectStorage
			}
		}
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
	store, err := f.storageFor(tx, *item)
	if err != nil {
		return err
	}
	version, verified, err := store.verify(ctx, item.storageKey(), "", item.SHA256, item.SizeBytes)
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
		if job.ArtifactRef == "mediakit-direct" {
			var result dramaDownloadReceipt
			if err := s.openConnection("drama-result", job.ID, job.ProviderResult, &result); err != nil {
				return errAssetStorage
			}
			if time.Now().Unix() >= result.ExpiresAt {
				return &fault{410, "DRAMA_RESULT_EXPIRED", "火山解析结果下载地址已过期"}
			}
			grant = gin.H{"delivery": "mediakit", "method": "GET", "url": result.URL, "script_url": result.ScriptURL,
				"expires_at": time.Unix(result.ExpiresAt, 0).UTC(), "receipt": result.Metadata}
			return nil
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
