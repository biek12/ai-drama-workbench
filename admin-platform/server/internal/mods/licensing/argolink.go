package licensing

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

const (
	argoLink             = "ARGOLINK"
	magi2Model           = "magi-2"
	argolinkPollInterval = 10 * time.Second
	magi2ReferenceBytes  = 20 << 20
)

type magi2Reference struct {
	URL string `json:"url"`
}

type magi2Request struct {
	Model           string           `json:"model"`
	Prompt          string           `json:"prompt"`
	Duration        int64            `json:"duration"`
	Resolution      string           `json:"resolution"`
	AspectRatio     string           `json:"aspect_ratio,omitempty"`
	GenerateAudio   *bool            `json:"generate_audio,omitempty"`
	ReferenceImages []magi2Reference `json:"reference_images,omitempty"`
}

type argolinkError struct {
	Code string `json:"code"`
}

type argolinkJob struct {
	RequestID string        `json:"request_id"`
	Status    string        `json:"status"`
	Error     argolinkError `json:"error"`
	Usage     *struct {
		OutputSeconds         int64 `json:"output_seconds"`
		ReferenceVideoSeconds int64 `json:"reference_video_seconds"`
		BilledSeconds         int64 `json:"billed_seconds"`
	} `json:"usage"`
}

func newMagi2Request(raw json.RawMessage, assets []CloudAsset) (magi2Request, error) {
	var input struct {
		Prompt        string `json:"prompt"`
		DurationMS    int64  `json:"duration_ms"`
		AspectRatio   string `json:"aspect_ratio"`
		GenerateAudio *bool  `json:"generate_audio"`
	}
	if json.Unmarshal(raw, &input) != nil || !boundedText(input.Prompt, 4000) {
		return magi2Request{}, bad("请检查 MAGI-2 的提示词和视频参数")
	}
	if input.DurationMS < 4000 || input.DurationMS > 30000 || input.DurationMS%1000 != 0 {
		return magi2Request{}, bad("ArgoLink MAGI-2 的生成时长须为 4 至 30 秒的整数")
	}
	if input.AspectRatio != "" && !slices.Contains([]string{"16:9", "4:3", "1:1", "3:4", "9:16", "21:9"}, input.AspectRatio) {
		return magi2Request{}, bad("ArgoLink MAGI-2 支持 16:9、4:3、1:1、3:4、9:16、21:9")
	}
	if len(assets) > 1 || len(assets) == 1 && !magi2Image(assets[0]) {
		return magi2Request{}, bad("工作台可为 ArgoLink MAGI-2 提供一张 PNG 或 JPEG 参考图")
	}
	return magi2Request{
		Model: magi2Model, Prompt: strings.TrimSpace(input.Prompt), Duration: input.DurationMS / 1000,
		Resolution: "1080p", AspectRatio: input.AspectRatio, GenerateAudio: input.GenerateAudio,
	}, nil
}

func magi2Image(asset CloudAsset) bool {
	return asset.Purpose == "reference_image" && asset.SizeBytes > 0 && asset.SizeBytes <= magi2ReferenceBytes &&
		(asset.ContentType == "image/png" || asset.ContentType == "image/jpeg")
}

func (s *Service) prepareMagi2(ctx context.Context, endpoint *url.URL, key string, job AIJob) (magi2Request, string) {
	tx := s.db.WithContext(ctx)
	assets, err := s.files.readyInputs(tx, job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil {
		return magi2Request{}, "input_storage_unavailable"
	}
	input, err := newMagi2Request(job.Input, assets)
	if err != nil {
		return input, "argolink_invalid_input"
	}
	if len(assets) == 0 {
		return input, ""
	}
	asset := assets[0]
	image, ok := s.readMagi2Reference(ctx, asset)
	if !ok {
		return input, "input_storage_unavailable"
	}
	link, diagnostic := s.uploadMagi2Image(ctx, endpoint, key, asset.ContentType, image)
	if diagnostic != "" {
		return input, diagnostic
	}
	input.ReferenceImages = []magi2Reference{{URL: link}}
	return input, ""
}

func (s *Service) readMagi2Reference(ctx context.Context, asset CloudAsset) ([]byte, bool) {
	store, err := s.files.storageFor(s.db.WithContext(ctx), asset)
	if err != nil {
		return nil, false
	}
	object, err := store.read(ctx, asset.storageKey(), asset.StorageVersion)
	if err != nil {
		return nil, false
	}
	defer object.Close()
	image, err := io.ReadAll(io.LimitReader(contextFileReader{ctx, object}, asset.SizeBytes+1))
	digest := sha256.Sum256(image)
	return image, err == nil && int64(len(image)) == asset.SizeBytes && hex.EncodeToString(digest[:]) == asset.SHA256
}

func signedVideoMediaURL(value string) (*url.URL, bool) {
	u, err := url.Parse(value)
	if err != nil {
		return nil, false
	}
	// Validate the destination without changing the signature in its query string.
	location := *u
	location.RawQuery, location.ForceQuery = "", false
	_, ok := connectionURL(location.String())
	return u, ok
}

func videoDownloadRedirect(request *http.Request, via []*http.Request) error {
	if _, ok := signedVideoMediaURL(request.URL.String()); !ok || len(via) > 5 {
		return http.ErrUseLastResponse
	}
	if request.URL.Host != via[0].URL.Host {
		request.Header.Del("Authorization")
	}
	return nil
}

func argolinkBearer(req *http.Request, apiKey string) {
	req.Header.Set("Authorization", "Bearer "+apiKey)
}

func (s *Service) argolinkJSON(ctx context.Context, method string, endpoint *url.URL, key string, payload, output any) (int, string) {
	request, err := nativeJSONRequest(ctx, method, endpoint, payload)
	if err != nil {
		return 0, "configuration_invalid"
	}
	argolinkBearer(request, key)
	response, err := s.externalHTTP.Do(request)
	if err != nil {
		return 0, "provider_unreachable"
	}
	defer response.Body.Close()
	const limit = 64 << 10
	raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var failure struct {
			argolinkError
			Error argolinkError `json:"error"`
		}
		if err == nil && len(raw) <= limit && json.Unmarshal(raw, &failure) == nil {
			return response.StatusCode, argolinkDiagnostic(failure.Code, failure.Error.Code, "provider_http_error")
		}
		return response.StatusCode, "provider_http_error"
	}
	if err != nil || len(raw) > limit || json.Unmarshal(raw, output) != nil {
		return response.StatusCode, "invalid_provider_response"
	}
	return response.StatusCode, ""
}

func argolinkDiagnostic(code, nested, fallback string) string {
	for _, value := range []string{code, nested} {
		if len(value) <= 64 && artifactReference.MatchString(value) {
			return "argolink_" + strings.ToLower(value)
		}
	}
	return fallback
}

func (s *Service) testArgolink(ctx context.Context, endpoint *url.URL, key string) string {
	var balance struct {
		Object   string `json:"object"`
		Currency string `json:"currency"`
	}
	_, diagnostic := s.argolinkJSON(ctx, http.MethodGet, endpoint.JoinPath("account", "balance"), key, nil, &balance)
	if diagnostic != "" {
		// The provider health column is limited to 32 characters.
		if len(diagnostic) > 32 {
			return "provider_http_error"
		}
		return diagnostic
	}
	if balance.Object != "account.balance" || balance.Currency != "USD" {
		return "invalid_provider_response"
	}
	return "healthy"
}

func (s *Service) uploadMagi2Image(ctx context.Context, endpoint *url.URL, key, contentType string, image []byte) (string, string) {
	payload := struct {
		Model       string `json:"model"`
		Type        string `json:"type"`
		ContentType string `json:"content_type"`
		SizeBytes   int    `json:"size_bytes"`
	}{magi2Model, "image", contentType, len(image)}
	var ticket struct {
		UploadURL string `json:"upload_url"`
		MediaURL  string `json:"media_url"`
	}
	_, diagnostic := s.argolinkJSON(ctx, http.MethodPost, endpoint.JoinPath("media", "uploads"), key, payload, &ticket)
	if diagnostic != "" {
		return "", diagnostic
	}
	target, ok := signedVideoMediaURL(ticket.UploadURL)
	media, validMedia := signedVideoMediaURL(ticket.MediaURL)
	if !ok || !validMedia {
		return "", "invalid_provider_response"
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, target.String(), bytes.NewReader(image))
	if err != nil {
		return "", "invalid_provider_response"
	}
	request.Header.Set("Content-Type", contentType)
	client := *s.externalHTTP
	client.Timeout = 45 * time.Second
	response, err := client.Do(request)
	if err != nil {
		return "", "argolink_upload_failed"
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", "argolink_upload_failed"
	}
	return media.String(), ""
}

func (s *Service) argolinkVideo(ctx context.Context, endpoint *url.URL, key string, claim claimedAttempt,
	submit bool, input magi2Request) (nativeResult, string) {
	var result nativeResult
	var remote argolinkJob
	if submit {
		status, diagnostic := s.argolinkJSON(ctx, http.MethodPost, endpoint.JoinPath("videos", "generations"), key, input, &remote)
		result.httpStatus = status
		switch {
		case rejectedSubmit(status) || status == http.StatusTooManyRequests:
			result.State, result.notSubmitted = "failed", true
			result.rejection, result.diagnostic = diagnostic, diagnostic
		case diagnostic != "":
			result.diagnostic = diagnostic
			return result, diagnostic
		case !artifactReference.MatchString(remote.RequestID):
			return result, "invalid_provider_response"
		default:
			result.State, result.ProviderJobID = "running", remote.RequestID
		}
		return result, ""
	}
	if !artifactReference.MatchString(claim.attempt.ProviderJobID) {
		return result, "invalid_provider_response"
	}
	jobURL := endpoint.JoinPath("videos", claim.attempt.ProviderJobID)
	status, diagnostic := s.argolinkJSON(ctx, http.MethodGet, jobURL, key, nil, &remote)
	result.httpStatus, result.diagnostic = status, diagnostic
	if diagnostic != "" {
		return result, diagnostic
	}
	if !artifactReference.MatchString(remote.RequestID) {
		return result, "invalid_provider_response"
	}
	result.ProviderJobID = remote.RequestID
	switch remote.Status {
	case "pending":
		result.State = "running"
	case "failed", "expired":
		result.State = "failed"
		result.rejection = argolinkDiagnostic(remote.Error.Code, "", "argolink_"+remote.Status)
	case "done":
		result.State = "succeeded"
		// Image references are free, so billed seconds must equal the output seconds for these jobs.
		usage := remote.Usage
		if usage == nil || usage.OutputSeconds < 4 || usage.OutputSeconds > 30 ||
			usage.ReferenceVideoSeconds != 0 || usage.BilledSeconds != usage.OutputSeconds {
			return result, "metering_mismatch"
		}
		result.DurationMS = usage.OutputSeconds * 1000
		if claim.job.Billing != nil && result.DurationMS > claim.job.Billing.Limit.DurationMS {
			return result, "metering_mismatch"
		}
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, jobURL.JoinPath("content").String(), nil)
		if err != nil {
			return result, "invalid_provider_response"
		}
		argolinkBearer(request, key)
		result.videoRequest = request
	default:
		return result, "invalid_provider_state"
	}
	return result, ""
}
