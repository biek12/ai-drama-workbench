package licensing

import (
	"context"
	"errors"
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
}

func dueAIAttempts(db *gorm.DB, now time.Time) ([]dueAIAttempt, error) {
	jobTable := db.NamingStrategy.TableName("AIJob")
	attemptTable := db.NamingStrategy.TableName("AIAttempt")
	providerTable := db.NamingStrategy.TableName("AIProvider")
	running := db.Model(&AIJob{}).
		Select("provider_id, capability, model, model_version, COUNT(*) AS total").
		Where("state IN ?", []string{"running", "canceling"}).
		Group("provider_id, capability, model, model_version")
	candidates := db.Table(attemptTable+" AS a").
		Select(`a.id, a.job_id, j.provider_id, j.capability, j.model, j.model_version, p.concurrency,
			ROW_NUMBER() OVER (PARTITION BY j.provider_id, j.capability, j.model, j.model_version
				ORDER BY CASE WHEN a.state = 'running' THEN 0 ELSE 1 END, a.next_check, a.id) AS queue_position`).
		Joins("JOIN "+jobTable+" AS j ON j.id = a.job_id").
		Joins("JOIN "+providerTable+" AS p ON p.id = j.provider_id").
		Joins(`LEFT JOIN (?) AS r ON r.provider_id = j.provider_id AND r.capability = j.capability
			AND r.model = j.model AND r.model_version = j.model_version`, running).
		Where("a.next_check <= ?", now).
		Where(`(a.state = 'running' AND j.state IN ('running', 'canceling'))
			OR (a.state = 'queued' AND j.state = 'queued' AND COALESCE(r.total, 0) < p.concurrency)`)
	var attempts []dueAIAttempt
	err := db.Table("(?) AS candidates", candidates).Where("queue_position <= concurrency").
		Order("queue_position").Scan(&attempts).Error
	return attempts, err
}

func (s *Service) runAIQueue(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var mu sync.Mutex
	inFlight := make(map[aiQueueKey]map[string]struct{})
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			attempts, err := dueAIAttempts(s.db.WithContext(ctx), time.Now().UTC())
			if err != nil {
				zap.L().Warn("AI queue query failed")
				continue
			}
			for _, attempt := range attempts {
				mu.Lock()
				queue := inFlight[attempt.Queue]
				_, busy := queue[attempt.ID]
				if busy || len(queue) >= attempt.Concurrency {
					mu.Unlock()
					continue
				}
				if queue == nil {
					queue = make(map[string]struct{})
					inFlight[attempt.Queue] = queue
				}
				queue[attempt.ID] = struct{}{}
				mu.Unlock()
				go func() {
					defer func() {
						mu.Lock()
						delete(queue, attempt.ID)
						if len(queue) == 0 {
							delete(inFlight, attempt.Queue)
						}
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
