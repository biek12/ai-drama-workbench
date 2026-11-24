package schema

type Captcha struct {
	CaptchaID string `json:"captcha_id"` // Captcha ID
}

type LoginForm struct {
	Phone    string `json:"phone" binding:"required,max=20"`
	Password string `json:"password" binding:"required,max=72"`
}

type VerifyLoginForm struct {
	Challenge string `json:"challenge" binding:"required,len=43"`
	Code      string `json:"code" binding:"required,len=6,numeric"`
}

type LoginChallenge struct {
	Token     string `json:"challenge"`
	ExpiresIn int    `json:"expires_in"`
	Secret    string `json:"secret,omitempty"`
	OTPAuth   string `json:"otpauth,omitempty"`
}

type UpdateLoginPassword struct {
	OldPassword string `json:"old_password" binding:"required,max=72"`
	NewPassword string `json:"new_password" binding:"required,max=72"`
}

type LoginToken struct {
	AccessToken string `json:"access_token"` // Access token (JWT)
	TokenType   string `json:"token_type"`   // Token type (Usage: Authorization=${token_type} ${access_token})
	ExpiresAt   int64  `json:"expires_at"`   // Expired time (Unit: second)
}

type UpdateCurrentUser struct {
	Name   string `json:"name" binding:"required,max=64"` // Name of user
	Phone  string `json:"phone" binding:"max=32"`         // Phone number of user
	Email  string `json:"email" binding:"max=128"`        // Email of user
	Remark string `json:"remark" binding:"max=1024"`      // Remark of user
}
