package licensing

import (
	"context"
	"io"
	"math"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
)

func (j AIJob) needsInputDuration() bool {
	return j.Billing != nil && j.Billing.Limit.DurationMS > 0 && j.Capability != "video_generation" && j.InputDurationMS == 0
}

func (s *Service) probeAIInput(ctx context.Context, job AIJob) (duration, transferBytes int64, diagnostic string) {
	purpose := "source_video"
	if job.Capability == "speech_to_text" || job.Capability == "vocal_separation" {
		purpose = "source_audio"
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	db := s.db.WithContext(ctx)
	assets, err := s.files.readyInputs(db, job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil {
		return 0, 0, "input_storage_unavailable"
	}
	for _, asset := range assets {
		if asset.Purpose != purpose {
			continue
		}
		format := map[string]string{
			"video/mp4": "mov", "video/quicktime": "mov", "video/webm": "matroska",
			"audio/mp4": "mov", "audio/wav": "wav", "audio/mpeg": "mp3",
		}[asset.ContentType]
		if format == "" || asset.StorageVersion == "" || asset.SizeBytes <= 0 || asset.SizeBytes > 2<<30 {
			return 0, 0, "input_duration_unverified"
		}
		store, err := s.files.storageFor(db, asset)
		if err != nil {
			return 0, 0, "input_storage_unavailable"
		}
		probe, used, reason := probeMediaObject(ctx, store, asset, format, job.Capability == dramaAnalysis)
		if reason != "" {
			return 0, used, reason
		}
		seconds, err := strconv.ParseFloat(strings.TrimSpace(string(probe)), 64)
		if err != nil || math.IsNaN(seconds) || seconds <= 0 || seconds > float64(aiMaxDuration)/1000 {
			return 0, used, "input_duration_unverified"
		}
		duration := int64(math.Round(seconds * 1000))
		if duration <= 0 || duration > job.Billing.Limit.DurationMS {
			return 0, used, "input_duration_over_budget"
		}
		return duration, used, ""
	}
	return 0, 0, "input_duration_unverified"
}

func probeMediaObject(ctx context.Context, store assetStore, asset CloudAsset, format string, drama bool) ([]byte, int64, string) {
	if bucket, ok := store.(*privateAssets); drama && ok && format == "mov" {
		return probeStoredDrama(ctx, bucket, asset)
	}
	object, err := store.read(ctx, asset.storageKey(), asset.StorageVersion)
	if err != nil {
		return nil, 0, "input_storage_unavailable"
	}
	defer object.Close()
	file, err := os.CreateTemp("", "workbench-ai-input-*")
	if err != nil {
		return nil, 0, "input_storage_unavailable"
	}
	defer os.Remove(file.Name())
	size, err := io.Copy(file, io.LimitReader(contextFileReader{ctx, object}, asset.SizeBytes+1))
	closeErr := file.Close()
	if err != nil || closeErr != nil || size != asset.SizeBytes {
		return nil, size, "input_storage_unavailable"
	}
	raw, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-f", format,
		"-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file.Name()).Output()
	if err != nil {
		return nil, size, "input_duration_unverified"
	}
	return raw, size, ""
}

func (s *Service) saveAIInputDuration(ctx context.Context, claim claimedAttempt, duration, transferBytes int64) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := loadTask(tx, claim.job.TaskID, "", true); err != nil {
			return err
		}
		var job AIJob
		if err := tx.Where("id = ?", claim.job.ID).Take(&job).Error; err != nil {
			return err
		}
		if job.State != "running" || job.Revision != claim.job.Revision {
			return nil
		}
		now := time.Now().UTC()
		updated := tx.Model(&AIAttempt{}).Where("id = ? AND next_check = ?", claim.attempt.ID, claim.attempt.NextCheck).
			Updates(map[string]any{"next_check": now, "deadline": now.Add(time.Duration(claim.provider.TimeoutSeconds) * time.Second)})
		if updated.Error != nil || updated.RowsAffected == 0 {
			return updated.Error
		}
		updates := map[string]any{"input_duration_ms": duration}
		if job.Capability == dramaAnalysis {
			updates["input_probe_bytes"] = transferBytes
		}
		return saveRevision(tx, &job, job.Revision, updates)
	})
}
