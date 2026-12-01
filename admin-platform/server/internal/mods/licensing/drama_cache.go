package licensing

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"time"

	"github.com/aws/aws-sdk-go/aws/awserr"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	dramaCacheMonths   = 6
	dramaReplayDelay   = 4 * time.Second  // Minimum time before a cached result becomes downloadable.
	dramaRefreshWindow = 10 * time.Minute // Same-card repeats in this window may trigger one paid refresh.
	dramaSharedResults = "verified-results"
	dramaSharedSamples = "test-samples"
)

// DramaResultCache indexes an immutable, verified result package. A real job's
// archive remains available through that job after its cache entry expires.
type DramaResultCache struct {
	Scope       string `gorm:"size:40;primaryKey"` // Verified results or explicitly enabled test samples.
	Key         string `gorm:"size:64;primaryKey"`
	SourceSHA   string `gorm:"size:64;index"`
	SourceBytes int64
	FileID      string `gorm:"type:uuid"`
	CompletedAt time.Time
	ExpiresAt   time.Time `gorm:"index"`
}

// Delivery options and project-local configuration do not alter the analysis.
// v1 identifies the provider request and archive format used for matching.
func dramaCacheKey(capability string, raw json.RawMessage, assets []CloudAsset) string {
	var input dramaAnalysisInput
	if capability != dramaAnalysis || len(assets) != 1 || json.Unmarshal(raw, &input) != nil {
		return ""
	}
	key, _ := json.Marshal(struct {
		Version      string
		SHA          string
		Bytes        int64
		Provider     string
		ScriptFormat *dramaScriptFormat
	}{"v1", assets[0].SHA256, assets[0].SizeBytes, input.Provider, input.ScriptFormat})
	return hash(string(key))
}

type dramaCacheChoice struct {
	active  AIJob
	file    CloudAsset
	refresh bool
}

// Callers hold the current card's write lock. It serializes decisions for the
// same video across separate tasks, linked devices, and submission retries.
func (s *Service) chooseDramaResult(tx *gorm.DB, licenseID, key string, now time.Time, metadataOnly bool) (dramaCacheChoice, error) {
	var choice dramaCacheChoice
	if key == "" {
		return choice, nil
	}
	jobs := tx.Model(&AIJob{}).Where("license_id = ? AND drama_cache_key = ?", licenseID, key)
	if err := jobs.Session(&gorm.Session{}).Where("state IN ?", []string{"queued", "running", "canceling", "reconciling"}).
		Order("created_at DESC, id DESC").Limit(1).Find(&choice.active).Error; err != nil || choice.active.ID != "" {
		return choice, err
	}
	var entries []DramaResultCache
	scopes := []string{dramaSharedResults}
	if s.dramaSamples {
		scopes = append(scopes, dramaSharedSamples)
	}
	if err := tx.Where("scope IN ? AND key = ? AND expires_at > ?", scopes, key, now).Find(&entries).Error; err != nil {
		return choice, err
	}
	for _, scope := range scopes {
		for _, entry := range entries {
			if entry.Scope != scope {
				continue
			}
			var file CloudAsset
			if err := tx.Where("id = ? AND state = 'ready'", entry.FileID).Limit(1).Find(&file).Error; err != nil {
				return choice, err
			}
			if file.ID == "" || file.StorageVersion == "" {
				continue
			}
			// A claimed digest can reuse operator samples or results already accessible to this license.
			// A new license must still prove possession by transferring and verifying its source.
			if metadataOnly && scope != dramaSharedSamples && (file.LicenseID == nil || *file.LicenseID != licenseID) {
				var prior AIJob
				if err := jobs.Session(&gorm.Session{}).Select("id").Where("result_file_id IS NOT NULL AND state = 'succeeded'").
					Limit(1).Find(&prior).Error; err != nil {
					return choice, err
				}
				if prior.ID == "" {
					continue
				}
			}
			store, err := s.files.storageFor(tx, file)
			if err != nil {
				return choice, err
			}
			_, verified, err := store.verify(tx.Statement.Context, file.storageKey(), file.StorageVersion, file.SHA256, file.SizeBytes)
			var response awserr.RequestFailure
			if errors.Is(err, os.ErrNotExist) || errors.As(err, &response) && response.StatusCode() == http.StatusNotFound {
				continue
			}
			if err != nil {
				return choice, errAssetStorage
			}
			if verified {
				choice.file = file
				break
			}
		}
		if choice.file.ID != "" {
			break
		}
	}
	if choice.file.ID == "" || metadataOnly {
		return choice, nil
	}
	var recent, refresh AIJob
	cutoff := now.Add(-dramaRefreshWindow)
	if err := jobs.Session(&gorm.Session{}).Select("id").Where("state = 'succeeded' AND updated_at >= ?", cutoff).Limit(1).Find(&recent).Error; err != nil || recent.ID == "" {
		return choice, err
	}
	if err := jobs.Session(&gorm.Session{}).Select("id").Where("drama_refresh = ? AND updated_at >= ? AND state <> 'canceled'", true, cutoff).
		Limit(1).Find(&refresh).Error; err != nil {
		return choice, err
	}
	if refresh.ID == "" {
		choice.file = CloudAsset{}
		choice.refresh = true
	}
	return choice, nil
}

func saveDramaCache(tx *gorm.DB, scope, key string, source CloudAsset, fileID string, completed time.Time) error {
	entry := DramaResultCache{Scope: scope, Key: key, SourceSHA: source.SHA256, SourceBytes: source.SizeBytes,
		FileID: fileID, CompletedAt: completed, ExpiresAt: completed.AddDate(0, dramaCacheMonths, 0)}
	return tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "scope"}, {Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"source_sha", "source_bytes", "file_id", "completed_at", "expires_at"}),
		Where: clause.Where{Exprs: []clause.Expression{clause.Lte{Column: clause.Column{Table: clause.CurrentTable, Name: "completed_at"},
			Value: clause.Column{Table: "excluded", Name: "completed_at"}}}},
	}).Create(&entry).Error
}

func (s *Service) rememberDramaResult(tx *gorm.DB, job AIJob, now time.Time) error {
	if job.DramaCacheKey == "" || job.ResultFileID == nil {
		return nil
	}
	assets, err := s.files.readyInputs(tx, job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil {
		return err
	}
	if len(assets) != 1 || dramaCacheKey(job.Capability, job.Input, assets) != job.DramaCacheKey {
		return errConflict
	}
	return saveDramaCache(tx, dramaSharedResults, job.DramaCacheKey, assets[0], *job.ResultFileID, now)
}

func (s *Service) expireDramaCache(ctx context.Context) error {
	return s.db.WithContext(ctx).Where("expires_at <= ?", time.Now().UTC()).Delete(&DramaResultCache{}).Error
}

func (s *Service) queueCachedDrama(tx *gorm.DB, job AIJob, source CloudAsset, now time.Time) (AIJob, error) {
	file := CloudAsset{TaskID: &job.TaskID, LicenseID: &job.LicenseID, Purpose: "ai_result", State: "reserved",
		ObjectKey: source.ObjectKey, StorageBackend: source.StorageBackend, StorageProfileID: source.StorageProfileID,
		StorageVersion: source.StorageVersion, SHA256: source.SHA256, SizeBytes: source.SizeBytes, ContentType: source.ContentType}
	file, err := createFileRecord(tx, file)
	if err != nil {
		return job, err
	}
	// The result file is readable only after the newly owned job succeeds.
	releaseAt := now.Add(dramaReplayDelay)
	job.ArtifactRef, job.ResultFileID, job.DramaCacheReadyAt = "drama-analysis-tar", &file.ID, &releaseAt
	if err := tx.Create(&job).Error; err != nil {
		return job, err
	}
	return job, tx.Create(&AIAttempt{ID: newID(), JobID: job.ID, Number: 1, State: "queued", NextCheck: releaseAt, Deadline: releaseAt}).Error
}

func (s *Service) finishCachedDrama(ctx context.Context) error {
	db := s.db.WithContext(ctx)
	var due []AIJob
	if err := db.Select("id", "task_id").Where("state = 'queued' AND drama_cache_ready_at <= ?", time.Now().UTC()).
		Order("drama_cache_ready_at").Limit(32).Find(&due).Error; err != nil {
		return err
	}
	for _, item := range due {
		if err := db.Transaction(func(tx *gorm.DB) error {
			task, err := loadTask(tx, item.TaskID, "", true)
			if err != nil {
				return err
			}
			var job AIJob
			if err := tx.Where("id = ? AND state = 'queued'", item.ID).Limit(1).Find(&job).Error; err != nil || job.ID == "" {
				return err
			}
			file := tx.Model(&CloudAsset{}).Where("id = ? AND state = 'reserved'", job.ResultFileID).Update("state", "ready")
			if file.Error != nil {
				return file.Error
			}
			if file.RowsAffected != 1 {
				return errConflict
			}
			if err := tx.Model(&AIAttempt{}).Where("job_id = ? AND state = 'queued'", job.ID).Update("state", "succeeded").Error; err != nil {
				return err
			}
			if err := saveRevision(tx, &job, job.Revision, map[string]any{"state": "succeeded", "settled_amount": 0, "revenue_micros": 0, "cost_micros": 0, "margin_micros": 0, "cost_source": "not_submitted"}); err != nil {
				return err
			}
			return refreshTask(tx, task)
		}); err != nil {
			return err
		}
	}
	return nil
}
