package licensing

import (
	"time"
)

type ProductionTask struct {
	ID             string    `gorm:"type:uuid;primaryKey" json:"task_id"`
	LicenseID      string    `gorm:"type:uuid;index;not null" json:"license_id"`
	BatchID        string    `gorm:"type:uuid;index;not null" json:"batch_id"`
	DeviceID       string    `gorm:"type:uuid;not null" json:"device_id"`
	Title          string    `gorm:"size:120" json:"title"`
	Kind           string    `gorm:"size:20;index" json:"kind"`
	State          string    `gorm:"size:24;index" json:"state"`
	ConfigHash     string    `gorm:"size:64" json:"config_hash"`
	ConfigVersion  string    `gorm:"size:60" json:"config_version"`
	PlanVersion    string    `gorm:"size:100" json:"plan_version"`
	EpisodeCount   int       `json:"episode_count"`
	CompletedCount int       `json:"completed_count"`
	FailedStage    string    `gorm:"size:40" json:"failed_stage"`
	Revision       int       `json:"revision"`
	CreatedAt      time.Time `gorm:"index" json:"created_at"`
	UpdatedAt      time.Time `gorm:"index" json:"updated_at"`
}

type ProductionEpisode struct {
	ID                string    `gorm:"type:uuid;primaryKey" json:"episode_id"`
	TaskID            string    `gorm:"type:uuid;uniqueIndex:production_episode_number" json:"task_id"`
	Number            int       `gorm:"uniqueIndex:production_episode_number" json:"number"`
	Fingerprint       string    `gorm:"size:64" json:"input_fingerprint"`
	SourceSizeBytes   int64     `json:"source_size_bytes,omitempty"`
	SourceContentType string    `gorm:"size:100" json:"source_content_type,omitempty"`
	DurationMS        int64     `json:"duration_ms"`
	State             string    `gorm:"size:24" json:"state"`
	Stage             string    `gorm:"size:40" json:"stage"`
	ArtifactSHA256    string    `gorm:"size:64" json:"artifact_sha256,omitempty"`
	ArtifactBytes     int64     `json:"artifact_bytes,omitempty"`
	Revision          int       `json:"revision"`
	UpdatedAt         time.Time `json:"updated_at"`
}

type ExecutionLease struct {
	ID           string    `gorm:"type:uuid;primaryKey" json:"lease_id"`
	TaskID       string    `gorm:"type:uuid;index" json:"task_id"`
	EpisodeID    string    `gorm:"type:uuid;uniqueIndex" json:"episode_id"`
	DeviceID     string    `gorm:"type:uuid" json:"-"`
	GenerationID string    `gorm:"type:uuid" json:"generation_id"`
	ExpiresAt    time.Time `gorm:"index" json:"expires_at"`
	Permit       string    `gorm:"-" json:"permit"`
	VerifyKey    string    `gorm:"-" json:"verify_key"`
}

type ProductionEvent struct {
	ID           string    `gorm:"type:uuid;primaryKey" json:"event_id"`
	TaskID       string    `gorm:"type:uuid;index" json:"task_id"`
	EpisodeID    *string   `gorm:"type:uuid" json:"episode_id,omitempty"`
	GenerationID *string   `gorm:"type:uuid;uniqueIndex:production_event_sequence" json:"generation_id,omitempty"`
	Sequence     int       `gorm:"uniqueIndex:production_event_sequence" json:"local_seq,omitempty"`
	State        string    `gorm:"size:24" json:"state"`
	Stage        string    `gorm:"size:40" json:"stage"`
	Reason       string    `gorm:"size:500" json:"reason,omitempty"`
	CreatedAt    time.Time `gorm:"index" json:"created_at"`
}

type ProviderModel struct {
	Capability       string `json:"capability"`
	Model            string `json:"model"`
	Version          string `json:"version"`
	ExecutionAdapter string `json:"execution_adapter,omitempty"`
}

type AIProvider struct {
	ID                   string          `gorm:"type:uuid;primaryKey" json:"provider_id"`
	Name                 string          `gorm:"size:80;uniqueIndex" json:"name"`
	Adapter              string          `gorm:"size:60" json:"adapter"`
	SecretRef            string          `gorm:"size:80" json:"-"`
	Endpoint             string          `gorm:"size:500" json:"endpoint,omitempty"`
	Region               string          `gorm:"size:32" json:"region,omitempty"`
	EraseMode            string          `gorm:"size:16" json:"erase_mode,omitempty"`
	ExplicitCapabilities bool            `gorm:"not null;default:false" json:"explicit_capabilities"`
	ExplicitModels       bool            `gorm:"not null;default:false" json:"explicit_models"`
	SealedToken          []byte          `json:"-"`
	Models               []ProviderModel `gorm:"serializer:json" json:"models"`
	ModelCosts           []AIModelCost   `gorm:"serializer:json" json:"model_costs"`
	Priority             int             `json:"priority"`
	Preferred            bool            `gorm:"not null;default:false" json:"preferred"`
	PreferredSpeech      bool            `gorm:"not null;default:false" json:"preferred_speech"`
	Concurrency          int             `json:"concurrency"`
	TimeoutSeconds       int             `json:"timeout_seconds"`
	Enabled              bool            `gorm:"index" json:"enabled"`
	Health               string          `gorm:"size:32" json:"health"`
	CheckedAt            *time.Time      `json:"checked_at"`
	Revision             int             `json:"revision"`
	CreatedAt            time.Time       `gorm:"index" json:"created_at"`
}

type AIJob struct {
	ID                     string           `gorm:"type:uuid;primaryKey" json:"job_id"`
	TaskID                 string           `gorm:"type:uuid;index" json:"task_id"`
	EpisodeID              string           `gorm:"type:uuid;index" json:"episode_id"`
	LicenseID              string           `gorm:"type:uuid;index" json:"license_id"`
	ProviderID             string           `gorm:"type:uuid;index" json:"provider_id,omitempty"`
	Capability             string           `gorm:"size:32;index" json:"capability"`
	Model                  string           `gorm:"size:80" json:"model,omitempty"`
	ModelVersion           string           `gorm:"size:60" json:"model_version,omitempty"`
	ProviderRevision       int              `json:"provider_revision,omitempty"`
	Adapter                string           `gorm:"size:60" json:"-"`
	ExecutionAdapter       string           `gorm:"size:60" json:"execution_adapter,omitempty"`
	State                  string           `gorm:"size:24;index" json:"state"`
	Unit                   string           `gorm:"size:12" json:"unit"`
	Amount                 int64            `json:"amount"`
	ReservationID          *string          `gorm:"type:uuid" json:"reservation_id,omitempty"`
	PriceID                string           `gorm:"type:uuid" json:"price_id"`
	PriceVersion           string           `gorm:"size:100" json:"price_version"`
	Input                  []byte           `json:"-"`
	AssetIDs               []string         `gorm:"serializer:json" json:"-"`
	ArtifactRef            string           `gorm:"size:180" json:"artifact_ref,omitempty"`
	ArtifactSHA256         string           `gorm:"size:64" json:"artifact_sha256,omitempty"`
	ArtifactBytes          int64            `json:"artifact_bytes,omitempty"`
	StorageVersion         string           `json:"-"`
	ResultFileID           *string          `gorm:"type:uuid;index" json:"result_file_id,omitempty"`
	ResultAttemptID        string           `gorm:"size:36" json:"-"`
	SettledAmount          *int64           `json:"settled_amount,omitempty"`
	CostMinor              *int64           `json:"provider_cost_minor,omitempty"`
	Currency               string           `gorm:"size:3" json:"currency,omitempty"`
	Billing                *AIBillingBudget `gorm:"serializer:json" json:"-"`
	CostRate               *AIModelCost     `gorm:"serializer:json" json:"-"`
	EstimatedRevenueMicros *int64           `json:"estimated_revenue_micros,omitempty"`
	EstimatedCostMicros    *int64           `json:"estimated_cost_micros,omitempty"`
	UsageCostMicros        *int64           `json:"usage_cost_micros,omitempty"`
	RevenueMicros          *int64           `json:"revenue_micros,omitempty"`
	CostMicros             *int64           `json:"cost_micros,omitempty"`
	MarginMicros           *int64           `json:"margin_micros,omitempty"`
	CostSource             string           `gorm:"size:24" json:"cost_source,omitempty"`
	Usage                  *AIUsage         `gorm:"serializer:json" json:"usage,omitempty"`
	InputDurationMS        int64            `json:"-"`
	InputProbeBytes        int64            `gorm:"not null;default:0" json:"input_probe_bytes,omitempty"`
	ProviderResult         []byte           `json:"-"`                               // Encrypted, short-lived direct download receipt.
	DramaCacheKey          string           `gorm:"size:64;index" json:"-"`          // Verified video and analysis settings for new archive jobs.
	DramaCacheReadyAt      *time.Time       `gorm:"index" json:"-"`                  // Cache replay is released by the queue after this time.
	DramaRefresh           bool             `gorm:"not null;default:false" json:"-"` // A short-window, paid re-analysis.
	Revision               int              `json:"revision"`
	CreatedAt              time.Time        `gorm:"index" json:"created_at"`
	UpdatedAt              time.Time        `gorm:"index" json:"updated_at"`
}

type AIAttempt struct {
	ID                 string    `gorm:"type:uuid;primaryKey" json:"attempt_id"`
	JobID              string    `gorm:"type:uuid;uniqueIndex:ai_attempt_number" json:"job_id"`
	Number             int       `gorm:"uniqueIndex:ai_attempt_number" json:"number"`
	State              string    `gorm:"size:24" json:"state"`
	ProviderJobID      string    `gorm:"size:180" json:"provider_job_id,omitempty"`
	ProviderState      *string   `gorm:"size:24" json:"provider_state,omitempty"` // Allowlisted upstream status, independent of job state.
	SubmitStarted      bool      `gorm:"not null;default:false" json:"-"`
	LastError          string    `gorm:"size:80" json:"last_error,omitempty"`
	ProviderDiagnostic string    `gorm:"size:80" json:"provider_diagnostic,omitempty"`
	ProviderHTTPStatus int       `json:"provider_http_status,omitempty"`
	NextCheck          time.Time `gorm:"index" json:"next_check_at"`
	Deadline           time.Time `json:"deadline_at"`
	PollCount          int       `gorm:"not null;default:0" json:"-"`
	CreatedAt          time.Time `json:"created_at"`
	UpdatedAt          time.Time `json:"updated_at"`
}

type AIPriceVersion struct {
	ID          string     `gorm:"type:uuid;primaryKey" json:"price_id"`
	Capability  string     `gorm:"size:32;uniqueIndex:ai_price_version;not null" json:"capability"`
	Version     string     `gorm:"size:50;uniqueIndex:ai_price_version;not null" json:"version"`
	Unit        string     `gorm:"size:12" json:"unit"`
	Amount      int64      `json:"amount"`
	Meter       string     `gorm:"size:16" json:"meter"`
	PriceMicros *int64     `json:"price_micros,omitempty"`
	State       string     `gorm:"size:16;index" json:"state"`
	EffectiveAt *time.Time `gorm:"index" json:"effective_at"`
	Revision    int        `json:"revision"`
	CreatedAt   time.Time  `gorm:"index" json:"created_at"`
}

type AIQuote struct {
	ID               string           `gorm:"type:uuid;primaryKey" json:"quote_id"`
	TaskID           string           `gorm:"type:uuid;index" json:"task_id"`
	EpisodeID        string           `gorm:"type:uuid" json:"episode_id"`
	LicenseID        string           `gorm:"type:uuid;index" json:"-"`
	ProviderID       *string          `gorm:"type:uuid" json:"-"`
	ProviderRevision int              `json:"-"`
	Model            ProviderModel    `gorm:"serializer:json" json:"-"`
	Capability       string           `gorm:"size:32" json:"capability,omitempty"`
	Meter            string           `gorm:"size:16" json:"meter,omitempty"`
	Billing          *AIBillingBudget `gorm:"serializer:json" json:"-"`
	PriceID          string           `gorm:"type:uuid" json:"price_id"`
	PriceVersion     string           `gorm:"size:100" json:"price_version"`
	Unit             string           `gorm:"size:12" json:"unit"`
	Amount           int64            `json:"amount"`
	Input            []byte           `json:"-"`
	AssetIDs         []string         `gorm:"serializer:json" json:"-"`
	InputDigest      string           `gorm:"size:64" json:"-"`
	JobID            *string          `gorm:"type:uuid" json:"-"`
	DramaReuse       bool             `gorm:"not null;default:false" json:"-"` // Zero-cost snapshot; it never authorizes an upstream request.
	DramaLookupKey   string           `gorm:"size:64" json:"-"`                // Validated source digest and provider settings for a quote without an upload.
	DramaJoinJobID   *string          `gorm:"type:uuid" json:"-"`              // Job still active when this quote was issued.
	ExpiresAt        time.Time        `gorm:"index" json:"expires_at"`
}

type ReconciliationCase struct {
	ID                string    `gorm:"type:uuid;primaryKey" json:"case_id"`
	JobID             string    `gorm:"type:uuid;uniqueIndex" json:"job_id"`
	TaskID            string    `gorm:"type:uuid;index" json:"task_id"`
	LicenseID         string    `gorm:"type:uuid;index" json:"license_id"`
	OriginalEntryID   *string   `gorm:"type:uuid;index" json:"original_entry_id,omitempty"`
	ResolutionEntryID *string   `gorm:"type:uuid" json:"resolution_entry_id,omitempty"`
	State             string    `gorm:"size:16;index" json:"state"`
	Cause             string    `gorm:"size:40;index" json:"cause"`
	Resolution        string    `gorm:"size:24" json:"resolution,omitempty"`
	Reason            string    `gorm:"size:500" json:"reason,omitempty"`
	Reviewer          string    `gorm:"size:64" json:"reviewer,omitempty"`
	Revision          int       `json:"revision"`
	CreatedAt         time.Time `gorm:"index" json:"created_at"`
	UpdatedAt         time.Time `gorm:"index" json:"updated_at"`
}
