package licensing

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const dramaMaterialConfig = "materials-drama-v2"

type taskInput struct {
	Title         string `json:"title"`
	Kind          string `json:"kind"`
	ConfigHash    string `json:"config_hash"`
	ConfigVersion string `json:"config_version"`
	Episodes      []struct {
		Fingerprint       string `json:"input_fingerprint"`
		DurationMS        int64  `json:"duration_ms"`
		SourceSizeBytes   int64  `json:"source_size_bytes,omitempty"`
		SourceContentType string `json:"source_content_type,omitempty"`
	} `json:"episodes"`
}

type taskDetails struct {
	ProductionTask
	Episodes []ProductionEpisode `json:"episodes"`
	Events   []ProductionEvent   `json:"events"`
}

type taskAIAttempt struct {
	AIAttempt
	Capability string `json:"capability"`
	Model      string `json:"model"`
	JobState   string `json:"job_state"`
}

type adminTaskDetails struct {
	taskDetails
	AIAttempts []taskAIAttempt `json:"ai_attempts"`
	AIEvents   []LicenseEvent  `json:"ai_events"`
}

func validSHA(value string) bool {
	_, err := hex.DecodeString(value)
	return len(value) == 64 && value == strings.ToLower(value) && err == nil
}

func boundedText(value string, limit int) bool {
	return strings.TrimSpace(value) != "" && utf8.RuneCountInString(value) <= limit
}

func validStage(stage string) bool {
	switch stage {
	case "probe", "transcode", "erase", "draft", "materials", "export", "verify":
		return true
	}
	return false
}

func desktopMutation[I, O any](s *Service, c *gin.Context, operation string, effect func(*gorm.DB, principal, I) (O, error)) {
	var input I
	if !body(c, &input) {
		return
	}
	var result O
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		var err error
		result, err = once(c, tx, p.card.ID, operation+c.Param("id"), input, func() (O, error) { return effect(tx, p, input) })
		return err
	})
	complete(c, result, err)
}

func (s *Service) createTask(c *gin.Context) {
	desktopMutation(s, c, "create_task", func(tx *gorm.DB, p principal, input taskInput) (taskDetails, error) {
		var result taskDetails
		p, err := requireActive(tx, p)
		if err != nil {
			return result, err
		}
		if !boundedText(input.Title, 120) || !boundedText(input.ConfigVersion, 60) || !validSHA(input.ConfigHash) ||
			(input.Kind != "transcode" && input.Kind != "erase" && input.Kind != "draft" && input.Kind != "materials") ||
			len(input.Episodes) == 0 || len(input.Episodes) > 200 || (input.Kind == "materials" && len(input.Episodes) != 1) ||
			(input.ConfigVersion == dramaMaterialConfig && input.Kind != "materials") {
			return result, bad("请检查任务摘要、类型、配置版本及分集")
		}
		task := ProductionTask{ID: newID(), LicenseID: p.card.ID, BatchID: p.batch.ID, DeviceID: p.device.ID, Title: strings.TrimSpace(input.Title),
			Kind: input.Kind, State: "waiting", ConfigHash: input.ConfigHash, ConfigVersion: input.ConfigVersion, PlanVersion: p.batch.Plan,
			EpisodeCount: len(input.Episodes), Revision: 1}
		episodes := make([]ProductionEpisode, len(input.Episodes))
		for i, episode := range input.Episodes {
			if !validSHA(episode.Fingerprint) || episode.DurationMS <= 0 || episode.DurationMS > 24*60*60*1000 {
				return result, bad("分集时长或素材校验值无效")
			}
			if input.ConfigVersion == dramaMaterialConfig {
				if !validDramaSourceFingerprint(dramaSourceFingerprint{episode.Fingerprint, episode.SourceSizeBytes, episode.SourceContentType}) {
					return result, bad("请检查分集原片的 SHA-256、文件大小和格式")
				}
			} else if episode.SourceSizeBytes != 0 || episode.SourceContentType != "" {
				return result, bad("当前任务版本不支持分集原片校验")
			}
			episodes[i] = ProductionEpisode{ID: newID(), TaskID: task.ID, Number: i + 1, Fingerprint: episode.Fingerprint,
				SourceSizeBytes: episode.SourceSizeBytes, SourceContentType: episode.SourceContentType,
				DurationMS: episode.DurationMS, State: "waiting", Revision: 1}
		}
		if err := tx.Create(&task).Error; err != nil {
			return result, err
		}
		if err := tx.CreateInBatches(&episodes, 50).Error; err != nil {
			return result, err
		}
		event := ProductionEvent{ID: newID(), TaskID: task.ID, State: task.State}
		if err := tx.Create(&event).Error; err != nil {
			return result, err
		}
		return taskDetails{task, episodes, []ProductionEvent{event}}, nil
	})
}

func loadTask(tx *gorm.DB, id, licenseID string, write bool) (ProductionTask, error) {
	var task ProductionTask
	if !validID(id) {
		return task, errNotFound
	}
	q := tx.Where("id = ?", id)
	if licenseID != "" {
		q = q.Where("license_id = ?", licenseID)
	}
	if write {
		q = lock(q)
	}
	err := q.Take(&task).Error
	return task, err
}

func taskDetail(tx *gorm.DB, task ProductionTask) (taskDetails, error) {
	result := taskDetails{ProductionTask: task}
	if err := tx.Where("task_id = ?", task.ID).Order("number").Find(&result.Episodes).Error; err != nil {
		return result, err
	}
	err := tx.Where("task_id = ?", task.ID).Order("created_at DESC, id DESC").Limit(200).Find(&result.Events).Error
	return result, err
}

func (s *Service) desktopTask(c *gin.Context) {
	var result taskDetails
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		task, err := loadTask(tx, c.Param("id"), p.card.ID, false)
		if err != nil {
			return err
		}
		result, err = taskDetail(tx, task)
		return err
	})
	complete(c, result, err)
}

func (s *Service) desktopTasks(c *gin.Context) {
	p, err := s.authenticate(c, s.db.WithContext(c.Request.Context()))
	if err != nil {
		fail(c, err)
		return
	}
	adminPage[ProductionTask](c, s.db.WithContext(c.Request.Context()).Model(&ProductionTask{}).Where("license_id = ?", p.card.ID), "created_at DESC, id DESC")
}

func (s *Service) adminTask(c *gin.Context) {
	db := s.db.WithContext(c.Request.Context())
	task, err := loadTask(db, c.Param("id"), "", false)
	if err != nil {
		fail(c, err)
		return
	}
	detail, err := taskDetail(db, task)
	if err != nil {
		fail(c, err)
		return
	}
	result := adminTaskDetails{taskDetails: detail}
	attempts, jobs := db.NamingStrategy.TableName("AIAttempt"), db.NamingStrategy.TableName("AIJob")
	err = db.Table(attempts+" AS attempt").
		Select("attempt.*, job.capability, job.model, job.state AS job_state").
		Joins("JOIN "+jobs+" AS job ON job.id = attempt.job_id").
		Where("job.task_id = ?", task.ID).Order("attempt.updated_at DESC, attempt.id DESC").Limit(100).
		Scan(&result.AIAttempts).Error
	if err != nil {
		fail(c, err)
		return
	}
	jobIDs := db.Model(&AIJob{}).Select("id").Where("task_id = ?", task.ID)
	err = db.Where("subject_id IN (?) AND action = ?", jobIDs, "apply_provider_result").
		Order("created_at DESC, id DESC").Limit(200).Find(&result.AIEvents).Error
	complete(c, result, err)
}

type leaseInput struct {
	EpisodeID   string `json:"episode_id"`
	Fingerprint string `json:"input_fingerprint"`
	ConfigHash  string `json:"config_hash"`
	Stage       string `json:"stage"`
}

const leaseDuration = 5 * time.Minute

func (s *Service) signLease(lease *ExecutionLease, task ProductionTask, episode ProductionEpisode) {
	key := ed25519.NewKeyFromSeed(s.mac("production-execution", "lease-v1"))
	claims, _ := json.Marshal(gin.H{
		"lease_id": lease.ID, "task_id": task.ID, "episode_id": episode.ID, "device_id": lease.DeviceID, "license_id": task.LicenseID,
		"generation_id": lease.GenerationID, "stage": episode.Stage, "input_fingerprint": episode.Fingerprint,
		"config_hash": task.ConfigHash, "expires_at": lease.ExpiresAt,
	})
	payload := encoding.EncodeToString(claims)
	lease.Permit = payload + "." + encoding.EncodeToString(ed25519.Sign(key, []byte("production-lease:v1."+payload)))
	lease.VerifyKey = encoding.EncodeToString(key.Public().(ed25519.PublicKey))
}

func (s *Service) issueLease(c *gin.Context) {
	desktopMutation(s, c, "issue_lease", func(tx *gorm.DB, p principal, input leaseInput) (ExecutionLease, error) {
		var lease ExecutionLease
		p, err := requireActive(tx, p)
		if err != nil {
			return lease, err
		}
		task, err := loadTask(tx, c.Param("id"), p.card.ID, true)
		if err != nil {
			return lease, err
		}
		if task.Kind == "materials" || task.DeviceID != p.device.ID || task.ConfigHash != input.ConfigHash || !validID(input.EpisodeID) || !validStage(input.Stage) ||
			(task.State != "waiting" && task.State != "running") {
			return lease, errConflict
		}
		var episode ProductionEpisode
		if err := tx.Where("id = ? AND task_id = ?", input.EpisodeID, task.ID).Take(&episode).Error; err != nil {
			return lease, err
		}
		if episode.Fingerprint != input.Fingerprint || (episode.State != "waiting" && episode.State != "running") {
			return lease, errConflict
		}
		now := time.Now().UTC()
		var previous ExecutionLease
		existing := tx.Where("episode_id = ?", episode.ID).Limit(1).Find(&previous)
		if existing.Error != nil {
			return lease, existing.Error
		}
		if existing.RowsAffected != 0 {
			if now.Before(previous.ExpiresAt) {
				return lease, &fault{409, "LEASE_IN_USE", "该集已有执行许可，请使用原许可续约"}
			}
			if err := tx.Delete(&previous).Error; err != nil {
				return lease, err
			}
		}
		lease = ExecutionLease{ID: newID(), DeviceID: p.device.ID, TaskID: task.ID, EpisodeID: episode.ID, GenerationID: newID(), ExpiresAt: now.Add(leaseDuration)}
		if err := tx.Create(&lease).Error; err != nil {
			return lease, err
		}
		if err := saveRevision(tx, &episode, episode.Revision, map[string]any{"state": "running", "stage": input.Stage}); err != nil {
			return lease, err
		}
		episode.Stage = input.Stage
		s.signLease(&lease, task, episode)
		return lease, refreshTask(tx, task)
	})
}

func loadLease(tx *gorm.DB, id string, p principal, generation string) (ExecutionLease, ProductionTask, error) {
	var lease ExecutionLease
	var task ProductionTask
	if !validID(id) || !validID(generation) {
		return lease, task, errNotFound
	}
	if err := tx.Where("id = ? AND device_id = ? AND generation_id = ?", id, p.device.ID, generation).Take(&lease).Error; err != nil {
		return lease, task, err
	}
	task, err := loadTask(tx, lease.TaskID, p.card.ID, true)
	if err != nil {
		return lease, task, err
	}
	if err := tx.Where("id = ?", lease.ID).Take(&lease).Error; err != nil {
		return lease, task, err
	}
	if !time.Now().Before(lease.ExpiresAt) {
		return lease, task, &fault{409, "LEASE_EXPIRED", "执行许可已过期"}
	}
	return lease, task, nil
}

func (s *Service) renewLease(c *gin.Context) {
	type payload struct {
		GenerationID string `json:"generation_id"`
	}
	desktopMutation(s, c, "renew_lease", func(tx *gorm.DB, p principal, input payload) (ExecutionLease, error) {
		p, err := requireActive(tx, p)
		if err != nil {
			return ExecutionLease{}, err
		}
		lease, task, err := loadLease(tx, c.Param("id"), p, input.GenerationID)
		if err != nil {
			return lease, err
		}
		if task.State != "running" {
			return lease, errConflict
		}
		var episode ProductionEpisode
		if err := tx.Where("id = ?", lease.EpisodeID).Take(&episode).Error; err != nil {
			return lease, err
		}
		if episode.State != "running" {
			return lease, errConflict
		}
		lease.ExpiresAt = time.Now().UTC().Add(leaseDuration)
		s.signLease(&lease, task, episode)
		return lease, tx.Model(&lease).Update("expires_at", lease.ExpiresAt).Error
	})
}

type leaseEventInput struct {
	ID             string `json:"event_id"`
	Sequence       int    `json:"local_seq"`
	Stage          string `json:"stage"`
	State          string `json:"state"`
	ArtifactSHA256 string `json:"artifact_sha256"`
	ArtifactBytes  int64  `json:"artifact_bytes"`
}

func (s *Service) leaseEvents(c *gin.Context) {
	type payload struct {
		GenerationID string            `json:"generation_id"`
		Events       []leaseEventInput `json:"events"`
	}
	desktopMutation(s, c, "lease_events", func(tx *gorm.DB, p principal, input payload) (gin.H, error) {
		p, err := requireActive(tx, p)
		if err != nil {
			return nil, err
		}
		lease, task, err := loadLease(tx, c.Param("id"), p, input.GenerationID)
		if err != nil {
			return nil, err
		}
		if task.State != "running" || len(input.Events) == 0 || len(input.Events) > 50 {
			return nil, errConflict
		}
		var episode ProductionEpisode
		if err := tx.Where("id = ?", lease.EpisodeID).Take(&episode).Error; err != nil {
			return nil, err
		}
		if episode.State != "running" {
			return nil, errConflict
		}
		var previous ProductionEvent
		if err := tx.Where("generation_id = ?", lease.GenerationID).Order("sequence DESC").Limit(1).Find(&previous).Error; err != nil {
			return nil, err
		}
		for i, event := range input.Events {
			if !validID(event.ID) || !validStage(event.Stage) || event.Sequence != previous.Sequence+1 ||
				(event.State != "running" && event.State != "succeeded" && event.State != "failed") ||
				(event.State != "running" && i != len(input.Events)-1) {
				return nil, bad("事件顺序或阶段状态无效")
			}
			if event.State == "succeeded" && (!validSHA(event.ArtifactSHA256) || event.ArtifactBytes <= 0) {
				return nil, bad("完成时须提供产物校验值和大小")
			}
			previous = ProductionEvent{ID: event.ID, TaskID: task.ID, EpisodeID: &episode.ID, GenerationID: &lease.GenerationID,
				Sequence: event.Sequence, State: event.State, Stage: event.Stage}
			if err := tx.Create(&previous).Error; err != nil {
				return nil, err
			}
			episode.ArtifactSHA256, episode.ArtifactBytes = event.ArtifactSHA256, event.ArtifactBytes
		}
		if err := saveRevision(tx, &episode, episode.Revision, map[string]any{"state": previous.State, "stage": previous.Stage,
			"artifact_sha256": episode.ArtifactSHA256, "artifact_bytes": episode.ArtifactBytes}); err != nil {
			return nil, err
		}
		if err := refreshTask(tx, task); err != nil {
			return nil, err
		}
		return gin.H{"accepted_seq": previous.Sequence, "revision": task.Revision + 1}, nil
	})
}

func refreshTask(tx *gorm.DB, task ProductionTask) error {
	if task.Kind == "materials" {
		return refreshMaterialTask(tx, task)
	}
	var episodes []ProductionEpisode
	if err := tx.Select("state", "stage").Where("task_id = ?", task.ID).Order("number").Find(&episodes).Error; err != nil {
		return err
	}
	var pending int64
	if err := tx.Model(&AIJob{}).Where("task_id = ? AND state IN ?", task.ID, []string{"queued", "running", "canceling"}).Count(&pending).Error; err != nil {
		return err
	}
	var failedJob AIJob
	if err := tx.Select("capability").Where("task_id = ? AND state IN ?", task.ID, []string{"failed", "reconciling"}).Order("created_at DESC").Limit(1).Find(&failedJob).Error; err != nil {
		return err
	}
	var completed, running, waiting, failed int
	stage := failedJob.Capability
	for _, ep := range episodes {
		switch ep.State {
		case "succeeded":
			completed++
		case "running":
			running++
		case "waiting":
			waiting++
		case "failed":
			failed++
			if stage == "" {
				stage = ep.Stage
			}
		}
	}
	state := "waiting"
	switch {
	case task.State == "canceling" || task.State == "canceled":
		state = "canceled"
		if pending > 0 {
			state = "canceling"
		}
	case running > 0 || pending > 0:
		state = "running"
	case waiting > 0:
		state = "waiting"
	case completed == len(episodes) && stage == "":
		state = "succeeded"
	case completed > 0:
		state = "partial"
	case failed > 0 || stage != "":
		state = "failed"
	}
	return saveRevision(tx, &task, task.Revision, map[string]any{"state": state, "completed_count": completed, "failed_stage": stage})
}

func refreshMaterialTask(tx *gorm.DB, task ProductionTask) error {
	var job AIJob
	if err := tx.Select("state", "capability").Where("task_id = ?", task.ID).Order("created_at DESC, id DESC").Limit(1).Find(&job).Error; err != nil {
		return err
	}
	state, completed, stage := "waiting", 0, ""
	switch job.State {
	case "queued", "running":
		state = "running"
	case "succeeded":
		state, completed = "succeeded", 1
	case "failed", "reconciling":
		state, stage = "failed", job.Capability
	case "canceling", "canceled":
		state = job.State
	}
	if task.State == "canceling" || task.State == "canceled" {
		if state != "running" && state != "canceling" && state != "reconciling" {
			state = "canceled"
		} else {
			state = "canceling"
		}
	}
	return saveRevision(tx, &task, task.Revision, map[string]any{"state": state, "completed_count": completed, "failed_stage": stage})
}

// backfillMaterialTaskReconciliation 把历史「结果待核实」作业改为失败并退回预占。
// 待核实会挡住同一分集的新提交，也会让草稿任务一直显示为运行中。
func backfillMaterialTaskReconciliation(db *gorm.DB) error {
	var ids []string
	if err := db.Model(&AIJob{}).Where("state = ?", "reconciling").Pluck("id", &ids).Error; err != nil {
		return err
	}
	for _, id := range ids {
		err := db.Transaction(func(tx *gorm.DB) error {
			var job AIJob
			if err := tx.Where("id = ? AND state = ?", id, "reconciling").Take(&job).Error; err != nil {
				return err
			}
			if err := moveJobQuota(tx, &job, "release"); err != nil {
				return err
			}
			if job.ResultFileID != nil {
				if err := tx.Model(&CloudAsset{}).Where("id = ? AND state = ?", *job.ResultFileID, "reserved").Update("state", "canceled").Error; err != nil {
					return err
				}
			}
			if err := tx.Model(&AIAttempt{}).Where("job_id = ? AND state = ?", job.ID, "reconciling").Update("state", "failed").Error; err != nil {
				return err
			}
			if err := saveRevision(tx, &job, job.Revision, map[string]any{"state": "failed"}); err != nil {
				return err
			}
			task, err := loadTask(tx, job.TaskID, "", true)
			if err != nil {
				return err
			}
			return refreshTask(tx, task)
		})
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
	}
	return nil
}

func (s *Service) expireExecutionLeases(ctx context.Context) error {
	now := time.Now().UTC()
	var leases []ExecutionLease
	if err := s.db.WithContext(ctx).Where("expires_at <= ?", now).Order("expires_at").Limit(100).Find(&leases).Error; err != nil {
		return err
	}
	for _, lease := range leases {
		err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			task, err := loadTask(tx, lease.TaskID, "", true)
			if err != nil {
				return err
			}
			deleted := tx.Where("id = ? AND expires_at <= ?", lease.ID, now).Delete(&ExecutionLease{})
			if deleted.Error != nil || deleted.RowsAffected == 0 {
				return deleted.Error
			}
			var ep ProductionEpisode
			if err := tx.Where("id = ?", lease.EpisodeID).Take(&ep).Error; err != nil {
				return err
			}
			if ep.State != "running" {
				return nil
			}
			if err := saveRevision(tx, &ep, ep.Revision, map[string]any{"state": "waiting"}); err != nil {
				return err
			}
			event := ProductionEvent{ID: newID(), TaskID: task.ID, EpisodeID: &ep.ID, State: "waiting", Stage: ep.Stage, Reason: "执行许可过期"}
			if err := tx.Create(&event).Error; err != nil {
				return err
			}
			return refreshTask(tx, task)
		})
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
	}
	return nil
}

func (s *Service) cancelTask(tx *gorm.DB, c *gin.Context, task ProductionTask, actor string, input stateInput) (ProductionTask, error) {
	input.Reason = strings.TrimSpace(input.Reason)
	if !validReason(input.Reason) {
		return task, bad("请填写取消原因")
	}
	if task.Revision != input.Revision || (task.State != "running" && task.State != "waiting") {
		return task, errConflict
	}
	before := task.State
	task.State = "canceling"
	if err := tx.Model(&ProductionEpisode{}).Where("task_id = ? AND state IN ?", task.ID, []string{"waiting", "running"}).
		Updates(map[string]any{"state": "canceled", "revision": gorm.Expr("revision + 1")}).Error; err != nil {
		return task, err
	}
	var jobs []AIJob
	if err := tx.Where("task_id = ? AND state IN ?", task.ID, []string{"queued", "running", "canceling"}).Find(&jobs).Error; err != nil {
		return task, err
	}
	for _, job := range jobs {
		if err := s.cancelAIJob(tx, job); err != nil {
			return task, err
		}
	}
	if err := refreshTask(tx, task); err != nil {
		return task, err
	}
	if err := tx.Where("id = ?", task.ID).Take(&task).Error; err != nil {
		return task, err
	}
	return task, s.audit(c, tx, task.ID, actor, "cancel_task", input.Reason, before, task.State)
}

func (s *Service) desktopCancelTask(c *gin.Context) {
	desktopMutation(s, c, "cancel_task", func(tx *gorm.DB, p principal, input stateInput) (ProductionTask, error) {
		task, err := loadTask(tx, c.Param("id"), p.card.ID, true)
		if err != nil {
			return task, err
		}
		return s.cancelTask(tx, c, task, p.card.ID, input)
	})
}

func (s *Service) adminCancelTask(c *gin.Context) {
	adminMutation(s, c, "cancel_task", func(tx *gorm.DB, actor string, input stateInput) (ProductionTask, error) {
		task, err := loadTask(tx, c.Param("id"), "", true)
		if err != nil {
			return task, err
		}
		return s.cancelTask(tx, c, task, actor, input)
	})
}

func (s *Service) reviewTaskEpisode(c *gin.Context) {
	type payload struct {
		stateInput
		EpisodeID string `json:"episode_id"`
	}
	adminMutation(s, c, "review_episode", func(tx *gorm.DB, actor string, input payload) (ProductionEvent, error) {
		var event ProductionEvent
		task, err := loadTask(tx, c.Param("id"), "", true)
		if err != nil {
			return event, err
		}
		if !validID(input.EpisodeID) || !validReason(strings.TrimSpace(input.Reason)) {
			return event, bad("请填写分集和复核依据")
		}
		if task.Revision != input.Revision {
			return event, errConflict
		}
		var episode ProductionEpisode
		if err := tx.Where("id = ? AND task_id = ?", input.EpisodeID, task.ID).Take(&episode).Error; err != nil {
			return event, err
		}
		event = ProductionEvent{ID: newID(), TaskID: task.ID, EpisodeID: &episode.ID, State: "reviewed", Stage: episode.Stage, Reason: strings.TrimSpace(input.Reason)}
		if err := tx.Create(&event).Error; err != nil {
			return event, err
		}
		return event, s.audit(c, tx, task.ID, actor, "review_episode", event.Reason, episode.State, episode.State)
	})
}
