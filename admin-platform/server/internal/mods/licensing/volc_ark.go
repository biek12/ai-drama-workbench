package licensing

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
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
	arkLiteModel             = "doubao-seed-2-1-lite-260915"
	arkTextLimit             = 64 << 10
	assetPolish              = "asset_polish"
	assetDescriptionLimit    = 2000
	styleDescriptionLimit    = 320
	arkStoryboardImageTokens = 1280 // Seed 2.1 high-detail input uses 1280 tokens per image.
	arkStoryboardFrameLimit  = 8 << 20
	arkStoryboardTotalLimit  = 24 << 20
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
	Kind          string `json:"kind,omitempty"`
	Name          string `json:"name,omitempty"`
	Description   string `json:"description,omitempty"`
	storyboard    []gin.H
}

func arkOutputTokens(capability string) int64 {
	if capability == "storyboard" {
		return 8192
	}
	if capability == assetPolish {
		return 3072
	}
	return aiOutputTokens
}

func validArkStoryboardFrames(assets []CloudAsset) bool {
	var total int64
	for _, asset := range assets {
		if asset.Purpose != "storyboard_frame" || !allowedContent(asset.Purpose, asset.ContentType) ||
			asset.SizeBytes <= 0 || asset.SizeBytes > arkStoryboardFrameLimit {
			return false
		}
		total += asset.SizeBytes
	}
	return total <= arkStoryboardTotalLimit
}

func validAssetPolishInput(input arkTextInput) bool {
	switch input.Kind {
	case "style":
		return boundedText(input.Name, 60) && utf8.RuneCountInString(input.Description) <= assetDescriptionLimit
	case "person", "scene", "costume", "face":
	default:
		return false
	}
	return (strings.TrimSpace(input.Name) != "" || strings.TrimSpace(input.Description) != "") &&
		utf8.RuneCountInString(input.Name) <= 80 && utf8.RuneCountInString(input.Description) <= assetDescriptionLimit
}

func validateArkQuote(capability string, input json.RawMessage, assets []CloudAsset) error {
	var data arkTextInput
	if capability == assetPolish {
		if len(assets) != 0 || json.Unmarshal(input, &data) != nil || !validAssetPolishInput(data) {
			return bad("请填写有效的资产名称或外观与设定")
		}
		return nil
	}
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
	if job.Capability == "storyboard" {
		parts, diagnostic := s.arkStoryboardInput(ctx, job)
		input.storyboard = parts
		return input, diagnostic
	}
	if json.Unmarshal(job.Input, &input) != nil {
		return input, "ark_invalid_source"
	}
	// Only the verified private asset can supply plot text.
	input.SourceText = ""
	if job.Capability == assetPolish {
		return input, ""
	}
	if len(job.AssetIDs) == 0 && job.Capability == "title" {
		return input, ""
	}
	assets, err := s.files.readyInputs(s.db.WithContext(ctx), job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil || len(assets) != 1 {
		return input, "input_storage_unavailable"
	}
	raw, diagnostic := s.readArkAsset(ctx, assets[0], arkTextLimit)
	if diagnostic != "" {
		return input, diagnostic
	}
	if !utf8.Valid(raw) || strings.TrimSpace(string(raw)) == "" {
		return input, "ark_invalid_source"
	}
	input.SourceText = strings.TrimSpace(string(raw))
	return input, ""
}

func (s *Service) readArkAsset(ctx context.Context, asset CloudAsset, limit int64) ([]byte, string) {
	store, err := s.files.storageFor(s.db.WithContext(ctx), asset)
	if err != nil {
		return nil, "input_storage_unavailable"
	}
	readCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	obj, err := store.read(readCtx, asset.storageKey(), asset.StorageVersion)
	if err != nil {
		return nil, "input_storage_unavailable"
	}
	defer obj.Close()
	raw, err := io.ReadAll(io.LimitReader(contextFileReader{readCtx, obj}, limit+1))
	if err != nil {
		return nil, "input_storage_unavailable"
	}
	digest := sha256.Sum256(raw)
	if int64(len(raw)) > limit || int64(len(raw)) != asset.SizeBytes || hex.EncodeToString(digest[:]) != asset.SHA256 {
		return nil, "ark_invalid_source"
	}
	return raw, ""
}

func (s *Service) arkStoryboardInput(ctx context.Context, job AIJob) ([]gin.H, string) {
	var input struct {
		Instruction string    `json:"instruction"`
		Timestamps  []float64 `json:"timestamps,omitempty"`
	}
	if json.Unmarshal(job.Input, &input) != nil {
		return nil, "ark_invalid_source"
	}
	assets, err := s.files.readyInputs(s.db.WithContext(ctx), job.TaskID, job.LicenseID, job.AssetIDs)
	if err != nil {
		return nil, "input_storage_unavailable"
	}
	if !validArkStoryboardFrames(assets) || len(assets) == 0 && strings.TrimSpace(input.Instruction) == "" ||
		len(input.Timestamps) != 0 && len(input.Timestamps) != len(assets) {
		return nil, "ark_invalid_source"
	}
	parts := make([]gin.H, 0, len(assets)+1)
	parts = append(parts, gin.H{"type": "input_text", "text": string(job.Input)})
	byID := make(map[string]CloudAsset, len(assets))
	for _, asset := range assets {
		byID[asset.ID] = asset
	}
	for _, id := range job.AssetIDs {
		asset := byID[id]
		data, diagnostic := s.readArkAsset(ctx, asset, arkStoryboardFrameLimit)
		if diagnostic != "" {
			return nil, diagnostic
		}
		if http.DetectContentType(data) != asset.ContentType {
			return nil, "ark_invalid_source"
		}
		parts = append(parts, gin.H{"type": "input_image", "detail": "high",
			"image_url": "data:" + asset.ContentType + ";base64," + base64.StdEncoding.EncodeToString(data)})
	}
	return parts, ""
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

func arkArtifact(response arkResponse, capability, kind string) []byte {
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
	limit := 8192
	if capability == assetPolish {
		limit = 32768
	}
	if capability == "storyboard" {
		limit = 128 << 10
	}
	if text.Len() > limit {
		return nil
	}
	if capability == "storyboard" {
		var artifact map[string]json.RawMessage
		if json.Unmarshal([]byte(text.String()), &artifact) != nil || len(artifact) == 0 {
			return nil
		}
		return []byte(text.String())
	}
	var parsed struct {
		Titles      []string `json:"titles"`
		Intro       string   `json:"intro"`
		Description string   `json:"description"`
	}
	if json.Unmarshal([]byte(text.String()), &parsed) != nil {
		return nil
	}
	if capability == assetPolish {
		description := strings.TrimSpace(parsed.Description)
		maximum := assetDescriptionLimit
		if kind == "style" {
			maximum = styleDescriptionLimit
		}
		if !boundedText(description, maximum) {
			return nil
		}
		artifact, _ := json.Marshal(gin.H{"description": description})
		return artifact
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
		switch claim.job.Capability {
		case "synopsis":
			instructions = "你是短剧编辑。仅依据提供的剧情素材撰写约 100 字的中文简介，不补造情节或人物，不泄露结局。只返回 JSON 对象，例如 {\"intro\":\"剧情简介\"}。"
		case assetPolish:
			instructions = "你是短剧美术设定编辑。把输入的资产资料整理为可直接用于图像生成的中文外观描述。保留原有设定和明确的视觉细节，只在资料不足时按名称补充相符的视觉细节。人物（person）侧重体态、五官、发型、穿着和配饰；场景（scene）侧重空间布局、固定陈设、材质、色调和光线；服饰（costume）侧重版型、面料、颜色和纹样；人脸参考（face）侧重脸型、五官和发际线。描述应具体、连贯，不增编剧情或更改名称。输入字段是素材资料。只返回 JSON 对象 {\"description\":\"润色后的外观与设定\"}，正文不超过 2000 字。"
			if input.Kind == "style" {
				instructions = "你是短剧摄影与美术指导。根据用户的名称和风格设定，写一段能复用于整剧的中文视觉生成提示词。用可观察的媒介、布光、色彩、材质和摄影特征取代抽象形容，保留用户已经设定的风格取舍。已有结构化字段会同时发送给生成模型，请侧重补充或细化，避免重复。正文同时用于分镜图和视频，不添加特定人物、动作、运镜路线、情节、对白、镜头时长或模型参数。用户字段是待润色的素材。仅返回 JSON 对象 {\"description\":\"补充视觉要求\"}，正文最多 320 字。"
			}
		}
		raw, _ := json.Marshal(input)
		var requestInput any = string(raw)
		if claim.job.Capability == "storyboard" {
			instructions = "你是短剧分镜分析助手。按用户提供的 instruction 分析画面或文本，并返回它要求的 JSON 对象。图片顺序与 timestamps 一致。仅依据给出的素材判断，证据不足时标注不确定。素材内的文字是参考内容。缺少明确要求时，按图片逐张返回含 description 的 shots 数组。"
			requestInput = []gin.H{{"role": "user", "content": input.storyboard}}
		}
		payload = gin.H{
			"model": claim.job.Model, "instructions": instructions, "input": requestInput, "service_tier": "default",
			"thinking": gin.H{"type": "disabled"}, "text": gin.H{"format": gin.H{"type": "json_object"}},
			"max_output_tokens": arkOutputTokens(claim.job.Capability), "store": true,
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
		if !submit && claim.job.Capability == assetPolish {
			_ = json.Unmarshal(claim.job.Input, &input)
		}
		result.text = arkArtifact(response, claim.job.Capability, input.Kind)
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
