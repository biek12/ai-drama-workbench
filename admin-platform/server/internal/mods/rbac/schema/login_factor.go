package schema

import "github.com/LyricTian/gin-admin/v10/internal/config"

type LoginFactor struct {
	UserID   string `gorm:"size:20;primaryKey"`
	Secret   []byte `gorm:"not null"`
	LastStep int64  `gorm:"not null"`
}

func (*LoginFactor) TableName() string { return config.C.FormatTableName("login_factor") }

type LoginChallengeRecord struct {
	TokenHash  string `gorm:"size:64;primaryKey"`
	UserID     string `gorm:"size:20;not null"`
	Credential string `gorm:"size:64;not null"`
	ExpiresAt  int64  `gorm:"index;not null"`
	Attempts   int    `gorm:"not null"`
}

func (*LoginChallengeRecord) TableName() string {
	return config.C.FormatTableName("login_challenge")
}

type LoginRate struct {
	Bucket    string `gorm:"size:100;primaryKey"`
	ExpiresAt int64  `gorm:"index;not null"`
	Attempts  int    `gorm:"not null"`
}

func (*LoginRate) TableName() string { return config.C.FormatTableName("login_rate") }
