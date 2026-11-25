package licensing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
)

const (
	arkLiteModel = "doubao-seed-2-1-lite-260915"
	arkTextLimit = 64 << 10
)

var arkErrorCode = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_.-]{0,79}$`)

func arkPolicyModel(capability string) ProviderModel {
	return ProviderModel{Capability: capability, Model: arkLiteModel, Version: "260915"}
}

type arkTextInput struct {
	OriginalTitle string `json:"original_title,omitempty"`
	DramaName     string `json:"drama_name,omitempty"`
	OldName       string `json:"old_name,omitempty"`
	SourceText    string `json:"source_text,omitempty"`
}

func validateArkQuote(capability string, input json.RawMessage, assets []CloudAsset) error {
	var data arkTextInput
	if json.Unmarshal(input, &data) != nil ||
		(capability == "title" && !boundedText(data.OriginalTitle, 120)) ||
		(capability == "synopsis" && !boundedText(data.DramaName, 120)) {
		return bad("请填写有效的剧名")
	}
	if capability == "title" && len(assets) == 0 {
		return nil
	}
	if len(assets) != 1 || assets[0].Purpose != "source_text" || assets[0].ContentType != "text/plain" || assets[0].SizeBytes > arkTextLimit {
		return bad("剧情素材须为一份不超过 64 KiB 的文本")
	}
	return nil
}

func (s *Service) arkInput(ctx context.Context, job AIJob) (arkTextInput, string) {
	var input arkTextInput
	if json.Unmarshal(job.Input, &input) != nil {
		return input, "ark_invalid_source"
	}
	// Only the verified private asset can supply plot text.
	input.SourceText = ""
	if len(job.AssetIDs) == 0 && job.Capability == "title" {
		return input, ""
	}
	assets, err := s.files.readyInputs(s.db.WithContext(ctx), job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil || len(assets) != 1 {
		return input, "input_storage_unavailable"
	}
	asset := assets[0]
	store, err := s.files.storageFor(s.db.WithContext(ctx), asset)
	if err != nil {
		return input, "input_storage_unavailable"
	}
	readCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	obj, err := store.read(readCtx, asset.storageKey(), asset.StorageVersion)
	if err != nil {
		return input, "input_storage_unavailable"
	}
	defer obj.Close()
	raw, err := io.ReadAll(io.LimitReader(contextFileReader{readCtx, obj}, arkTextLimit+1))
	if err != nil {
		return input, "input_storage_unavailable"
	}
	digest := sha256.Sum256(raw)
	if len(raw) > arkTextLimit || int64(len(raw)) != asset.SizeBytes || hex.EncodeToString(digest[:]) != asset.SHA256 ||
		!utf8.Valid(raw) || strings.TrimSpace(string(raw)) == "" {
		return input, "ark_invalid_source"
	}
	input.SourceText = strings.TrimSpace(string(raw))
	return input, ""
}

type arkResponse struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Usage  *struct {
		AIUsage
		InputTokensDetails struct {
			CachedTokens int64 `json:"cached_tokens"`
		} `json:"input_tokens_details"`
	} `json:"usage"`
	Output []struct {
		Type    string `json:"type"`
		Role    string `json:"role"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	} `json:"output"`
}

func arkArtifact(response arkResponse, capability string) []byte {
	var text strings.Builder
	for _, item := range response.Output {
		if item.Type == "message" && item.Role == "assistant" {
			for _, part := range item.Content {
				if part.Type == "output_text" {
					text.WriteString(part.Text)
				}
			}
		}
	}
	if text.Len() > 8192 {
		return nil
	}
	var parsed struct {
		Titles []string `json:"titles"`
		Intro  string   `json:"intro"`
	}
	if json.Unmarshal([]byte(text.String()), &parsed) != nil {
		return nil
	}
	if capability == "synopsis" {
		parsed.Intro = strings.TrimSpace(parsed.Intro)
		if !boundedText(parsed.Intro, 300) {
			return nil
		}
		artifact, _ := json.Marshal(gin.H{"intro": parsed.Intro})
		return artifact
	}
	titles := make([]string, 0, 3)
	seen := map[string]bool{}
	for _, title := range parsed.Titles {
		title = strings.Trim(strings.TrimSpace(title), "《》")
		if !boundedText(title, 120) || strings.ContainsAny(title, "<>:\"/\\|?*\r\n") || seen[title] {
			continue
		}
		seen[title] = true
		titles = append(titles, title)
		if len(titles) == 3 {
			break
		}
	}
	if len(titles) == 0 {
		return nil
	}
	artifact, _ := json.Marshal(gin.H{"titles": titles})
	return artifact
}

func (s *Service) arkText(ctx context.Context, claim claimedAttempt, key string, submit bool, input arkTextInput) (nativeResult, string) {
	var result nativeResult
	result.ProviderJobID = claim.attempt.ProviderJobID
	endpoint := &url.URL{Scheme: "https", Host: "ark.cn-beijing.volces.com", Path: "/api/v3/responses"}
	method := http.MethodGet
	var payload any
	if submit {
		method = http.MethodPost
		instructions := "你是短剧编辑。依据输入资料拟三个简短、彼此不同的中文候选剧名。不要添加资料中没有的人物或情节。只返回 JSON 对象，例如 {\"titles\":[\"候选一\",\"候选二\",\"候选三\"]}。"
		if claim.job.Capability == "synopsis" {
			instructions = "你是短剧编辑。仅依据提供的剧情素材撰写约 100 字的中文简介，不补造情节或人物，不泄露结局。只返回 JSON 对象，例如 {\"intro\":\"剧情简介\"}。"
		}
		raw, _ := json.Marshal(input)
		payload = gin.H{
			"model": claim.job.Model, "instructions": instructions, "input": string(raw), "service_tier": "default",
			"thinking": gin.H{"type": "disabled"}, "text": gin.H{"format": gin.H{"type": "json_object"}},
			"max_output_tokens": aiOutputTokens, "store": true,
			"expire_at": max(time.Now().Add(30*time.Minute).Unix(), claim.attempt.Deadline.Add(15*time.Minute).Unix()),
		}
	} else {
		if !artifactReference.MatchString(result.ProviderJobID) {
			return result, "invalid_provider_response"
		}
		endpoint = endpoint.JoinPath(result.ProviderJobID)
	}
	request, err := nativeJSONRequest(ctx, method, endpoint, payload)
	if err != nil {
		return result, "configuration_invalid"
	}
	request.Header.Set("Authorization", "Bearer "+key)
	// This origin is fixed in code. Use the same transport as other fixed Volcengine APIs.
	client := *s.arkHTTP
	client.Timeout = 40 * time.Second
	var response arkResponse
	var failure struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	status, _, diagnostic := nativeHTTP(&client, request, &response, &failure)
	result.httpStatus, result.diagnostic = status, diagnostic
	if arkErrorCode.MatchString(failure.Error.Code) {
		result.diagnostic = failure.Error.Code
	}
	switch {
	case status == http.StatusTooManyRequests && submit:
		if time.Now().Add(10 * time.Second).Before(claim.attempt.Deadline) {
			result.State, result.retrySubmission = "running", true
		} else {
			result.State, result.rejection = "failed", "ark_rate_limit"
		}
		return result, ""
	case submit && rejectedSubmit(status):
		result.State, result.rejection, result.notSubmitted = "failed", "ark_request_rejected", true
		if failure.Error.Code == "ModelNotOpen" {
			result.rejection = "ark_model_not_open"
		}
		return result, ""
	case diagnostic != "":
		return result, diagnostic
	case !artifactReference.MatchString(response.ID) || !submit && result.ProviderJobID != response.ID:
		return result, "provider_job_mismatch"
	}
	result.ProviderJobID = response.ID
	if submit {
		// Save the response ID before staging, so retrying a storage failure never calls the model twice.
		result.State = "running"
		return result, ""
	}
	if response.Usage != nil {
		response.Usage.CachedInputTokens = response.Usage.InputTokensDetails.CachedTokens
		result.Usage = &response.Usage.AIUsage
	}
	switch response.Status {
	case "queued", "in_progress":
		result.State = "running"
	case "completed":
		result.text = arkArtifact(response, claim.job.Capability)
		if len(result.text) == 0 {
			result.State, result.rejection = "failed", "ark_invalid_output"
		} else {
			result.State = "succeeded"
		}
	case "failed", "incomplete", "cancelled", "canceled":
		result.State, result.rejection = "failed", "ark_invalid_output"
	default:
		return result, "invalid_provider_response"
	}
	return result, ""
}
