package licensing

import (
	"context"
	"errors"
	"math/rand/v2"
	"sync"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"
)

type aiQueueKey struct {
	ProviderID   string
	Capability   string
	Model        string
	ModelVersion string
}

func (j AIJob) queueKey() aiQueueKey {
	return aiQueueKey{j.ProviderID, j.Capability, j.Model, j.ModelVersion}
}

func (key aiQueueKey) jobs(tx *gorm.DB) *gorm.DB {
	return tx.Model(&AIJob{}).Where("provider_id = ? AND capability = ? AND model = ? AND model_version = ?",
		key.ProviderID, key.Capability, key.Model, key.ModelVersion)
}

type dueAIAttempt struct {
	Queue       aiQueueKey `gorm:"embedded"`
	ID          string
	JobID       string
	Concurrency int
	Poll        bool
}

const (
	aiPollSilence   = 5 * time.Minute // Consecutive loss of remote status, independent of job runtime.
	aiSubmitWorkers = 8
	aiPollWorkers   = 12
)

func nextAIPoll(attempt AIAttempt, base time.Duration) time.Duration {
	// Widen healthy and failed observations alike. A confirmed remote job stays
	// queryable, and randomized intervals stagger a large simultaneous batch.
	interval := min(60*time.Second, base*time.Duration(1<<min(attempt.PollCount, 4)))
	return interval + time.Duration(rand.Int64N(int64(interval/4)+1))
}

func dueAIAttempts(db *gorm.DB, now time.Time) ([]dueAIAttempt, error) {
	jobTable := db.NamingStrategy.TableName("AIJob")
	attemptTable := db.NamingStrategy.TableName("AIAttempt")
	providerTable := db.NamingStrategy.TableName("AIProvider")
	running := db.Model(&AIJob{}).
		Select("provider_id, capability, model, model_version, COUNT(*) AS total").
		Where("state IN ?", []string{"running", "canceling"}).
		Group("provider_id, capability, model, model_version")
	customers := db.Model(&AIJob{}).Select("provider_id, capability, model, model_version, license_id, COUNT(*) AS total").
		Where("state IN ?", []string{"running", "canceling"}).Group("provider_id, capability, model, model_version, license_id")
	mediaKit := db.Model(&AIJob{}).Select("provider_id, COUNT(*) AS total").
		Where("execution_adapter = ? AND state IN ?", volcMediaKit, []string{"running", "canceling"}).Group("provider_id")
	pending := db.Table(attemptTable+" AS a").
		Select(`a.id, a.job_id, j.provider_id, j.capability, j.model, j.model_version, p.concurrency, a.next_check, a.created_at,
			CASE WHEN j.execution_adapter = 'VOLC_MEDIAKIT' THEN COALESCE(m.total, 0) ELSE COALESCE(r.total, 0) END AS active,
			COALESCE(l.total, 0) AS customer_active,
			ROW_NUMBER() OVER (PARTITION BY j.provider_id, j.capability, j.model, j.model_version, j.license_id
				ORDER BY a.created_at, a.id) AS customer_position`).
		Joins("JOIN "+jobTable+" AS j ON j.id = a.job_id").
		Joins("JOIN "+providerTable+" AS p ON p.id = j.provider_id").
		Joins(`LEFT JOIN (?) AS r ON r.provider_id = j.provider_id AND r.capability = j.capability
			AND r.model = j.model AND r.model_version = j.model_version`, running).
		Joins(`LEFT JOIN (?) AS l ON l.provider_id = j.provider_id AND l.capability = j.capability
			AND l.model = j.model AND l.model_version = j.model_version AND l.license_id = j.license_id`, customers).
		Joins("LEFT JOIN (?) AS m ON m.provider_id = j.provider_id", mediaKit).
		Where("a.next_check <= ? AND a.state = 'queued' AND j.state = 'queued'", now)
	ranked := db.Table("(?) AS pending", pending).Select(`pending.*,
		ROW_NUMBER() OVER (PARTITION BY provider_id, capability, model, model_version
			ORDER BY customer_active + customer_position, created_at, id) AS route_position`)
	// Admit only into a free concurrency slot. A job that is still waiting keeps its place
	// until a slot opens; waiting itself is not a failure.
	var attempts []dueAIAttempt
	if err := db.Table("(?) AS admitted", ranked).
		Where("route_position <= concurrency - active").
		Order("route_position, next_check, id").Limit(aiSubmitWorkers * 4).Scan(&attempts).Error; err != nil {
		return nil, err
	}
	candidates := db.Table(attemptTable+" AS a").
		Select(`a.id, a.job_id, j.provider_id, j.capability, j.model, j.model_version, p.concurrency, a.next_check,
			CASE WHEN a.submit_started OR a.provider_job_id <> '' OR j.state = 'canceling' THEN true ELSE false END AS poll`).
		Joins("JOIN "+jobTable+" AS j ON j.id = a.job_id").
		Joins("JOIN "+providerTable+" AS p ON p.id = j.provider_id").
		Where("a.next_check <= ? AND a.state = 'running' AND j.state IN ('running', 'canceling')", now)
	var runningAttempts []dueAIAttempt
	for _, poll := range []bool{true, false} {
		var due []dueAIAttempt
		if err := db.Table("(?) AS candidates", candidates).Where("poll = ?", poll).Order("next_check, id").
			Limit(aiPollWorkers * 4).Scan(&due).Error; err != nil {
			return nil, err
		}
		runningAttempts = append(runningAttempts, due...)
	}
	// Give admitted tasks priority to finish source verification and obtain a provider receipt.
	return append(runningAttempts, attempts...), nil
}

func (s *Service) runAIQueue(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var mu sync.Mutex
	inFlight := make(map[string]struct{})
	busy := map[bool]int{} // Active IO per lane, separate from remote model concurrency.
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if err := s.finishCachedDrama(ctx); err != nil && ctx.Err() == nil {
				zap.L().Warn("AI queue could not release cached drama results")
			}
			attempts, err := dueAIAttempts(s.db.WithContext(ctx), time.Now().UTC())
			if err != nil {
				zap.L().Warn("AI queue query failed")
				continue
			}
			for _, attempt := range attempts {
				mu.Lock()
				_, duplicate := inFlight[attempt.ID]
				limit := aiSubmitWorkers
				if attempt.Poll {
					limit = aiPollWorkers
				}
				if duplicate || busy[attempt.Poll] >= limit {
					mu.Unlock()
					continue
				}
				inFlight[attempt.ID] = struct{}{}
				busy[attempt.Poll]++
				mu.Unlock()
				go func() {
					defer func() {
						mu.Lock()
						delete(inFlight, attempt.ID)
						busy[attempt.Poll]--
						mu.Unlock()
					}()
					claim, err := s.claimAttempt(ctx, attempt.ID, attempt.JobID)
					if err == nil && claim.attempt.ID != "" {
						err = s.checkAttempt(ctx, claim)
					}
					if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) && ctx.Err() == nil {
						zap.L().Warn("AI queue attempt failed", zap.String("task_id", claim.job.TaskID),
							zap.String("job_id", attempt.JobID), zap.String("attempt_id", attempt.ID))
					}
				}()
			}
		}
	}
}
