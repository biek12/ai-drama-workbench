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

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/service/s3"
	"gorm.io/gorm"
)

func (j AIJob) needsInputDuration() bool {
	return j.Billing != nil && j.Billing.Limit.DurationMS > 0 && j.Capability != "video_generation" && j.InputDurationMS == 0
}

func (s *Service) probeAIInput(ctx context.Context, job AIJob) (int64, string) {
	purpose := "source_video"
	if job.Capability == "speech_to_text" || job.Capability == "vocal_separation" {
		purpose = "source_audio"
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	db := s.db.WithContext(ctx)
	assets, err := s.files.readyInputs(db, job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil {
		return 0, "input_storage_unavailable"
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
			return 0, "input_duration_unverified"
		}
		store, err := s.files.storageFor(db, asset.StorageProfileID)
		if err != nil {
			return 0, "input_storage_unavailable"
		}
		object, err := store.client.GetObjectWithContext(ctx, &s3.GetObjectInput{
			Bucket: aws.String(store.bucket), Key: aws.String(asset.storageKey()), VersionId: aws.String(asset.StorageVersion),
		})
		if err != nil {
			return 0, "input_storage_unavailable"
		}
		defer object.Body.Close()
		file, err := os.CreateTemp("", "workbench-ai-input-*")
		if err != nil {
			return 0, "input_storage_unavailable"
		}
		defer os.Remove(file.Name())
		size, err := io.Copy(file, io.LimitReader(object.Body, asset.SizeBytes+1))
		closeErr := file.Close()
		if err != nil || closeErr != nil || size != asset.SizeBytes {
			return 0, "input_storage_unavailable"
		}
		raw, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-f", format,
			"-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file.Name()).Output()
		if err != nil {
			return 0, "input_duration_unverified"
		}
		seconds, err := strconv.ParseFloat(strings.TrimSpace(string(raw)), 64)
		if err != nil || math.IsNaN(seconds) || seconds <= 0 || seconds > float64(aiMaxDuration)/1000 {
			return 0, "input_duration_unverified"
		}
		duration := int64(math.Round(seconds * 1000))
		if duration <= 0 || duration > job.Billing.Limit.DurationMS {
			return 0, "input_duration_over_budget"
		}
		return duration, ""
	}
	return 0, "input_duration_unverified"
}

func (s *Service) saveAIInputDuration(ctx context.Context, claim claimedAttempt, duration int64) error {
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
		return saveRevision(tx, &job, job.Revision, map[string]any{"input_duration_ms": duration})
	})
}
