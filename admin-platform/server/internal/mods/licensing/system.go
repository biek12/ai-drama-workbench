package licensing

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/LyricTian/gin-admin/v10/internal/config"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type SystemNotice struct {
	ID          string     `gorm:"type:uuid;primaryKey" json:"notice_id"`
	Title       string     `gorm:"size:120" json:"title"`
	Summary     string     `gorm:"size:260" json:"summary"`
	Body        string     `gorm:"type:text" json:"body"`
	BodyHTML    string     `gorm:"type:text" json:"body_html,omitempty"`
	Audience    string     `gorm:"size:16" json:"audience"`
	MinVersion  string     `gorm:"size:30" json:"min_version"`
	MaxVersion  string     `gorm:"size:30" json:"max_version"`
	State       string     `gorm:"size:16;index" json:"state"`
	PublishedAt *time.Time `gorm:"index" json:"published_at"`
	Revision    int        `json:"revision"`
	CreatedAt   time.Time  `gorm:"index" json:"created_at"`
}

var semverPattern = regexp.MustCompile("^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$")

func compareVersion(left, right string) int {
	a, b := strings.Split(left, "."), strings.Split(right, ".")
	for i := range 3 {
		l, _ := strconv.Atoi(a[i])
		r, _ := strconv.Atoi(b[i])
		if l < r {
			return -1
		}
		if l > r {
			return 1
		}
	}
	return 0
}

func (s *Service) changeNotice(c *gin.Context) {
	type payload struct {
		stateInput
		Title       string     `json:"title"`
		Summary     string     `json:"summary"`
		Body        string     `json:"body"`
		BodyHTML    *string    `json:"body_html"`
		Audience    string     `json:"audience"`
		MinVersion  string     `json:"min_version"`
		MaxVersion  string     `json:"max_version"`
		PublishedAt *time.Time `json:"published_at"`
	}
	adminMutation(s, c, "notice", func(tx *gorm.DB, actor string, input payload) (SystemNotice, error) {
		var item SystemNotice
		creating := c.Param("id") == ""
		reason := strings.TrimSpace(input.Reason)
		if (!creating || reason != "") && !validReason(reason) {
			return item, bad("请填写公告操作原因")
		}
		if creating {
			item.ID, item.State = newID(), "draft"
		} else {
			var err error
			item, err = findRecord[SystemNotice](lock(tx), c)
			if err != nil {
				return item, err
			}
			if item.Revision != input.Revision {
				return item, errConflict
			}
		}
		before := item.State
		action := input.Action
		switch {
		case creating || action == "edit":
			if item.State != "draft" && item.State != "withdrawn" {
				return item, errConflict
			}
			if !boundedText(input.Title, 120) || !boundedText(input.Summary, 260) ||
				(input.Audience != "all" && input.Audience != "active") ||
				(input.MinVersion != "" && !semverPattern.MatchString(input.MinVersion)) ||
				(input.MaxVersion != "" && !semverPattern.MatchString(input.MaxVersion)) ||
				(input.MinVersion != "" && input.MaxVersion != "" && compareVersion(input.MinVersion, input.MaxVersion) > 0) {
				return item, bad("请检查公告内容、受众和版本范围")
			}
			item.Title, item.Summary = strings.TrimSpace(input.Title), strings.TrimSpace(input.Summary)
			item.Body, item.BodyHTML = strings.TrimSpace(input.Body), ""
			if input.BodyHTML != nil {
				plain, rich, err := sanitizeNoticeBody(*input.BodyHTML)
				if err != nil {
					return item, err
				}
				item.Body, item.BodyHTML = plain, rich
			} else if !boundedText(item.Body, 6000) {
				return item, bad("请填写公告正文，最多 6000 字")
			}
			item.Audience, item.MinVersion, item.MaxVersion = input.Audience, input.MinVersion, input.MaxVersion
			item.State, item.PublishedAt = "draft", nil
			if creating {
				action = "create"
			}
		case action == "publish":
			if item.State != "draft" {
				return item, errConflict
			}
			now := time.Now().UTC()
			if input.PublishedAt != nil && input.PublishedAt.After(now) {
				now = input.PublishedAt.UTC()
			}
			item.State, item.PublishedAt = "published", &now
		case action == "withdraw":
			if item.State != "published" {
				return item, errConflict
			}
			item.State = "withdrawn"
		default:
			return item, bad("公告操作无效")
		}
		item.Revision++
		if err := tx.Save(&item).Error; err != nil {
			return item, err
		}
		return item, s.audit(c, tx, item.ID, actor, action+"_notice", reason, before, item.State)
	})
}

func (s *Service) desktopNotices(c *gin.Context) {
	version := c.Query("client_version")
	if !semverPattern.MatchString(version) {
		fail(c, bad("客户端版本格式无效"))
		return
	}
	var rows []SystemNotice
	now := time.Now().UTC()
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		query := tx.Where("state = ? AND published_at <= ?", "published", now)
		if cardState(p.card, p.batch, now) != "active" {
			query = query.Where("audience = ?", "all")
		}
		if id := c.Param("id"); id != "" {
			if !validID(id) {
				return errNotFound
			}
			query = query.Where("id = ?", id)
		} else {
			query = query.Omit("BodyHTML")
		}
		return query.Order("published_at DESC, id DESC").Find(&rows).Error
	})
	if err != nil {
		fail(c, err)
		return
	}
	visible := make([]SystemNotice, 0)
	for _, item := range rows {
		if (item.MinVersion != "" && compareVersion(version, item.MinVersion) < 0) ||
			(item.MaxVersion != "" && compareVersion(version, item.MaxVersion) > 0) {
			continue
		}
		if c.Param("id") != "" {
			complete(c, item, nil)
			return
		}
		visible = append(visible, item)
		if len(visible) == 50 {
			break
		}
	}
	if c.Param("id") != "" {
		fail(c, errNotFound)
		return
	}
	complete(c, visible, nil)
}

type ReleaseManifest struct {
	Platform   string `gorm:"size:16;uniqueIndex:uq_client_release_target" json:"platform"`
	Arch       string `gorm:"size:16;uniqueIndex:uq_client_release_target" json:"arch"`
	Channel    string `gorm:"size:16;uniqueIndex:uq_client_release_target" json:"channel"`
	Version    string `gorm:"size:30;uniqueIndex:uq_client_release_target" json:"version"`
	MinVersion string `gorm:"size:30" json:"min_version"`
	Artifact   string `gorm:"size:180" json:"artifact"`
	SHA256     string `gorm:"size:64" json:"sha256"`
	SizeBytes  int64  `json:"size_bytes"`
	Notes      string `gorm:"type:text" json:"release_notes"`
}

type ClientRelease struct {
	ID          string          `gorm:"type:uuid;primaryKey" json:"release_id"`
	FileID      *string         `gorm:"type:uuid;index" json:"file_id,omitempty"`
	Manifest    ReleaseManifest `gorm:"embedded" json:"manifest"`
	Signature   string          `gorm:"size:100" json:"signature"`
	State       string          `gorm:"size:24;index" json:"state"`
	VerifiedAt  *time.Time      `json:"verified_at"`
	PublishedAt *time.Time      `json:"published_at"`
	Revision    int             `json:"revision"`
	CreatedAt   time.Time       `gorm:"index" json:"created_at"`
}

var releaseFile = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$")

func releaseTarget(platform, arch, channel string) bool {
	return (platform == "win32" || platform == "darwin" || platform == "linux") &&
		(arch == "x64" || arch == "arm64" || arch == "ia32") && (channel == "stable" || channel == "beta")
}

func (s *Service) verifyRelease(tx *gorm.DB, ctx context.Context, item ClientRelease) error {
	key, keyErr := encoding.DecodeString(os.Getenv("GINADMIN_RELEASE_PUBLIC_KEY"))
	sig, sigErr := encoding.DecodeString(item.Signature)
	payload, err := json.Marshal(item.Manifest)
	if keyErr != nil || len(key) != ed25519.PublicKeySize {
		return &fault{503, "RELEASE_CONFIGURATION_MISSING", "可信签名公钥未配置"}
	}
	if sigErr != nil || err != nil || !ed25519.Verify(ed25519.PublicKey(key), payload, sig) {
		return bad("发布清单签名校验失败")
	}
	if item.FileID != nil {
		return s.files.verifyReleaseObject(tx, ctx, *item.FileID, item.Manifest.SHA256, item.Manifest.SizeBytes)
	}
	rootDir := os.Getenv("GINADMIN_RELEASE_DIR")
	if rootDir == "" {
		return bad("请选择已上传的安装包")
	}
	return s.files.verifyLocal(ctx, rootDir, item.Manifest.Artifact, item.Manifest.SHA256, item.Manifest.SizeBytes)
}
func (s *Service) changeRelease(c *gin.Context) {
	type payload struct {
		stateInput
		Manifest  ReleaseManifest `json:"manifest"`
		Signature string          `json:"signature"`
		FileID    string          `json:"file_id"`
	}
	adminMutation(s, c, "release", func(tx *gorm.DB, actor string, input payload) (ClientRelease, error) {
		var item ClientRelease
		creating := c.Param("id") == ""
		reason := strings.TrimSpace(input.Reason)
		if (!creating || reason != "") && !validReason(reason) {
			return item, bad("请填写发布操作原因")
		}
		action := input.Action
		if creating {
			m := input.Manifest
			if !releaseTarget(m.Platform, m.Arch, m.Channel) || !semverPattern.MatchString(m.Version) || !semverPattern.MatchString(m.MinVersion) ||
				compareVersion(m.MinVersion, m.Version) > 0 || !releaseFile.MatchString(m.Artifact) || !validSHA(m.SHA256) ||
				m.SizeBytes <= 0 || m.SizeBytes > 2<<30 || !boundedText(m.Notes, 6000) || len(input.Signature) != 86 {
				return item, bad("请检查目标平台、版本、安装包摘要和签名")
			}
			item = ClientRelease{ID: newID(), Manifest: m, Signature: input.Signature, State: "pending_verification", Revision: 1}
			if input.FileID != "" {
				file, err := s.files.releaseFile(tx, input.FileID, m.SHA256, m.SizeBytes)
				if err != nil {
					return item, err
				}
				item.FileID = &file.ID
			} else if os.Getenv("GINADMIN_RELEASE_DIR") == "" {
				return item, bad("请关联文件管理中的安装包")
			}
			created := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&item)
			if created.Error != nil {
				return item, created.Error
			}
			if created.RowsAffected == 0 {
				return item, &fault{409, "RELEASE_EXISTS", "该平台和通道已存在相同版本"}
			}
			return item, s.audit(c, tx, item.ID, actor, "create_release", reason, "", item.State)
		}
		item, err := findRecord[ClientRelease](lock(tx), c)
		if err != nil {
			return item, err
		}
		if item.Revision != input.Revision {
			return item, errConflict
		}
		now := time.Now().UTC()
		before := item.State
		switch action {
		case "verify":
			if item.State != "pending_verification" && item.State != "candidate" {
				return item, errConflict
			}
			if err := s.verifyRelease(tx, c.Request.Context(), item); err != nil {
				return item, err
			}
			item.State, item.VerifiedAt = "candidate", &now
		case "publish":
			if item.State != "candidate" && item.State != "paused" {
				return item, errConflict
			}
			if item.FileID == nil {
				if _, err := s.files.legacyReleaseURL(item.Manifest.Artifact); err != nil {
					return item, err
				}
			}
			if err := s.verifyRelease(tx, c.Request.Context(), item); err != nil {
				return item, err
			}
			item.State, item.VerifiedAt, item.PublishedAt = "published", &now, &now
		case "pause":
			if item.State != "published" {
				return item, errConflict
			}
			item.State = "paused"
		default:
			return item, bad("发布操作无效")
		}
		item.Revision++
		if err := tx.Save(&item).Error; err != nil {
			return item, err
		}
		return item, s.audit(c, tx, item.ID, actor, action+"_release", reason, before, item.State)
	})
}

func (s *Service) desktopUpdate(c *gin.Context) {
	current := c.Query("current_version")
	platform, arch, channel := c.Query("platform"), c.Query("arch"), c.Query("channel")
	if !semverPattern.MatchString(current) || !releaseTarget(platform, arch, channel) {
		fail(c, bad("版本、平台、架构或通道无效"))
		return
	}
	var latest ClientRelease
	var rows []ClientRelease
	err := s.db.WithContext(c.Request.Context()).Where("platform = ? AND arch = ? AND channel = ? AND state = ?", platform, arch, channel, "published").Find(&rows).Error
	for _, item := range rows {
		if latest.ID == "" || compareVersion(item.Manifest.Version, latest.Manifest.Version) > 0 {
			latest = item
		}
	}
	if err != nil {
		fail(c, err)
		return
	}
	result := gin.H{"update_available": false, "required": false, "latest_version": current}
	if latest.ID != "" {
		result["latest_version"] = latest.Manifest.Version
		if compareVersion(current, latest.Manifest.Version) < 0 {
			var download string
			if latest.FileID != nil {
				db := s.db.WithContext(c.Request.Context())
				file, err := s.files.releaseFile(db, *latest.FileID, latest.Manifest.SHA256, latest.Manifest.SizeBytes)
				if err != nil {
					fail(c, err)
					return
				}
				file.Name = latest.Manifest.Artifact
				download, err = s.files.signedRead(db, c.Request.Context(), file, 5*time.Minute)
				if err != nil {
					fail(c, err)
					return
				}
			} else {
				download, err = s.files.legacyReleaseURL(latest.Manifest.Artifact)
				if err != nil {
					fail(c, err)
					return
				}
			}
			result["update_available"] = true
			result["required"] = compareVersion(current, latest.Manifest.MinVersion) < 0
			result["release_notes"] = latest.Manifest.Notes
			result["signed_manifest"] = gin.H{"manifest": latest.Manifest, "signature": latest.Signature, "download_url": download}
		}
	}
	complete(c, result, nil)
}

func (s *Service) systemHealth(c *gin.Context) {
	type check struct {
		Name      string    `json:"name"`
		State     string    `json:"state"`
		CheckedAt time.Time `json:"checked_at"`
		Detail    any       `json:"detail,omitempty"`
	}
	now := time.Now().UTC()
	rows := []check{{"API", "healthy", now, nil}}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
	defer cancel()
	db, err := s.db.DB()
	state := "healthy"
	if err != nil || db.PingContext(ctx) != nil {
		state = "unavailable"
	}
	rows = append(rows, check{"数据库", state, now, nil})
	state = "not_configured"
	if config.C != nil && config.C.Storage.Cache.Type == "redis" {
		cfg := config.C.Storage.Cache.Redis
		client := redis.NewClient(&redis.Options{Addr: cfg.Addr, Username: cfg.Username, Password: cfg.Password, DB: cfg.DB, MaxRetries: -1})
		state = "healthy"
		if client.Ping(ctx).Err() != nil {
			state = "unavailable"
		}
		_ = client.Close()
	}
	rows = append(rows, check{"Redis", state, now, nil})
	state = "not_configured"
	if path := os.Getenv("GINADMIN_RELEASE_DIR"); path != "" {
		state = "unavailable"
		if info, err := os.Stat(path); err == nil && info.IsDir() {
			state = "healthy"
		}
	}
	rows = append(rows, check{"发布存储", state, now, nil})
	state, storageName := s.files.health(s.db.WithContext(ctx), ctx)
	rows = append(rows, check{"私有素材存储", state, now, storageName})
	type count struct {
		State string `json:"state"`
		Total int64  `json:"total"`
	}
	var counts []count
	queue := check{"AI 队列", "healthy", now, nil}
	if err := s.db.WithContext(ctx).Model(&AIJob{}).Select("state, COUNT(*) AS total").
		Where("state IN ?", []string{"queued", "running", "canceling", "reconciling"}).Group("state").Scan(&counts).Error; err != nil {
		queue.State = "unavailable"
	} else {
		queue.Detail = counts
	}
	rows = append(rows, queue)
	// This endpoint exposes aggregate provider health to operators.
	var providers []AIProvider
	if err := s.db.WithContext(ctx).Where("enabled = ?", true).Find(&providers).Error; err != nil {
		rows = append(rows, check{"供应商", "unavailable", now, nil})
	} else if len(providers) == 0 {
		rows = append(rows, check{"供应商", "not_configured", now, nil})
	} else {
		for _, p := range providers {
			at := time.Time{}
			if p.CheckedAt != nil {
				at = *p.CheckedAt
			}
			rows = append(rows, check{p.Name, p.Health, at, nil})
		}
	}
	complete(c, rows, nil)
}
