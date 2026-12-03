package licensing

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

const (
	openDesign = "OPEN_DESIGN"
	// MAGI-2 accepts up to five committed image assets on OpenDesign.
	openDesignMaxImages = 5
)

type openDesignImage struct {
	AssetID string `json:"asset_id"`
	Role    string `json:"role"`
}

type openDesignVideoRequest struct {
	Model         string            `json:"model"`
	Prompt        string            `json:"prompt"`
	Duration      int64             `json:"duration"`
	Resolution    string            `json:"resolution"`
	Ratio         string            `json:"ratio,omitempty"`
	GenerateAudio *bool             `json:"generate_audio,omitempty"`
	Images        []openDesignImage `json:"images,omitempty"`
}

type openDesignVideoInput struct {
	Prompt        string `json:"prompt"`
	DurationMS    int64  `json:"duration_ms"`
	AspectRatio   string `json:"aspect_ratio"`
	GenerateAudio *bool  `json:"generate_audio"`
	// Roles are optional and follow the order of the job's local asset IDs.
	ReferenceRoles []string `json:"reference_roles"`
}

func parseOpenDesignVideo(raw json.RawMessage, assets []CloudAsset) (openDesignVideoInput, error) {
	var input openDesignVideoInput
	if json.Unmarshal(raw, &input) != nil || !boundedText(input.Prompt, 4000) {
		return input, bad("请填写 OpenDesign MAGI-2 的生成提示词")
	}
	if input.DurationMS != 4000 && input.DurationMS != 5000 {
		return input, bad("OpenDesign MAGI-2 支持 4 秒或 5 秒，请调整视频时长")
	}
	if input.AspectRatio != "" && !slices.Contains([]string{"16:9", "4:3", "1:1", "3:4", "9:16", "21:9"}, input.AspectRatio) {
		return input, bad("OpenDesign MAGI-2 支持 16:9、4:3、1:1、3:4、9:16、21:9")
	}
	if input.GenerateAudio != nil && !*input.GenerateAudio {
		return input, bad("OpenDesign MAGI-2 固定生成同步音频")
	}
	if len(assets) > openDesignMaxImages || slices.ContainsFunc(assets, func(asset CloudAsset) bool { return !magi2Image(asset) }) {
		return input, bad("OpenDesign MAGI-2 支持最多五张 PNG 或 JPEG 参考图，每张最大 20 MiB")
	}
	if len(input.ReferenceRoles) != 0 && (len(input.ReferenceRoles) != len(assets) ||
		slices.ContainsFunc(input.ReferenceRoles, func(role string) bool { return role != "reference" && role != "first_frame" })) {
		return input, bad("参考图角色须与素材逐项对应，可选 reference 或 first_frame")
	}
	return input, nil
}

func openDesignError(raw json.RawMessage, fallback string) string {
	var code string
	if json.Unmarshal(raw, &code) != nil {
		var nested struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(raw, &nested)
		code = nested.Code
	}
	if len(code) <= 64 && artifactReference.MatchString(code) {
		return "opendesign_" + strings.ToLower(code)
	}
	return fallback
}

func (s *Service) openDesignJSON(ctx context.Context, method string, endpoint *url.URL, key, idempotencyKey string, payload, output any) (int, string) {
	request, err := nativeJSONRequest(ctx, method, endpoint, payload)
	if err != nil {
		return 0, "configuration_invalid"
	}
	request.Header.Set("Authorization", "Bearer "+key)
	if idempotencyKey != "" {
		request.Header.Set("Idempotency-Key", idempotencyKey)
	}
	response, err := s.openDesignClient().Do(request)
	if err != nil {
		return 0, "provider_unreachable"
	}
	defer response.Body.Close()
	const maxJSON = 64 << 10
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxJSON+1))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var body struct {
			Error json.RawMessage `json:"error"`
		}
		if err == nil && len(raw) <= maxJSON && json.Unmarshal(raw, &body) == nil {
			return response.StatusCode, openDesignError(body.Error, "provider_http_error")
		}
		return response.StatusCode, "provider_http_error"
	}
	if err != nil || len(raw) > maxJSON || output != nil && json.Unmarshal(raw, output) != nil {
		return response.StatusCode, "invalid_provider_response"
	}
	return response.StatusCode, ""
}

func (s *Service) testOpenDesign(ctx context.Context, endpoint *url.URL, key string) string {
	var catalog struct {
		Models []struct {
			Model string `json:"model"`
			Kind  string `json:"kind"`
		} `json:"models"`
	}
	_, diagnostic := s.openDesignJSON(ctx, http.MethodGet, endpoint.JoinPath("models"), key, "", nil, &catalog)
	if diagnostic != "" {
		if len(diagnostic) > 32 { // Provider health column width.
			return "provider_http_error"
		}
		return diagnostic
	}
	for _, model := range catalog.Models {
		if model.Model == magi2Model && model.Kind == "video" {
			return "healthy"
		}
	}
	return "opendesign_model_unavailable"
}

func (s *Service) prepareOpenDesignVideo(ctx context.Context, endpoint *url.URL, key string, job AIJob) (openDesignVideoRequest, string) {
	assets, err := s.files.readyInputs(s.db.WithContext(ctx), job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil {
		return openDesignVideoRequest{}, "input_storage_unavailable"
	}
	input, err := parseOpenDesignVideo(job.Input, assets)
	if err != nil {
		return openDesignVideoRequest{}, "opendesign_invalid_input"
	}
	request := openDesignVideoRequest{Model: magi2Model, Prompt: strings.TrimSpace(input.Prompt),
		Duration: input.DurationMS / 1000, Resolution: "1080p", Ratio: input.AspectRatio, GenerateAudio: input.GenerateAudio}
	for index, id := range job.AssetIDs {
		position := slices.IndexFunc(assets, func(asset CloudAsset) bool { return asset.ID == id })
		if position < 0 {
			return request, "input_storage_unavailable"
		}
		asset := assets[position]
		image, ok := s.readMagi2Reference(ctx, asset)
		if !ok {
			return request, "input_storage_unavailable"
		}
		remoteID, diagnostic := s.uploadOpenDesignImage(ctx, endpoint, key, asset.ContentType, image)
		if diagnostic != "" {
			return request, diagnostic
		}
		role := "reference"
		if len(input.ReferenceRoles) != 0 {
			role = input.ReferenceRoles[index]
		}
		request.Images = append(request.Images, openDesignImage{AssetID: remoteID, Role: role})
	}
	return request, ""
}

func (s *Service) uploadOpenDesignImage(ctx context.Context, endpoint *url.URL, key, contentType string, image []byte) (string, string) {
	payload := struct {
		MIMEType  string `json:"mime_type"`
		SizeBytes int    `json:"size_bytes"`
	}{contentType, len(image)}
	var ticket struct {
		UploadURL string `json:"upload_url"`
		AssetID   string `json:"asset_id"`
	}
	uploads := endpoint.JoinPath("uploads")
	if _, diagnostic := s.openDesignJSON(ctx, http.MethodPost, uploads, key, "", payload, &ticket); diagnostic != "" {
		return "", diagnostic
	}
	target, ok := signedVideoMediaURL(ticket.UploadURL)
	if !ok || !artifactReference.MatchString(ticket.AssetID) {
		return "", "invalid_provider_response"
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, target.String(), bytes.NewReader(image))
	if err != nil {
		return "", "invalid_provider_response"
	}
	request.Header.Set("Content-Type", contentType)
	client := *s.openDesignClient()
	client.Timeout = 45 * time.Second
	response, err := client.Do(request)
	if err != nil {
		return "", "opendesign_upload_failed"
	}
	response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", "opendesign_upload_failed"
	}
	_, diagnostic := s.openDesignJSON(ctx, http.MethodPost, uploads.JoinPath(ticket.AssetID, "commit"), key, "", nil, nil)
	return ticket.AssetID, diagnostic
}

func (s *Service) openDesignVideo(ctx context.Context, endpoint *url.URL, key string, claim claimedAttempt,
	submit bool, input openDesignVideoRequest) (nativeResult, string) {
	var result nativeResult
	var remote struct {
		TaskID string          `json:"task_id"`
		Status string          `json:"status"`
		Error  json.RawMessage `json:"error"`
	}
	tasks := endpoint.JoinPath("videos", "tasks")
	if submit {
		// The attempt ID is persisted before the worker calls this vendor. It also identifies the submitted request upstream.
		status, diagnostic := s.openDesignJSON(ctx, http.MethodPost, tasks, key, claim.attempt.ID, input, &remote)
		result.httpStatus, result.diagnostic = status, diagnostic
		if rejectedSubmit(status) || status == http.StatusTooManyRequests {
			result.State, result.notSubmitted, result.rejection = "failed", true, diagnostic
			return result, ""
		}
		if diagnostic != "" {
			return result, diagnostic
		}
		if status != http.StatusAccepted || !artifactReference.MatchString(remote.TaskID) {
			return result, "invalid_provider_response"
		}
		result.State, result.ProviderJobID = "running", remote.TaskID
		return result, ""
	}
	if !artifactReference.MatchString(claim.attempt.ProviderJobID) {
		return result, "invalid_provider_response"
	}
	task := tasks.JoinPath(claim.attempt.ProviderJobID)
	status, diagnostic := s.openDesignJSON(ctx, http.MethodGet, task, key, "", nil, &remote)
	result.httpStatus, result.diagnostic = status, diagnostic
	if diagnostic != "" {
		return result, diagnostic
	}
	if remote.TaskID != claim.attempt.ProviderJobID {
		return result, "provider_job_mismatch"
	}
	result.ProviderJobID = remote.TaskID
	switch remote.Status {
	case "queued", "running":
		result.State = "running"
	case "failed":
		result.State = "failed"
		result.rejection = openDesignError(remote.Error, "opendesign_failed")
	case "cancelled":
		result.State = "canceled"
	case "succeeded":
		var submitted openDesignVideoInput
		// Meter the submitted duration tier. The MP4 container may include encoder padding,
		// and the task receipt does not contain a billable duration.
		if json.Unmarshal(claim.job.Input, &submitted) != nil || submitted.DurationMS != 4000 && submitted.DurationMS != 5000 {
			return result, "metering_mismatch"
		}
		result.State, result.DurationMS = "succeeded", submitted.DurationMS
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, task.JoinPath("content").String(), nil)
		if err != nil {
			return result, "invalid_provider_response"
		}
		request.Header.Set("Authorization", "Bearer "+key)
		result.videoRequest = request
	default:
		return result, "invalid_provider_state"
	}
	return result, ""
}
