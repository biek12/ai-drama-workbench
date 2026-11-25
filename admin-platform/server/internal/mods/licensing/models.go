package licensing

import (
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type LicenseBatch struct {
	ID              string     `gorm:"type:uuid;primaryKey" json:"batch_id"`
	PlanVersionID   string     `gorm:"type:uuid;index;not null" json:"plan_version_id"`
	Plan            string     `gorm:"size:100;not null" json:"plan_version"`
	Quantity        int        `json:"quantity"`
	DurationDays    int        `json:"duration_days"`
	DeviceLimit     int        `json:"device_limit"`
	EraseMS         int64      `gorm:"column:erase_ms" json:"erase_ms"`
	AIPoints        int64      `gorm:"column:ai_points" json:"ai_point"`
	SalePriceMicros *int64     `json:"sale_price_micros,omitempty"`
	AIBalanceMicros *int64     `json:"ai_balance_micros,omitempty"`
	ActivateBy      time.Time  `json:"activate_by"`
	Frozen          bool       `json:"frozen"`
	Revision        int        `json:"revision"`
	ExportUntil     time.Time  `gorm:"index" json:"export_until"`
	ExportedAt      *time.Time `json:"exported_at"`
	ExportPayload   []byte     `json:"-"`
	CreatedBy       string     `gorm:"size:40;uniqueIndex:license_batch_request" json:"created_by"`
	RequestKey      string     `gorm:"type:uuid;uniqueIndex:license_batch_request" json:"-"`
	RequestDigest   string     `gorm:"size:64" json:"-"`
	CreatedAt       time.Time  `json:"created_at"`
}

type LicenseCard struct {
	ID          string     `gorm:"type:uuid;primaryKey" json:"license_id"`
	BatchID     string     `gorm:"type:uuid;index;not null" json:"batch_id"`
	KeyDigest   string     `gorm:"size:64;uniqueIndex;not null" json:"-"`
	Masked      string     `gorm:"size:32;index" json:"masked_license"`
	Frozen      bool       `json:"frozen"`
	Revoked     bool       `json:"revoked"`
	ActivatedAt *time.Time `json:"activated_at"`
	ValidUntil  *time.Time `gorm:"index" json:"valid_until"`
	Revision    int        `json:"revision"`
	CreatedAt   time.Time  `json:"created_at"`
}

type LicenseCardSecret struct {
	LicenseID  string `gorm:"type:uuid;primaryKey"`
	Salt       []byte `gorm:"not null"`
	Ciphertext []byte `gorm:"not null"`
}

type LicenseDevice struct {
	ID           string     `gorm:"type:uuid;primaryKey" json:"device_id"`
	LicenseID    string     `gorm:"type:uuid;index:license_device_key;not null" json:"license_id"`
	KeyID        string     `gorm:"type:uuid;index;not null" json:"device_key_id"`
	PublicKey    string     `gorm:"size:64;index:license_device_key;not null" json:"-"`
	Summary      string     `gorm:"size:80" json:"device_summary"`
	DeviceCode   string     `gorm:"size:32;index" json:"device_code,omitempty"`
	CodeSource   string     `gorm:"size:16" json:"-"`
	BoardMaker   string     `gorm:"size:120" json:"-"`
	BoardModel   string     `gorm:"size:120" json:"-"`
	BoardVersion string     `gorm:"size:120" json:"-"`
	LastIP       string     `gorm:"size:45" json:"-"`
	SystemInfo   []byte     `json:"-"`
	BoundAt      time.Time  `json:"bound_at"`
	LastVerified time.Time  `json:"last_verified_at"`
	UnboundAt    *time.Time `json:"unbound_at"`
	Revision     int        `json:"revision"`
}

type LicenseChallenge struct {
	ID        string    `gorm:"type:uuid;primaryKey"`
	Purpose   string    `gorm:"size:12;not null"`
	Nonce     string    `gorm:"size:64;not null"`
	PublicKey string    `gorm:"size:64;not null"`
	ExpiresAt time.Time `gorm:"index"`
}

type LicenseSecureRequest struct {
	ID        string    `gorm:"size:64;primaryKey"`
	ExpiresAt time.Time `gorm:"index;not null"`
}

type LicenseSession struct {
	ID             string    `gorm:"type:uuid;primaryKey" json:"session_id"`
	DeviceID       string    `gorm:"type:uuid;uniqueIndex;not null" json:"device_id"`
	AccessDigest   string    `gorm:"size:64;uniqueIndex;not null" json:"-"`
	RefreshDigest  string    `gorm:"size:64;uniqueIndex;not null" json:"-"`
	PreviousDigest string    `gorm:"size:64;index" json:"-"`
	PreviousUntil  time.Time `json:"-"`
	AccessUntil    time.Time `json:"expires_at"`
	RefreshUntil   time.Time `gorm:"index" json:"-"`
}

type LicenseUnbind struct {
	ID          string    `gorm:"type:uuid;primaryKey" json:"unbind_request_id"`
	LicenseID   string    `gorm:"type:uuid;index;not null" json:"license_id"`
	DeviceID    string    `gorm:"type:uuid;index;not null" json:"device_id"`
	State       string    `gorm:"size:12;index" json:"state"`
	Reason      string    `gorm:"size:500" json:"reason"`
	Outcome     string    `gorm:"size:500" json:"outcome"`
	ReviewedBy  string    `gorm:"size:40" json:"reviewed_by"`
	Revision    int       `json:"revision"`
	RequestKey  string    `gorm:"type:uuid;uniqueIndex:license_unbind_request" json:"-"`
	ApplicantID string    `gorm:"type:uuid;uniqueIndex:license_unbind_request" json:"-"`
	CreatedAt   time.Time `gorm:"index" json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type LicenseEvent struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"event_id"`
	SubjectID string    `gorm:"type:uuid;index;not null" json:"subject_id"`
	Actor     string    `gorm:"size:64" json:"actor"`
	Action    string    `gorm:"size:40" json:"action"`
	Reason    string    `gorm:"size:500" json:"reason"`
	Before    string    `gorm:"size:64" json:"before"`
	After     string    `gorm:"size:64" json:"after"`
	ObjectRef string    `gorm:"size:64" json:"object_ref,omitempty"`
	RequestID string    `gorm:"type:uuid" json:"request_id"`
	CreatedAt time.Time `gorm:"index" json:"created_at"`
}

type LicenseWallet struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"wallet_id"`
	LicenseID string    `gorm:"type:uuid;uniqueIndex:license_wallet_unit;not null" json:"license_id"`
	Unit      string    `gorm:"size:12;uniqueIndex:license_wallet_unit;not null" json:"unit"`
	CreatedAt time.Time `json:"created_at"`
}

type LicenseLedgerEntry struct {
	ID             string    `gorm:"type:uuid;primaryKey" json:"entry_id"`
	WalletID       string    `gorm:"type:uuid;index;not null" json:"wallet_id"`
	LicenseID      string    `gorm:"type:uuid;index;not null" json:"license_id"`
	Unit           string    `gorm:"size:12" json:"unit"`
	Kind           string    `gorm:"size:24" json:"kind"`
	AvailableDelta int64     `json:"available_delta"`
	ReservedDelta  int64     `json:"reserved_delta"`
	ConsumedDelta  int64     `json:"consumed_delta"`
	TaskID         *string   `gorm:"type:uuid;index" json:"task_id,omitempty"`
	SubtaskID      *string   `gorm:"type:uuid;index" json:"subtask_id,omitempty"`
	SourceID       string    `gorm:"type:uuid;index" json:"source_id"`
	PlanVersion    string    `gorm:"size:100" json:"plan_version"`
	BalanceGrantID *string   `gorm:"type:uuid;index" json:"balance_grant_id,omitempty"`
	CreatedAt      time.Time `gorm:"index" json:"created_at"`
}

type cardView struct {
	LicenseCard
	Plan         string    `json:"plan_version"`
	State        string    `json:"state"`
	ActivateBy   time.Time `json:"activate_by"`
	DeviceLimit  int       `json:"device_limit"`
	BatchFrozen  bool      `json:"batch_frozen"`
	BindingCount *int64    `json:"binding_count,omitempty"`
	Actions      []string  `json:"allowed_actions" gorm:"-"`
}

func cardState(card LicenseCard, batch LicenseBatch, now time.Time) string {
	switch {
	case card.Revoked:
		return "revoked"
	case card.Frozen || batch.Frozen:
		return "frozen"
	case card.ValidUntil == nil && !now.Before(batch.ActivateBy):
		return "activation_expired"
	case card.ValidUntil == nil:
		return "unused"
	case !now.Before(*card.ValidUntil):
		return "expired"
	default:
		return "active"
	}
}

func viewCard(card LicenseCard, batch LicenseBatch, now time.Time) cardView {
	state := cardState(card, batch, now)
	actions := []string{"query", "switch"}
	if state == "active" {
		actions = append(actions, "request_unbind")
	}
	return cardView{LicenseCard: card, Plan: batch.Plan, State: state, ActivateBy: batch.ActivateBy, DeviceLimit: batch.DeviceLimit, BatchFrozen: batch.Frozen, Actions: actions}
}

type deviceView struct {
	LicenseDevice
	State   string `json:"state" gorm:"-"`
	Current bool   `json:"is_current" gorm:"-"`
}

func viewDevice(device LicenseDevice, current string) deviceView {
	state := "bound"
	if device.UnboundAt != nil {
		state = "unbound"
	}
	return deviceView{device, state, device.ID == current}
}

func lock(tx *gorm.DB) *gorm.DB {
	return tx.Clauses(clause.Locking{Strength: "UPDATE"})
}
