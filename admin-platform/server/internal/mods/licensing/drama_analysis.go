package licensing

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
)

const (
	dramaAnalysis      = "drama_analysis"
	aliyunDrama        = "ALIYUN_DRAMA"
	maxDramaDurationMS = 120 * 60 * 1000
)

type dramaScriptFormat struct {
	Instructions string `json:"instructions,omitempty"`
	Example      string `json:"example,omitempty"`
}

type dramaAnalysisInput struct {
	Provider     string             `json:"provider"`
	ScriptFormat *dramaScriptFormat `json:"script_format,omitempty"`
	DirectResult bool               `json:"direct_result,omitempty"`
}

type dramaDownloadReceipt struct {
	URL       string          `json:"url"`
	ScriptURL string          `json:"script_url,omitempty"`
	ExpiresAt int64           `json:"expires_at"`
	Metadata  json.RawMessage `json:"metadata"`
}

func acceptsDramaAnalysis(provider AIProvider, model ProviderModel, raw json.RawMessage, assets []CloudAsset) bool {
	var input dramaAnalysisInput
	if json.Unmarshal(raw, &input) != nil || len(assets) != 1 {
		return false
	}
	option, ok := nativeModelRoute(provider.Adapter, model)
	return ok && (input.Provider == "volc" && option.ExecutionAdapter == volcMediaKit ||
		input.Provider == "aliyun" && option.ExecutionAdapter == aliyunDrama)
}

func validateDramaAnalysisInput(raw json.RawMessage, assets []CloudAsset) error {
	var input dramaAnalysisInput
	if json.Unmarshal(raw, &input) != nil || input.Provider != "volc" && input.Provider != "aliyun" {
		return bad("请选择剧情解析服务")
	}
	if input.DirectResult && input.Provider != "volc" {
		return bad("该剧情解析服务不提供直下载结果")
	}
	if len(assets) != 1 || assets[0].ContentType != "video/mp4" && assets[0].ContentType != "video/quicktime" {
		return bad("剧情解析需要一集 MP4 或 MOV 视频")
	}
	if format := input.ScriptFormat; format != nil {
		valid := func(value string, limit int) bool {
			return value == "" || strings.TrimSpace(value) != "" && !strings.ContainsRune(value, 0) && utf8.RuneCountInString(value) <= limit
		}
		if input.Provider != "volc" || format.Instructions == "" && format.Example == "" ||
			!valid(format.Instructions, 4096) || !valid(format.Example, 16384) {
			return bad("剧本格式需要有效的排版要求或样例")
		}
	}
	return nil
}

func dramaAliyunEndpoint(value string) *url.URL {
	u, ok := connectionURL(value)
	if !ok || u.Port() != "" && u.Port() != "443" || u.EscapedPath() != "" && u.EscapedPath() != "/" {
		return nil
	}
	u.Path = ""
	return u
}

func dramaSource(links []gin.H) string {
	link, _ := nativeAsset(links, "source_video")
	if validDramaSourceURL(link) {
		return link
	}
	return ""
}

func validDramaSourceURL(link string) bool {
	u, err := url.Parse(link)
	if err != nil || u.User != nil || u.Fragment != "" || len(link) > 8192 {
		return false
	}
	origin := *u
	origin.RawQuery, origin.ForceQuery = "", false
	_, ok := connectionURL(origin.String())
	return ok && u.Path != localTransferPath
}

func (s *Service) volcDramaAnalysis(ctx context.Context, endpoint *url.URL, key string, claim claimedAttempt, submit bool, links []gin.H) (nativeResult, string) {
	var out nativeResult
	var input dramaAnalysisInput
	_ = json.Unmarshal(claim.job.Input, &input) // The quote validates the canonical input.
	method, target := http.MethodGet, endpoint.JoinPath("api/v1/tasks", claim.attempt.ProviderJobID)
	var payload any
	if submit {
		link := dramaSource(links)
		if link == "" {
			return nativeResult{providerReply: providerReply{State: "failed", notSubmitted: true, rejection: "drama_public_storage_required"}}, ""
		}
		body := gin.H{"video_urls": []string{link}, "return_pkg": true, "client_token": claim.attempt.ID}
		if input.ScriptFormat != nil {
			body["script_format"] = input.ScriptFormat
		}
		method, target, payload = http.MethodPost, endpoint.JoinPath("api/v1/tools/drama-script"), body
	}
	request, err := nativeJSONRequest(ctx, method, target, payload)
	if err != nil {
		return out, "configuration_invalid"
	}
	request.Header.Set("Authorization", "Bearer "+key)
	var response struct {
		Success    bool            `json:"success"`
		TaskID     string          `json:"task_id"`
		RequestID  string          `json:"request_id"`
		Status     string          `json:"status"`
		TaskType   string          `json:"task_type"`
		QueueID    string          `json:"queue_id"`
		Result     json.RawMessage `json:"result"`
		CreatedAt  json.RawMessage `json:"created_at"`
		FinishedAt json.RawMessage `json:"finished_at"`
		ExpiresAt  json.RawMessage `json:"expires_at"`
		Error      struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	status, _, diagnostic := nativeHTTP(s.externalHTTP, request, &response, nil)
	if submit && status == http.StatusTooManyRequests {
		out.State, out.notSubmitted, out.rejection = "failed", true, "drama_provider_busy"
		return out, ""
	}
	if submit && (rejectedSubmit(status) || !response.Success && response.Error.Type == "BadRequest") {
		out.State, out.rejection = "failed", "drama_provider_rejected"
		return out, ""
	}
	if diagnostic != "" {
		return out, diagnostic
	}
	if !response.Success || !artifactReference.MatchString(response.TaskID) ||
		!submit && response.TaskID != claim.attempt.ProviderJobID {
		return out, "invalid_provider_response"
	}
	out.ProviderJobID, out.State = response.TaskID, "running"
	if submit {
		return out, ""
	}
	switch response.Status {
	case "queued", "running", "pending", "processing":
		out.providerState = &response.Status
		return out, ""
	case "failed":
		out.providerState = &response.Status
		out.State, out.rejection = "failed", "drama_provider_failed"
	case "cancelled", "canceled":
		out.providerState = &response.Status
		out.State = "canceled"
	case "completed":
		out.providerState = &response.Status
		var result struct {
			URL      string  `json:"result_url"`
			Script   string  `json:"script_url"`
			Duration float64 `json:"duration"`
		}
		var details map[string]json.RawMessage
		if json.Unmarshal(response.Result, &result) != nil || json.Unmarshal(response.Result, &details) != nil || result.URL == "" {
			return out, "invalid_provider_response"
		}
		// Redeem expiring download links immediately and keep the receipt and files.
		delete(details, "result_url")
		delete(details, "script_url")
		receipt := gin.H{"provider": "volc", "success": response.Success, "task_id": response.TaskID, "request_id": response.RequestID,
			"task_type": response.TaskType, "queue_id": response.QueueID,
			"status": response.Status, "created_at": response.CreatedAt, "finished_at": response.FinishedAt,
			"expires_at": response.ExpiresAt, "result": details}
		out.DurationMS = int64(math.Round(result.Duration * 1000))
		if out.DurationMS == 0 {
			out.DurationMS = claim.job.InputDurationMS
		}
		// Only jobs accepted before archival became mandatory keep direct delivery.
		if input.DirectResult && claim.job.DramaCacheKey == "" {
			if !validDramaSourceURL(result.URL) || result.Script != "" && !validDramaSourceURL(result.Script) {
				return out, "artifact_validation_failed"
			}
			var finishedAt, expiresAt int64
			_ = json.Unmarshal(response.FinishedAt, &finishedAt)
			_ = json.Unmarshal(response.ExpiresAt, &expiresAt)
			if finishedAt > 0 && (expiresAt <= 0 || finishedAt+86400 < expiresAt) {
				expiresAt = finishedAt + 86400
			}
			if expiresAt <= 0 {
				return out, "invalid_provider_response"
			}
			metadata, err := json.Marshal(receipt)
			if err != nil {
				return out, "invalid_provider_response"
			}
			out.directDrama = &dramaDownloadReceipt{URL: result.URL, ScriptURL: result.Script, ExpiresAt: expiresAt, Metadata: metadata}
			out.State = "succeeded"
			return out, ""
		}
		client := *s.externalHTTP
		client.Timeout = 3 * time.Minute
		// The provider is done. Publish this before downloading or storing a potentially large package.
		if s.db != nil && !claim.attempt.NextCheck.IsZero() {
			if err := s.db.WithContext(ctx).Model(&AIAttempt{}).Where("id = ? AND next_check = ? AND state = 'running'",
				claim.attempt.ID, claim.attempt.NextCheck).Update("provider_state", response.Status).Error; err != nil {
				return out, "output_storage_unavailable"
			}
		}
		out.archive, diagnostic = downloadDramaArchive(ctx, &client, result.URL, result.Script, receipt)
		if diagnostic != "" {
			var expiresAt int64
			if diagnostic == "artifact_transfer_failed" && json.Unmarshal(response.ExpiresAt, &expiresAt) == nil &&
				expiresAt > 0 && time.Now().Unix() >= expiresAt {
				diagnostic = "drama_result_expired"
			}
			return out, diagnostic
		}
		out.State = "succeeded"
	default:
		return out, "invalid_provider_response"
	}
	return out, ""
}

func (s *Service) aliyunDramaAnalysis(ctx context.Context, endpoint *url.URL, key string, claim claimedAttempt, route string, submit bool, links []gin.H) (nativeResult, string) {
	var out nativeResult
	base := endpoint.JoinPath("api/v1/short_drama/video-storyboards")
	request := func(method string, target *url.URL, payload any) (*http.Response, error) {
		req, err := nativeJSONRequest(ctx, method, target, payload)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+key)
		return s.externalHTTP.Do(req)
	}
	method, target, expected := http.MethodGet, base.JoinPath(claim.attempt.ProviderJobID), http.StatusOK
	var payload any
	if submit {
		link := dramaSource(links)
		if link == "" {
			return nativeResult{providerReply: providerReply{State: "failed", notSubmitted: true, rejection: "drama_public_storage_required"}}, ""
		}
		method, target, expected = http.MethodPost, base, http.StatusAccepted
		payload = gin.H{"source": link, "language": "zh-CN"}
	}
	response, err := request(method, target, payload)
	if err != nil {
		return out, "provider_unreachable"
	}
	if response.StatusCode != expected {
		response.Body.Close()
		if submit && response.StatusCode == http.StatusTooManyRequests {
			out.State, out.notSubmitted, out.rejection = "failed", true, "drama_provider_busy"
			return out, ""
		}
		if submit && rejectedSubmit(response.StatusCode) {
			out.State, out.rejection = "failed", "drama_provider_rejected"
			return out, ""
		}
		return out, "provider_http_error"
	}
	receipt, err := readDramaJSON(response.Body, 1<<20)
	response.Body.Close()
	var status struct {
		TaskID          string `json:"task_id"`
		RunID           string `json:"run_id"`
		Status          string `json:"status"`
		ResultAvailable bool   `json:"result_available"`
	}
	if err != nil || json.Unmarshal(receipt, &status) != nil || !artifactReference.MatchString(status.TaskID) ||
		!submit && status.TaskID != claim.attempt.ProviderJobID {
		return out, "invalid_provider_response"
	}
	out.State, out.ProviderJobID = "running", status.TaskID
	if submit {
		return out, ""
	}
	switch status.Status {
	case "queued", "running":
		if route == "cancel" && artifactReference.MatchString(status.RunID) {
			cancel, err := request(http.MethodPost, target.JoinPath("cancel"), gin.H{"run_id": status.RunID})
			if err == nil {
				cancel.Body.Close()
			}
		}
	case "cancelling":
	case "failed":
		out.State, out.rejection = "failed", "drama_provider_failed"
	case "cancelled":
		out.State = "canceled"
	case "completed":
		if !status.ResultAvailable {
			return out, "artifact_transfer_failed"
		}
		result, err := request(http.MethodGet, target.JoinPath("result"), nil)
		if err != nil {
			return out, "artifact_transfer_failed"
		}
		defer result.Body.Close()
		if result.StatusCode != http.StatusOK {
			return out, "artifact_transfer_failed"
		}
		raw, err := readDramaJSON(result.Body, maxDramaJSONBytes)
		var content struct {
			TaskID     string          `json:"task_id"`
			Storyboard json.RawMessage `json:"storyboard"`
		}
		if err != nil || json.Unmarshal(raw, &content) != nil || content.TaskID != status.TaskID || len(content.Storyboard) < 2 {
			return out, "artifact_validation_failed"
		}
		out.archive, err = stageDramaArchive(gin.H{"provider": "aliyun", "receipt": json.RawMessage(receipt)}, nil, raw, nil)
		if err != nil {
			return out, "output_storage_unavailable"
		}
		out.State, out.DurationMS = "succeeded", claim.job.InputDurationMS
	default:
		return out, "invalid_provider_response"
	}
	return out, ""
}
