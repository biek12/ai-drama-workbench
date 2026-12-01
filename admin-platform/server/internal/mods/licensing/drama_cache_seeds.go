package licensing

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"gorm.io/gorm"
)

type dramaCacheSeed struct {
	Archive     string `json:"archive"`
	Receipt     string `json:"receipt"`
	SourceSHA   string `json:"source_sha256"`
	SourceBytes int64  `json:"source_bytes"`
}

// loadDramaCacheSeeds imports completed, operator-selected results once per
// package. Both paths in the manifest are relative to its location.
func (s *Service) loadDramaCacheSeeds(ctx context.Context, manifest string) error {
	if s.files.local == nil {
		return errors.New("DRAMA_CACHE_SEEDS requires configured local file storage")
	}
	entries, err := os.Open(manifest)
	if err != nil {
		return err
	}
	defer entries.Close()
	raw, err := readDramaBytes(entries, 1<<20)
	var seeds []dramaCacheSeed
	if err != nil || json.Unmarshal(raw, &seeds) != nil || len(seeds) == 0 {
		return errors.New("invalid drama cache seed manifest")
	}
	for i, seed := range seeds {
		if err := s.loadDramaCacheSeed(ctx, filepath.Dir(manifest), seed); err != nil {
			return fmt.Errorf("import drama cache seed %d: %w", i+1, err)
		}
	}
	s.dramaSamples = true
	return nil
}

func (s *Service) loadDramaCacheSeed(ctx context.Context, dir string, seed dramaCacheSeed) error {
	if !validSHA(seed.SourceSHA) || seed.SourceBytes <= 0 || seed.SourceBytes > 2<<30 || seed.Archive == "" || seed.Receipt == "" {
		return errors.New("invalid drama seed source fingerprint or package paths")
	}
	receiptFile, err := os.Open(filepath.Join(dir, seed.Receipt))
	if err != nil {
		return err
	}
	defer receiptFile.Close()
	raw, err := readDramaJSON(receiptFile, 1<<20)
	var receipt struct {
		Success    bool                       `json:"success"`
		Status     string                     `json:"status"`
		TaskType   string                     `json:"task_type"`
		TaskID     string                     `json:"task_id"`
		RequestID  string                     `json:"request_id"`
		FinishedAt int64                      `json:"finished_at"`
		Result     map[string]json.RawMessage `json:"result"`
	}
	if err != nil || json.Unmarshal(raw, &receipt) != nil || !receipt.Success || receipt.Status != "completed" || receipt.TaskType != "drama-script" ||
		!artifactReference.MatchString(receipt.TaskID) || receipt.FinishedAt <= 0 || receipt.FinishedAt > time.Now().Unix() || len(receipt.Result) == 0 {
		return errors.New("invalid completed MediaKit drama receipt")
	}
	completed := time.Unix(receipt.FinishedAt, 0).UTC()
	if !completed.AddDate(0, dramaCacheMonths, 0).After(time.Now()) {
		return nil
	}
	source := CloudAsset{SHA256: seed.SourceSHA, SizeBytes: seed.SourceBytes}
	key := dramaCacheKey(dramaAnalysis, json.RawMessage(`{"provider":"volc"}`), []CloudAsset{source})
	db := s.db.WithContext(ctx)
	var entry DramaResultCache
	if err := db.Where("scope = ? AND key = ?", dramaSharedSamples, key).Limit(1).Find(&entry).Error; err != nil {
		return err
	}
	if entry.FileID != "" && !entry.CompletedAt.Before(completed) {
		file, err := s.files.get(db, entry.FileID)
		if err == nil {
			_, valid, err := s.files.local.verify(ctx, file.storageKey(), file.StorageVersion, file.SHA256, file.SizeBytes)
			if err == nil && valid {
				return nil
			}
		}
	}
	archive, err := os.Open(filepath.Join(dir, seed.Archive))
	if err != nil {
		return err
	}
	defer archive.Close()
	limited := &io.LimitedReader{R: contextFileReader{ctx, archive}, N: maxDramaArchiveBytes + 1}
	compressed, err := gzip.NewReader(limited)
	if err != nil {
		return err
	}
	defer compressed.Close()
	expanded := &io.LimitedReader{R: compressed, N: maxDramaArchiveBytes + 1}
	// Persist only the stable receipt fields. Upstream links have their own short lifetime.
	metadata := map[string]any{"provider": "volc", "status": receipt.Status, "task_id": receipt.TaskID,
		"task_type": receipt.TaskType, "request_id": receipt.RequestID, "finished_at": receipt.FinishedAt,
		"result": map[string]json.RawMessage{"drama_script_task_id": receipt.Result["drama_script_task_id"], "duration": receipt.Result["duration"]}}
	staged, err := stageDramaArchive(metadata, tar.NewReader(expanded), nil, nil)
	if err != nil {
		return err
	}
	defer os.Remove(staged.Name())
	defer staged.Close()
	if _, err := io.Copy(io.Discard, expanded); err != nil || expanded.N <= 0 || limited.N <= 0 {
		return errors.New("drama seed archive exceeded limits or failed decompression")
	}
	digest := sha256.New()
	size, err := io.Copy(digest, contextFileReader{ctx, staged})
	if err != nil {
		return err
	}
	if _, err := staged.Seek(0, io.SeekStart); err != nil {
		return err
	}
	checksum := hex.EncodeToString(digest.Sum(nil))
	file := CloudAsset{Purpose: "ai_result", State: "ready", StorageBackend: localAssetBackend, ObjectKey: "production/drama-cache/seeds/" + key,
		StorageVersion: checksum, SHA256: checksum, SizeBytes: size, ContentType: "application/octet-stream"}
	if err := s.files.local.write(ctx, file, staged); err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		file, err := createFileRecord(tx, file)
		if err != nil {
			return err
		}
		return saveDramaCache(tx, dramaSharedSamples, key, source, file.ID, completed)
	})
}

func (s *Service) canUploadDramaSample(tx *gorm.DB, file CloudAsset) (bool, error) {
	if !s.dramaSamples {
		return false, nil
	}
	var entry DramaResultCache
	err := tx.Select("key").Where("scope = ? AND source_sha = ? AND source_bytes = ? AND expires_at > ?",
		dramaSharedSamples, file.SHA256, file.SizeBytes, time.Now().UTC()).Limit(1).Find(&entry).Error
	return entry.Key != "", err
}
