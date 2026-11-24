package licensing

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
	"gorm.io/gorm"
)

func TestAIBalanceGrantExpiry(t *testing.T) {
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "balance.db"), MaxOpenConns: 1})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sql.Close() })
	if err := db.AutoMigrate(&LicenseWallet{}, &LicenseLedgerEntry{}, &AIBalanceGrant{}, &AIBalanceAllocation{}); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	cardExpiry, rechargeExpiry := now.Add(-time.Hour), now.Add(time.Hour)
	licenseID := newID()
	var grantCard, grantRecharge AIBalanceGrant
	transact := func(action func(*gorm.DB, LicenseWallet) error) error {
		return db.Transaction(func(tx *gorm.DB) error {
			wallet, err := aiWallet(tx, licenseID)
			if err != nil {
				return err
			}
			return action(tx, wallet)
		})
	}
	olderJob := AIJob{ID: newID(), Amount: 7000000}
	if err := transact(func(tx *gorm.DB, wallet LicenseWallet) error {
		issuedAt := now.Add(-2 * time.Hour)
		card, err := creditAIBalance(tx, wallet, "activation_grant", licenseID, "month", 5000000, cardExpiry, issuedAt)
		if err != nil {
			return err
		}
		recharge, err := creditAIBalance(tx, wallet, "redemption", newID(), "top-up", 6000000, rechargeExpiry, issuedAt)
		if err != nil {
			return err
		}
		grantCard.ID, grantRecharge.ID = *card.BalanceGrantID, *recharge.BalanceGrantID
		return reserveAIBalance(tx, wallet, olderJob, issuedAt)
	}); err != nil {
		t.Fatal(err)
	}
	if err := transact(func(tx *gorm.DB, wallet LicenseWallet) error {
		return reserveAIBalance(tx, wallet, AIJob{ID: newID(), Amount: 4000001}, now)
	}); err == nil {
		t.Fatal("overdraw succeeded")
	}
	if err := transact(func(tx *gorm.DB, wallet LicenseWallet) error {
		// An in-flight job retains its original reservation after the grant expires.
		return finishAIBalance(tx, wallet, olderJob, 6000000, false, now)
	}); err != nil {
		t.Fatal(err)
	}
	if err := transact(func(tx *gorm.DB, wallet LicenseWallet) error {
		return finishAIBalance(tx, wallet, olderJob, 6000000, true, now)
	}); err != nil {
		t.Fatal(err)
	}
	for _, grant := range []*AIBalanceGrant{&grantCard, &grantRecharge} {
		if err := db.Take(grant, "id = ?", grant.ID).Error; err != nil {
			t.Fatal(err)
		}
	}
	if grantCard.Available != 0 || grantCard.Reserved != 0 ||
		grantRecharge.Available != 6000000 || grantRecharge.Reserved != 0 || !grantRecharge.ExpiresAt.Equal(rechargeExpiry) {
		t.Fatalf("refund changed grant eligibility: card=%+v recharge=%+v", grantCard, grantRecharge)
	}
	var expired LicenseLedgerEntry
	if err := db.Where("kind = ? AND balance_grant_id = ?", "expire", grantCard.ID).Take(&expired).Error; err != nil || expired.AvailableDelta != -5000000 {
		t.Fatalf("expired refund did not leave an expiry entry: %+v %v", expired, err)
	}
	// A later read sees an expired top-up immediately, even before the sweep posts the entry.
	if err := db.Model(&grantRecharge).Update("expires_at", cardExpiry).Error; err != nil {
		t.Fatal(err)
	}
	wallets, err := walletSummary(db, licenseID)
	if err != nil || len(wallets) != 1 || wallets[0].Available != 0 {
		t.Fatalf("expired top-up remained visible as spendable: %+v %v", wallets, err)
	}
	service := New(db, [32]byte{})
	for range 2 {
		if err := service.expireAIBalances(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Where("kind = ? AND balance_grant_id = ? AND id <> ?", "expire", grantCard.ID, expired.ID).
		Take(&LicenseLedgerEntry{}).Error; !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("expiry was posted twice: %v", err)
	}
	var expiryCount int64
	if err := db.Model(&LicenseLedgerEntry{}).Where("kind = ?", "expire").Count(&expiryCount).Error; err != nil || expiryCount != 2 {
		t.Fatalf("expiry sweep did not post exactly one entry per grant: %d %v", expiryCount, err)
	}
}
