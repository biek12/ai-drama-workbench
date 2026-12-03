package licensing

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	volcArkImages          = "VOLC_ARK_IMAGES"
	arkSeedreamModel       = "doubao-seedream-4-0-260415"
	arkSeedream55          = "doubao-seedream-5-5-261028"
	arkSeedream55MaxPixels = 2610000
)

type arkImageRequest struct {
	Model                     string `json:"model"`
	Prompt                    string `json:"prompt"`
	Image                     string `json:"image,omitempty"`
	Size                      string `json:"size"`
	ResponseFormat            string `json:"response_format"`
	SequentialImageGeneration string `json:"sequential_image_generation,omitempty"`
	OutputFormat              string `json:"output_format,omitempty"`
	Watermark                 bool   `json:"watermark"`
}

func parseArkImageInput(model string, raw json.RawMessage) (arkImageRequest, error) {
	var input struct {
		Prompt      string `json:"prompt"`
		AspectRatio string `json:"aspect_ratio"`
	}
	if json.Unmarshal(raw, &input) != nil || !boundedText(input.Prompt, 4000) {
		return arkImageRequest{}, bad("请填写 4000 字以内的生成提示词")
	}
	size := "2K"
	switch input.AspectRatio {
	case "":
	case "16:9":
		size = "2560x1440"
	case "9:16":
		size = "1440x2560"
	case "1:1":
		size = "2048x2048"
	case "4:3":
		size = "2304x1728"
	case "3:4":
		size = "1728x2304"
	default:
		return arkImageRequest{}, bad("方舟生图支持 16:9、9:16、1:1、4:3 和 3:4")
	}
	request := arkImageRequest{Model: model, Prompt: strings.TrimSpace(input.Prompt), Size: size, ResponseFormat: "b64_json"}
	switch model {
	case arkSeedreamModel:
		request.SequentialImageGeneration = "disabled"
	case arkSeedream55:
		// Keep each supported ratio within the first published output price tier.
		request.Size = map[string]string{"": "1600x1600", "1:1": "1600x1600", "16:9": "2048x1152",
			"9:16": "1152x2048", "4:3": "1792x1344", "3:4": "1344x1792"}[input.AspectRatio]
		request.OutputFormat = "jpeg"
	default:
		return arkImageRequest{}, bad("不支持的方舟生图模型")
	}
	return request, nil
}

func (s *Service) arkImageInput(ctx context.Context, job AIJob) (arkImageRequest, string) {
	input, err := parseArkImageInput(job.Model, job.Input)
	if err != nil {
		return input, "ark_invalid_image_input"
	}
	assets, err := s.files.readyInputs(s.db.WithContext(ctx), job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil {
		return input, "input_storage_unavailable"
	}
	if len(assets) == 0 {
		return input, ""
	}
	if len(assets) != 1 || assets[0].Purpose != "reference_image" ||
		(assets[0].ContentType != "image/jpeg" && assets[0].ContentType != "image/png") {
		return input, "ark_invalid_image_input"
	}
	raw, diagnostic := s.readArkAsset(ctx, assets[0], maxVisualReferenceImage)
	if diagnostic != "" {
		return input, diagnostic
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || "image/"+format != assets[0].ContentType || config.Width <= 14 || config.Height <= 14 ||
		config.Width > 6000 || config.Height > 6000 || config.Width > 3*config.Height || config.Height > 3*config.Width {
		return input, "ark_invalid_image_input"
	}
	input.Image = "data:" + assets[0].ContentType + ";base64," + base64.StdEncoding.EncodeToString(raw)
	return input, ""
}

func (s *Service) arkImage(ctx context.Context, claim claimedAttempt, key string, submit bool, input arkImageRequest) (nativeResult, string) {
	var result nativeResult
	result.ProviderJobID = claim.attempt.ProviderJobID
	if !submit {
		// The synchronous Images API has no result lookup and must never be submitted again for this attempt.
		return result, "provider_submission_unknown"
	}
	endpoint := &url.URL{Scheme: "https", Host: "ark.cn-beijing.volces.com", Path: "/api/v3/images/generations"}
	request, err := nativeJSONRequest(ctx, http.MethodPost, endpoint, input)
	if err != nil {
		return result, "configuration_invalid"
	}
	request.Header.Set("Authorization", "Bearer "+key)
	client := *s.arkHTTP
	client.Timeout = 2 * time.Minute
	type arkImageError struct {
		Code string `json:"code"`
	}
	var response struct {
		Data []struct {
			Image []byte        `json:"b64_json"`
			Error arkImageError `json:"error"`
		} `json:"data"`
		Usage struct {
			GeneratedImages *int `json:"generated_images"`
		} `json:"usage"`
	}
	var failure struct {
		Error arkImageError `json:"error"`
	}
	limit := int64(base64.StdEncoding.EncodedLen(maxVisualImage) + 64<<10)
	status, headers, diagnostic := nativeHTTPWithLimit(&client, request, &response, &failure, limit)
	result.httpStatus, result.diagnostic = status, diagnostic
	if code := failure.Error.Code; arkErrorCode.MatchString(code) {
		result.diagnostic = code
	}
	if id := headers.Get("X-Tt-Logid"); artifactReference.MatchString(id) {
		result.ProviderJobID = id
	}
	switch {
	case status == http.StatusTooManyRequests:
		result.State, result.rejection, result.notSubmitted = "failed", "ark_rate_limit", true
	case rejectedSubmit(status):
		result.State, result.rejection, result.notSubmitted = "failed", "ark_request_rejected", true
		if failure.Error.Code == "ModelNotOpen" {
			result.rejection = "ark_model_not_open"
		}
	case diagnostic != "":
		return result, diagnostic
	case len(response.Data) != 1 || response.Usage.GeneratedImages != nil && *response.Usage.GeneratedImages != 1:
		result.State, result.rejection = "failed", "ark_invalid_image_output"
	default:
		item := response.Data[0]
		if arkErrorCode.MatchString(item.Error.Code) {
			result.diagnostic = item.Error.Code
		}
		if item.Error.Code != "" || len(item.Image) == 0 || len(item.Image) > maxVisualImage {
			result.State, result.rejection = "failed", "ark_invalid_image_output"
			return result, ""
		}
		config, format, err := image.DecodeConfig(bytes.NewReader(item.Image))
		if err != nil || format != "jpeg" || config.Width <= 0 || config.Height <= 0 || config.Width > 4096 || config.Height > 4096 {
			result.State, result.rejection = "failed", "ark_invalid_image_output"
			return result, ""
		}
		if input.Model == arkSeedream55 {
			if config.Width*config.Height > arkSeedream55MaxPixels {
				return result, "metering_mismatch"
			}
			if input.Image != "" {
				result.Usage = &AIUsage{InputImages: 1}
			}
		}
		result.State, result.image = "succeeded", item.Image
	}
	return result, ""
}
