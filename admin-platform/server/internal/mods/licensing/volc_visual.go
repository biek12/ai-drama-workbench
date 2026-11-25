package licensing

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	volcVisualVersion       = "2022-08-31"
	volcTextToImage         = "high_aes_general_v30l_zt2i"
	volcImageToImage        = "seededit_v3.0"
	volcImageEffects        = "i2i_multi_style_zx2x"
	maxVisualImage          = 20 << 20
	maxVisualReferenceImage = 5_000_000
)

var visualTemplates = []string{
	"felt_3d_polaroid", "my_world", "plastic_bubble_figure", "furry_dream_doll", "micro_landscape_mini_world",
}

func visualPolicyModel(capability string) ProviderModel {
	model := volcTextToImage
	if capability == "image_effects" {
		model = volcImageEffects
	}
	return ProviderModel{Capability: capability, Model: model, Version: volcVisualVersion}
}

type visualInput struct {
	Title      string `json:"title"`
	Synopsis   string `json:"synopsis"`
	TemplateID string `json:"template_id"`
	Prompt     string `json:"prompt"`
}

func visualQuoteModel(model ProviderModel, raw json.RawMessage, assets []CloudAsset) (ProviderModel, error) {
	var input visualInput
	if json.Unmarshal(raw, &input) != nil {
		return model, bad("智能绘图参数格式无效")
	}
	if model.Capability == "poster" && !boundedText(input.Title, 120) {
		return model, bad("请填写 120 字以内的海报剧名")
	}
	if model.Capability == "image_generation" && !boundedText(input.Prompt, 4000) {
		return model, bad("请填写 4000 字以内的生成提示词")
	}
	if model.Capability == "image_effects" && (!slices.Contains(visualTemplates, input.TemplateID) || len(assets) != 1) {
		return model, bad("请选择支持的图像特效模板并提供一张参考图")
	}
	if len(assets) == 0 {
		return model, nil
	}
	if len(assets) != 1 || assets[0].Purpose != "reference_image" ||
		(assets[0].ContentType != "image/jpeg" && assets[0].ContentType != "image/png") || assets[0].SizeBytes > maxVisualReferenceImage {
		return model, bad("智能绘图需要一张不超过 5 MB 的 JPG 或 PNG 参考图")
	}
	if model.Capability == "poster" {
		model.Model = volcImageToImage
	}
	return model, nil
}

func visualSubmitInput(job AIJob, assets []gin.H) (gin.H, bool) {
	var input visualInput
	if json.Unmarshal(job.Input, &input) != nil {
		return nil, false
	}
	link, _ := nativeAsset(assets, "reference_image")
	payload := gin.H{"req_key": job.Model}
	switch job.Model {
	case volcTextToImage:
		if job.Capability == "image_generation" {
			payload["prompt"] = strings.TrimSpace(input.Prompt)
			return payload, boundedText(input.Prompt, 4000)
		}
		payload["width"], payload["height"] = 1056, 1584
		payload["prompt"] = fmt.Sprintf("制作竖版电影质感短剧海报，画面中准确写出剧名“%s”，突出标题排版与剧情氛围。", strings.TrimSpace(input.Title))
		if synopsis := []rune(strings.TrimSpace(input.Synopsis)); len(synopsis) > 0 {
			payload["prompt"] = payload["prompt"].(string) + "剧情参考：" + string(synopsis[:min(len(synopsis), 450)])
		}
	case volcImageToImage:
		var reference []byte
		if len(assets) == 1 && assets[0]["purpose"] == "reference_image" {
			reference, _ = assets[0]["image_bytes"].([]byte)
		}
		if len(reference) > 0 {
			payload["binary_data_base64"] = [][]byte{reference}
		} else if link != "" {
			payload["image_urls"] = []string{link}
		}
		hasReference := len(reference) > 0 || link != ""
		if job.Capability == "image_generation" {
			payload["prompt"] = strings.TrimSpace(input.Prompt)
			return payload, hasReference && boundedText(input.Prompt, 4000)
		}
		payload["prompt"] = fmt.Sprintf("制作短剧海报，保留图中人物与场景，清理旧片名或字幕，准确写上新剧名“%s”。", strings.TrimSpace(input.Title))
		return payload, hasReference
	case volcImageEffects:
		payload["image_input1"], payload["template_id"] = link, input.TemplateID
		return payload, link != "" && slices.Contains(visualTemplates, input.TemplateID)
	default:
		return nil, false
	}
	return payload, true
}

func signVolcOpenAPI(request *http.Request, body []byte, accessKey, secretKey, region, service string, now time.Time) {
	const algorithm = "HMAC-SHA256"
	const signed = "content-type;host;x-content-sha256;x-date"
	digest := sha256.Sum256(body)
	contentHash := hex.EncodeToString(digest[:])
	date := now.UTC().Format("20060102T150405Z")
	request.Header.Set("X-Date", date)
	request.Header.Set("X-Content-Sha256", contentHash)
	canonicalHeaders := "content-type:" + request.Header.Get("Content-Type") + "\nhost:" + request.Host +
		"\nx-content-sha256:" + contentHash + "\nx-date:" + date + "\n"
	canonical := strings.Join([]string{request.Method, request.URL.EscapedPath(), request.URL.RawQuery, canonicalHeaders, signed, contentHash}, "\n")
	canonicalHash := sha256.Sum256([]byte(canonical))
	scope := strings.Join([]string{date[:8], region, service, "request"}, "/")
	toSign := strings.Join([]string{algorithm, date, scope, hex.EncodeToString(canonicalHash[:])}, "\n")
	key := []byte(secretKey)
	for _, part := range []string{date[:8], region, service, "request", toSign} {
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(part))
		key = mac.Sum(nil)
	}
	request.Header.Set("Authorization", fmt.Sprintf("%s Credential=%s/%s, SignedHeaders=%s, Signature=%x",
		algorithm, accessKey, scope, signed, key))
}

type visualResponse struct {
	Code int `json:"code"`
	Data struct {
		TaskID string   `json:"task_id"`
		Status string   `json:"status"`
		URLs   []string `json:"image_urls"`
		Images [][]byte `json:"binary_data_base64"`
	} `json:"data"`
}

func (s *Service) volcVisualRequest(ctx context.Context, endpoint *url.URL, credentials nativeCredentials, submit bool, input gin.H) (visualResponse, int, string) {
	var output visualResponse
	u := *endpoint
	if credentials.APIKey != "" {
		u.Path = "/api/common/v3/get_result_v2"
		if submit {
			u.Path = "/api/common/v3/submit_task_v2"
		}
	} else {
		action := "CVSync2AsyncGetResult"
		if submit {
			action = "CVSync2AsyncSubmitTask"
		}
		u.RawQuery = url.Values{"Action": {action}, "Version": {volcVisualVersion}}.Encode()
	}
	body, err := json.Marshal(input)
	if err != nil {
		return output, 0, "invalid_input"
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(body))
	if err != nil {
		return output, 0, "configuration_invalid"
	}
	request.Header.Set("Content-Type", "application/json")
	if credentials.APIKey != "" {
		request.Header.Set("Authorization", "Bearer "+credentials.APIKey)
	} else {
		signVolcOpenAPI(request, body, credentials.AccessKey, credentials.SecretKey, "cn-north-1", "cv", time.Now())
	}
	// Both visual API origins are fixed by nativeEndpoint.
	response, err := s.visualHTTP.Do(request)
	if err != nil {
		return output, 0, "provider_unreachable"
	}
	defer response.Body.Close()
	const limit = 28 << 20
	raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || len(raw) > limit || json.Unmarshal(raw, &output) != nil {
		return output, response.StatusCode, "invalid_provider_response"
	}
	return output, response.StatusCode, ""
}

func (s *Service) visualImage(ctx context.Context, rawURL string) ([]byte, string) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, "invalid_provider_response"
	}
	location := *u
	location.RawQuery, location.ForceQuery = "", false
	if _, ok := connectionURL(location.String()); !ok {
		return nil, "invalid_provider_response"
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, "invalid_provider_response"
	}
	client := *s.externalHTTP
	client.Timeout = 45 * time.Second
	response, err := client.Do(request)
	if err != nil {
		return nil, "artifact_transfer_failed"
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.ContentLength > maxVisualImage {
		return nil, "artifact_transfer_failed"
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxVisualImage+1))
	if err != nil {
		return nil, "artifact_transfer_failed"
	}
	return data, ""
}

func (s *Service) visualDrawing(ctx context.Context, endpoint *url.URL, credentials nativeCredentials, claim claimedAttempt, submit bool, assets []gin.H) (nativeResult, string) {
	var result nativeResult
	result.ProviderJobID = claim.attempt.ProviderJobID
	payload := gin.H{"req_key": claim.job.Model, "task_id": result.ProviderJobID, "req_json": `{"return_url":false}`}
	if submit {
		var ok bool
		payload, ok = visualSubmitInput(claim.job, assets)
		if !ok {
			result.State, result.rejection = "failed", "invalid_input"
			return result, ""
		}
	}
	response, status, diagnostic := s.volcVisualRequest(ctx, endpoint, credentials, submit, payload)
	result.httpStatus, result.diagnostic = status, diagnostic
	if response.Code != 0 && response.Code != 10000 {
		result.diagnostic = fmt.Sprintf("visual_code_%d", response.Code)
	}
	limited := status == http.StatusTooManyRequests || response.Code == 50429 || response.Code == 50430
	switch {
	case limited:
		if submit && !time.Now().Add(10*time.Second).Before(claim.attempt.Deadline) {
			result.State, result.rejection = "failed", "visual_rate_limit"
			return result, ""
		}
		result.State = "running"
		result.retrySubmission = submit
		return result, ""
	case submit && status == http.StatusForbidden && response.Code == 50401:
		result.State, result.rejection, result.notSubmitted = "failed", "visual_permission_denied", true
		return result, ""
	case submit && rejectedSubmit(status) || (response.Code >= 50411 && response.Code <= 50413) ||
		response.Code == 50511 || response.Code == 50512:
		result.State, result.rejection = "failed", "visual_request_rejected"
		return result, ""
	case diagnostic != "":
		return result, diagnostic
	case status != http.StatusOK || response.Code != 10000:
		return result, "provider_http_error"
	}
	if submit {
		if !artifactReference.MatchString(response.Data.TaskID) {
			return result, "invalid_provider_response"
		}
		result.ProviderJobID, result.State = response.Data.TaskID, "running"
		return result, ""
	}
	switch response.Data.Status {
	case "in_queue", "generating":
		result.State = "running"
	case "done":
		if len(response.Data.Images) > 0 {
			result.image = response.Data.Images[0]
		} else if len(response.Data.URLs) > 0 {
			result.image, diagnostic = s.visualImage(ctx, response.Data.URLs[0])
		}
		if diagnostic != "" {
			return result, diagnostic
		}
		if len(result.image) == 0 || len(result.image) > maxVisualImage {
			return result, "artifact_validation_failed"
		}
		info, _, err := image.DecodeConfig(bytes.NewReader(result.image))
		if err != nil || info.Width <= 0 || info.Height <= 0 || info.Width > 4096 || info.Height > 4096 {
			return result, "artifact_validation_failed"
		}
		if _, _, err := image.Decode(bytes.NewReader(result.image)); err != nil {
			return result, "artifact_validation_failed"
		}
		result.State = "succeeded"
	case "not_found", "expired":
		result.State = "unknown"
	default:
		return result, "invalid_provider_response"
	}
	return result, ""
}
