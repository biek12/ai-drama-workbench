package licensing

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const aiMoneyUnit = "cny_micros"
const maxBalanceGrantMicros = int64(1000000000000)

type AIBalanceGrant struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"grant_id"`
	WalletID  string    `gorm:"type:uuid;index;not null" json:"wallet_id"`
	SourceID  string    `gorm:"type:uuid;uniqueIndex:ai_balance_grant_source" json:"-"`
	Kind      string    `gorm:"size:24;uniqueIndex:ai_balance_grant_source" json:"kind"`
	Amount    int64     `json:"amount"`
	Available int64     `json:"available"`
	Reserved  int64     `json:"reserved"`
	ExpiresAt time.Time `gorm:"index;not null" json:"expires_at"`
	CreatedAt time.Time `json:"created_at"`
}

type AIBalanceAllocation struct {
	JobID    string `gorm:"type:uuid;primaryKey"`
	GrantID  string `gorm:"type:uuid;primaryKey"`
	Position int
	Reserved int64
	Consumed int64
}

func validBalanceGrant(amount int64) bool {
	return amount >= 0 && amount <= maxBalanceGrantMicros && amount%10000 == 0
}

func aiWallet(tx *gorm.DB, licenseID string) (LicenseWallet, error) {
	var wallet LicenseWallet
	scope := lock(tx).Where("license_id = ? AND unit = ?", licenseID, aiMoneyUnit)
	if err := scope.Session(&gorm.Session{}).Take(&wallet).Error; !errors.Is(err, gorm.ErrRecordNotFound) {
		return wallet, err
	}
	wallet = LicenseWallet{ID: newID(), LicenseID: licenseID, Unit: aiMoneyUnit}
	result := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "license_id"}, {Name: "unit"}}, DoNothing: true}).Create(&wallet)
	if result.Error != nil || result.RowsAffected == 1 {
		return wallet, result.Error
	}
	wallet = LicenseWallet{}
	err := scope.Take(&wallet).Error
	return wallet, err
}

func creditAIBalance(tx *gorm.DB, wallet LicenseWallet, kind, source, plan string, amount int64, expires, now time.Time) (LicenseLedgerEntry, error) {
	grant := AIBalanceGrant{ID: newID(), WalletID: wallet.ID, Kind: kind, SourceID: source,
		Amount: amount, Available: amount, ExpiresAt: expires, CreatedAt: now}
	entry := LicenseLedgerEntry{ID: newID(), WalletID: wallet.ID, LicenseID: wallet.LicenseID, Unit: aiMoneyUnit, Kind: kind,
		AvailableDelta: amount, SourceID: source, PlanVersion: plan, BalanceGrantID: &grant.ID, CreatedAt: now}
	if err := tx.Create(&grant).Error; err != nil {
		return entry, err
	}
	return entry, tx.Create(&entry).Error
}

func expireAIGrant(tx *gorm.DB, wallet LicenseWallet, grant *AIBalanceGrant, now time.Time) error {
	if grant.Available == 0 || now.Before(grant.ExpiresAt) {
		return nil
	}
	entry := LicenseLedgerEntry{ID: newID(), WalletID: wallet.ID, LicenseID: wallet.LicenseID, Unit: aiMoneyUnit,
		Kind: "expire", AvailableDelta: -grant.Available, SourceID: grant.ID, BalanceGrantID: &grant.ID, CreatedAt: now}
	if err := tx.Create(&entry).Error; err != nil {
		return err
	}
	grant.Available = 0
	return tx.Model(grant).Update("available", 0).Error
}

func (s *Service) expireAIBalances(ctx context.Context) error {
	db := s.db.WithContext(ctx)
	now := time.Now().UTC()
	var ids []string
	if err := db.Model(&AIBalanceGrant{}).Where("expires_at <= ? AND available > 0", now).
		Distinct("wallet_id").Order("wallet_id").Pluck("wallet_id", &ids).Error; err != nil {
		return err
	}
	for _, id := range ids {
		if err := db.Transaction(func(tx *gorm.DB) error {
			var wallet LicenseWallet
			if err := lock(tx).Where("id = ?", id).Take(&wallet).Error; err != nil {
				return err
			}
			var grants []AIBalanceGrant
			if err := tx.Where("wallet_id = ? AND expires_at <= ? AND available > 0", id, now).Find(&grants).Error; err != nil {
				return err
			}
			for i := range grants {
				if err := expireAIGrant(tx, wallet, &grants[i], now); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return err
		}
	}
	return nil
}

func reserveAIBalance(tx *gorm.DB, wallet LicenseWallet, job AIJob, now time.Time) error {
	var grants []AIBalanceGrant
	if err := tx.Where("wallet_id = ? AND expires_at > ? AND available > 0", wallet.ID, now).
		Order("expires_at ASC, created_at ASC, id ASC").Find(&grants).Error; err != nil {
		return err
	}
	left := job.Amount
	for i, grant := range grants {
		amount := min(left, grant.Available)
		allocation := AIBalanceAllocation{JobID: job.ID, GrantID: grant.ID, Position: i + 1, Reserved: amount}
		if err := tx.Create(&allocation).Error; err != nil {
			return err
		}
		if err := tx.Model(&grant).Updates(map[string]any{"available": grant.Available - amount, "reserved": grant.Reserved + amount}).Error; err != nil {
			return err
		}
		left -= amount
		if left == 0 {
			return nil
		}
	}
	return &fault{409, "INSUFFICIENT_QUOTA", "AI 余额不足"}
}

func finishAIBalance(tx *gorm.DB, wallet LicenseWallet, job AIJob, amount int64, refund bool, now time.Time) error {
	var allocations []AIBalanceAllocation
	if err := tx.Where("job_id = ?", job.ID).Order("position").Find(&allocations).Error; err != nil {
		return err
	}
	left, reserved, refunded := amount, int64(0), int64(0)
	for _, allocation := range allocations {
		var grant AIBalanceGrant
		if err := tx.Where("id = ? AND wallet_id = ?", allocation.GrantID, wallet.ID).Take(&grant).Error; err != nil {
			return err
		}
		if refund {
			grant.Available += allocation.Consumed
			refunded += allocation.Consumed
		} else {
			used := min(left, allocation.Reserved)
			if allocation.Reserved > grant.Reserved {
				return errConflict
			}
			grant.Available += allocation.Reserved - used
			grant.Reserved -= allocation.Reserved
			reserved += allocation.Reserved
			left -= used
			if err := tx.Model(&allocation).Update("consumed", used).Error; err != nil {
				return err
			}
		}
		if err := tx.Model(&grant).Updates(map[string]any{"available": grant.Available, "reserved": grant.Reserved}).Error; err != nil {
			return err
		}
		if err := expireAIGrant(tx, wallet, &grant, now); err != nil {
			return err
		}
	}
	if refund && refunded != amount || !refund && (reserved != job.Amount || left != 0) {
		return errConflict
	}
	return nil
}
