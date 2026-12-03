package licensing

import (
	"bufio"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

type subtitleCue struct {
	Start int64  `json:"start_time"`
	End   int64  `json:"end_time"`
	Text  string `json:"text"`
}

type nativeResult struct {
	providerReply
	videoURL     string
	videoRequest *http.Request
	subtitle     []byte
	image        []byte
	text         []byte
	archive      *os.File // The caller closes and removes the staged drama result.
}

func subtitleSRT(cues []subtitleCue) []byte {
	timecode := func(ms int64) string {
		return fmt.Sprintf("%02d:%02d:%02d,%03d", ms/3600000, ms/60000%60, ms/1000%60, ms%1000)
	}
	sort.SliceStable(cues, func(i, j int) bool { return cues[i].Start < cues[j].Start })
	var out strings.Builder
	out.WriteRune('\uFEFF') // A successful silent result has no cues.
	n := 0
	for _, cue := range cues {
		text := strings.Join(strings.Fields(cue.Text), " ")
		if cue.Start < 0 || cue.End <= cue.Start || cue.End > 86400000 || text == "" {
			continue
		}
		n++
		fmt.Fprintf(&out, "%d\n%s --> %s\n%s\n\n", n, timecode(cue.Start), timecode(cue.End), text)
	}
	return []byte(out.String())
}

func nativeJSONRequest(ctx context.Context, method string, endpoint *url.URL, payload any) (*http.Request, error) {
	if payload == nil {
		return http.NewRequestWithContext(ctx, method, endpoint.String(), nil)
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, method, endpoint.String(), bytes.NewReader(raw))
	if err == nil {
		request.Header.Set("Content-Type", "application/json")
	}
	return request, err
}

func nativeHTTP(client *http.Client, request *http.Request, response, failure any) (int, http.Header, string) {
	return nativeHTTPWithLimit(client, request, response, failure, 8<<20)
}

func nativeHTTPWithLimit(client *http.Client, request *http.Request, response, failure any, limit int64) (int, http.Header, string) {
	reply, err := client.Do(request)
	if err != nil {
		return 0, nil, "provider_unreachable"
	}
	defer reply.Body.Close()
	if reply.StatusCode != http.StatusOK {
		if failure != nil {
			_ = json.NewDecoder(io.LimitReader(reply.Body, 16<<10)).Decode(failure)
		}
		return reply.StatusCode, reply.Header, "provider_http_error"
	}
	if response != nil {
		data, err := io.ReadAll(io.LimitReader(reply.Body, limit+1))
		if err != nil || int64(len(data)) > limit || json.Unmarshal(data, response) != nil {
			return reply.StatusCode, reply.Header, "invalid_provider_response"
		}
	}
	return reply.StatusCode, reply.Header, ""
}

func rejectedSubmit(status int) bool {
	return status >= 400 && status < 500 && status != http.StatusRequestTimeout && status != http.StatusTooManyRequests
}

func nativeAsset(assets []gin.H, purpose string) (string, string) {
	for _, asset := range assets {
		if asset["purpose"] == purpose {
			link, _ := asset["url"].(string)
			content, _ := asset["content_type"].(string)
			return link, content
		}
	}
	return "", ""
}

func (s *Service) mediaKit(ctx context.Context, endpoint *url.URL, key string, claim claimedAttempt, submit bool, assets []gin.H) (nativeResult, string) {
	var result nativeResult
	speech := claim.job.Capability == "speech_to_text"
	method := http.MethodGet
	var payload any
	u := endpoint.JoinPath("api/v1/tasks", claim.attempt.ProviderJobID)
	if submit {
		tool, purpose, inputField := "erase-video-subtitle", "source_video", "video_url"
		if speech {
			tool, purpose, inputField = "asr-subtitles", "source_audio", "audio_url"
		}
		link, _ := nativeAsset(assets, purpose)
		if link == "" {
			result.State = "failed"
			return result, ""
		}
		body := gin.H{inputField: link, "client_token": claim.attempt.ID}
		if !speech && claim.job.Model == "refined" {
			tool += "-pro"
			body["model_version"] = claim.job.ModelVersion
		}
		method, u, payload = http.MethodPost, endpoint.JoinPath("api/v1/tools", tool), body
	}
	request, err := nativeJSONRequest(ctx, method, u, payload)
	if err != nil {
		return result, "configuration_invalid"
	}
	request.Header.Set("Authorization", "Bearer "+key)
	var response struct {
		Success bool   `json:"success"`
		TaskID  string `json:"task_id"`
		Status  string `json:"status"`
		Result  *struct {
			VideoURL  string  `json:"video_url"`
			Duration  float64 `json:"duration"`
			Subtitles []struct {
				Start float64 `json:"start_time"`
				End   float64 `json:"end_time"`
				Text  string  `json:"subtitle_text"`
			} `json:"subtitles"`
		} `json:"result"`
		Error struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	status, _, diagnostic := nativeHTTP(s.externalHTTP, request, &response, nil)
	if submit && (rejectedSubmit(status) || !response.Success && response.Error.Type == "BadRequest") {
		result.State = "failed"
		return result, ""
	}
	if diagnostic != "" {
		return result, diagnostic
	}
	if !response.Success || !artifactReference.MatchString(response.TaskID) {
		return result, "invalid_provider_response"
	}
	result.ProviderJobID, result.State = response.TaskID, "running"
	if submit || response.Status == "running" || response.Status == "queued" {
		return result, ""
	}
	switch response.Status {
	case "failed":
		result.State = "failed"
	case "completed":
		if response.Result == nil {
			return result, "invalid_provider_response"
		}
		result.State = "succeeded"
		result.DurationMS = int64(math.Round(response.Result.Duration * 1000))
		if speech {
			if response.Result.Subtitles == nil && response.Result.Duration <= 0 {
				return result, "invalid_provider_response"
			}
			cues := make([]subtitleCue, 0, len(response.Result.Subtitles))
			for _, sub := range response.Result.Subtitles {
				cues = append(cues, subtitleCue{Start: int64(math.Round(sub.Start * 1000)), End: int64(math.Round(sub.End * 1000)), Text: sub.Text})
			}
			result.subtitle = subtitleSRT(cues)
		} else {
			result.videoURL = response.Result.VideoURL
		}
	default:
		return result, "invalid_provider_response"
	}
	return result, ""
}

func (s *Service) doubaoASR(ctx context.Context, endpoint *url.URL, key string, claim claimedAttempt, submit bool, assets []gin.H) (nativeResult, string) {
	var result nativeResult
	id, operation := claim.attempt.ProviderJobID, "query"
	if id == "" {
		id = claim.attempt.ID // The provider accepts this client-generated ID for both submit and query.
	}
	body := gin.H{}
	if submit {
		link, mime := nativeAsset(assets, "source_audio")
		format := map[string]string{"audio/wav": "wav", "audio/mpeg": "mp3"}[mime]
		if link == "" || format == "" {
			result.State = "failed"
			return result, ""
		}
		operation = "submit"
		body = gin.H{"user": gin.H{"uid": claim.attempt.ID}, "audio": gin.H{"url": link, "format": format},
			"request": gin.H{"model_name": "bigmodel", "show_utterances": true, "enable_punc": true}}
	}
	request, err := nativeJSONRequest(ctx, http.MethodPost, endpoint.JoinPath("api/v3/auc/bigmodel", operation), body)
	if err != nil {
		return result, "configuration_invalid"
	}
	request.Header.Set("X-Api-Key", key)
	request.Header.Set("X-Api-Resource-Id", claim.job.Model)
	request.Header.Set("X-Api-Request-Id", id)
	if submit {
		request.Header.Set("X-Api-Sequence", "-1")
	}
	var response struct {
		AudioInfo struct {
			Duration int64 `json:"duration"`
		} `json:"audio_info"`
		Result *struct {
			Utterances []subtitleCue `json:"utterances"`
		} `json:"result"`
	}
	var target any = &response
	if submit {
		target = nil
	}
	status, headers, diagnostic := nativeHTTP(s.externalHTTP, request, target, nil)
	code := headers.Get("X-Api-Status-Code")
	result.DurationMS = response.AudioInfo.Duration
	if submit && rejectedSubmit(status) {
		result.State = "failed"
		return result, ""
	}
	// A silent result may have an empty body, so the status header is authoritative here.
	if !submit && code == "20000003" {
		result.State, result.ProviderJobID, result.subtitle = "succeeded", id, subtitleSRT(nil)
		return result, ""
	}
	if code == "20000001" || code == "20000002" {
		result.State, result.ProviderJobID = "running", id
		return result, ""
	}
	if diagnostic != "" && (code == "" || !strings.HasPrefix(code, "45")) {
		return result, diagnostic
	}
	result.ProviderJobID, result.State = id, "running"
	switch code {
	case "20000000":
		if !submit {
			if response.Result == nil {
				return result, "invalid_provider_response"
			}
			result.State, result.subtitle = "succeeded", subtitleSRT(response.Result.Utterances)
		}
	case "45000001", "45000002", "45000131", "45000132", "45000151":
		if !submit && claim.attempt.ProviderJobID == "" && code == "45000001" {
			return nativeResult{}, "provider_status_unknown"
		}
		result.State = "failed"
	default:
		return result, "invalid_provider_response"
	}
	return result, ""
}

func aliEncode(value string) string { return strings.ReplaceAll(url.QueryEscape(value), "+", "%20") }

func aliRequest(ctx context.Context, endpoint *url.URL, method, action, region string, credentials nativeCredentials, values url.Values) (*http.Request, error) {
	query := url.Values{"Action": {action}, "Version": {"2018-08-17"}, "Format": {"JSON"}, "RegionId": {region},
		"AccessKeyId": {credentials.AccessKey}, "SignatureMethod": {"HMAC-SHA1"}, "SignatureVersion": {"1.0"},
		"Timestamp": {time.Now().UTC().Format(time.RFC3339)}, "SignatureNonce": {newID()}}
	all := url.Values{}
	for key, val := range query {
		all[key] = val
	}
	for key, val := range values {
		all[key] = val
		if method == http.MethodGet {
			query[key] = val
		}
	}
	canonical := strings.ReplaceAll(all.Encode(), "+", "%20")
	mac := hmac.New(sha1.New, []byte(credentials.SecretKey+"&"))
	_, _ = io.WriteString(mac, method+"&%2F&"+aliEncode(canonical))
	query.Set("Signature", base64.StdEncoding.EncodeToString(mac.Sum(nil)))
	u := *endpoint
	u.RawQuery = query.Encode()
	var body io.Reader
	if method == http.MethodPost {
		body = strings.NewReader(values.Encode())
	}
	request, err := http.NewRequestWithContext(ctx, method, u.String(), body)
	if err == nil && body != nil {
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	return request, err
}

func (s *Service) fileTransASR(ctx context.Context, endpoint *url.URL, credentials nativeCredentials, claim claimedAttempt,
	submit bool, assets []gin.H) (nativeResult, string) {
	var result nativeResult
	method, action := http.MethodGet, "GetTaskResult"
	values := url.Values{"TaskId": {claim.attempt.ProviderJobID}}
	if submit {
		link, _ := nativeAsset(assets, "source_audio")
		if link == "" {
			result.State = "failed"
			return result, ""
		}
		data, _ := json.Marshal(gin.H{"appkey": credentials.AppKey, "file_link": link, "version": "4.0", "enable_sample_rate_adaptive": true})
		method, action, values = http.MethodPost, "SubmitTask", url.Values{"Task": {string(data)}}
	}
	request, err := aliRequest(ctx, endpoint, method, action, claim.provider.Region, credentials, values)
	if err != nil {
		return result, "configuration_invalid"
	}
	var response struct {
		TaskID string `json:"TaskId"`
		Status int    `json:"StatusCode"`
		Code   string `json:"Code"`
		Result struct {
			Sentences []struct {
				Start int64  `json:"BeginTime"`
				End   int64  `json:"EndTime"`
				Text  string `json:"Text"`
			} `json:"Sentences"`
		} `json:"Result"`
	}
	status, _, diagnostic := nativeHTTP(s.externalHTTP, request, &response, nil)
	if submit && rejectedSubmit(status) {
		result.State = "failed"
		return result, ""
	}
	if diagnostic != "" {
		return result, diagnostic
	}
	if !submit && response.TaskID != claim.attempt.ProviderJobID {
		return result, "invalid_provider_response"
	}
	result.ProviderJobID = response.TaskID
	switch response.Status {
	case 21050000, 21050003:
		if !artifactReference.MatchString(response.TaskID) {
			return result, "invalid_provider_response"
		}
		result.State = "running"
		if !submit {
			cues := make([]subtitleCue, 0, len(response.Result.Sentences))
			for _, sentence := range response.Result.Sentences {
				cues = append(cues, subtitleCue{Start: sentence.Start, End: sentence.End, Text: sentence.Text})
			}
			result.State, result.subtitle = "succeeded", subtitleSRT(cues)
		}
	case 21050001, 21050002:
		result.State = "running"
	default:
		if !strings.HasPrefix(response.Code, "Throttling") && (response.Status >= 40000000 && response.Status < 50000000 || submit && response.Code != "") {
			result.State = "failed"
		} else {
			return result, "invalid_provider_response"
		}
	}
	return result, ""
}

func (s *Service) stageNativeArtifact(ctx context.Context, claim claimedAttempt, result nativeResult) (providerReply, string) {
	reply := result.providerReply
	storageFailure := func(operation string, err error) (providerReply, string) {
		zap.L().Warn("AI result storage failed", zap.String("job_id", claim.job.ID),
			zap.String("attempt_id", claim.attempt.ID), zap.String("operation", operation),
			zap.String("error_type", fmt.Sprintf("%T", err)))
		return reply, "output_storage_unavailable"
	}
	var source io.Reader = bytes.NewReader(result.subtitle)
	if claim.job.Capability == "erase" || result.videoRequest != nil {
		client := *s.externalHTTP
		if claim.job.executionAdapter(claim.provider) == openDesign {
			client = *s.openDesignClient()
		}
		client.Timeout = 2 * time.Minute
		request := result.videoRequest
		reply.ArtifactRef = "generated-mp4"
		if request == nil {
			u, err := url.Parse(result.videoURL)
			if err != nil {
				return reply, "invalid_provider_response"
			}
			location := *u
			location.RawQuery, location.ForceQuery = "", false
			if _, ok := connectionURL(location.String()); !ok {
				return reply, "invalid_provider_response"
			}
			request, err = http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
			if err != nil {
				return reply, "invalid_provider_response"
			}
			reply.ArtifactRef = "clean-mp4"
		} else {
			client.CheckRedirect = videoDownloadRedirect
		}
		response, err := client.Do(request)
		if err != nil {
			return reply, "artifact_transfer_failed"
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK || response.ContentLength > 2<<30 {
			return reply, "artifact_transfer_failed"
		}
		reader := bufio.NewReader(response.Body)
		header, err := reader.Peek(12)
		if err != nil || string(header[4:8]) != "ftyp" {
			return reply, "artifact_validation_failed"
		}
		source = reader
	} else if claim.job.Capability == dramaAnalysis && result.archive != nil {
		source = result.archive
		reply.ArtifactRef = "drama-analysis-tar"
	} else if claim.job.executionAdapter(claim.provider) == volcVisual || claim.job.executionAdapter(claim.provider) == volcArkImages {
		source = bytes.NewReader(result.image)
		reply.ArtifactRef = "drawing-image"
	} else if claim.job.executionAdapter(claim.provider) == volcArkResponses {
		source = bytes.NewReader(result.text)
		reply.ArtifactRef = "generated-text"
	} else {
		if len(result.subtitle) == 0 || len(result.subtitle) > 2_000_000 {
			return reply, "artifact_validation_failed"
		}
		reply.ArtifactRef = "captions-srt"
	}
	digest := sha256.New()
	var destination io.Writer = digest
	artifact, seekable := source.(io.ReadSeeker)
	if !seekable {
		file, err := os.CreateTemp("", "workbench-ai-result-*")
		if err != nil {
			return storageFailure("create_temporary_file", err)
		}
		defer os.Remove(file.Name())
		defer file.Close()
		artifact = file
		destination = io.MultiWriter(file, digest)
	}
	size, err := io.Copy(destination, io.LimitReader(source, (2<<30)+1))
	if err != nil || size <= 0 || size > 2<<30 {
		return reply, "artifact_transfer_failed"
	}
	reply.SizeBytes, reply.SHA256 = size, hex.EncodeToString(digest.Sum(nil))
	store, err := s.files.resultStorage(s.db.WithContext(ctx), claim.job.ResultFileID, claim.job.TaskID)
	if err != nil {
		return storageFailure("resolve_backend", err)
	}
	key := outputObject(claim.attempt.ID, reply.ArtifactRef)
	_, matches, _ := store.verify(ctx, key, "", reply.SHA256, size)
	if matches {
		return reply, ""
	}
	if _, err = artifact.Seek(0, io.SeekStart); err != nil {
		return storageFailure("rewind_artifact", err)
	}
	if err := store.write(ctx, CloudAsset{ObjectKey: key, ContentType: "application/octet-stream", SHA256: reply.SHA256,
		SizeBytes: size, ExpiresAt: time.Now().UTC().Add(5 * time.Minute)}, artifact); err != nil {
		return storageFailure("write_artifact", err)
	}
	return reply, ""
}

func (s *Service) checkNativeAttempt(ctx context.Context, claim claimedAttempt, route string, links []gin.H) (providerReply, string) {
	var reply providerReply
	endpoint, credentials, ok := s.nativeSettings(claim.provider)
	if !ok {
		return reply, "configuration_missing"
	}
	protocol := claim.job.executionAdapter(claim.provider)
	if protocol != claim.provider.Adapter && protocol != volcArkResponses && protocol != volcArkImages {
		endpoint = nativeEndpoint(protocol, claim.provider.Region)
		if endpoint == nil {
			return reply, "configuration_missing"
		}
	}
	submit := route == "ensure" && !claim.attempt.SubmitStarted
	var textInput arkTextInput
	var imageInput arkImageRequest
	var videoInput magi2Request
	var openDesignInput openDesignVideoRequest
	if submit && protocol == openDesign {
		var diagnostic string
		openDesignInput, diagnostic = s.prepareOpenDesignVideo(ctx, endpoint, credentials.APIKey, claim.job)
		if diagnostic != "" {
			return providerReply{State: "failed", rejection: diagnostic, notSubmitted: true}, ""
		}
	}
	if submit && protocol == argoLink {
		var diagnostic string
		videoInput, diagnostic = s.prepareMagi2(ctx, endpoint, credentials.APIKey, claim.job)
		switch diagnostic {
		case "":
		case "argolink_invalid_input", "argolink_invalid_api_key", "argolink_api_key_disabled", "argolink_api_key_expired",
			"argolink_api_key_read_only", "argolink_access_denied":
			return providerReply{State: "failed", rejection: diagnostic, notSubmitted: true}, ""
		default:
			return reply, diagnostic
		}
	}
	if submit && protocol == volcArkResponses {
		var diagnostic string
		textInput, diagnostic = s.arkInput(ctx, claim.job)
		if diagnostic == "ark_invalid_source" {
			reply.State, reply.rejection = "failed", diagnostic
			return reply, ""
		}
		if diagnostic != "" {
			return reply, diagnostic
		}
	}
	if submit && protocol == volcArkImages {
		var diagnostic string
		imageInput, diagnostic = s.arkImageInput(ctx, claim.job)
		if diagnostic != "" {
			return providerReply{State: "failed", rejection: diagnostic, notSubmitted: true}, ""
		}
	}
	if submit {
		// Without a known task ID, repeating an ambiguous submission can incur another vendor charge.
		if !s.markAISubmitted(ctx, claim.attempt) {
			return reply, "provider_submission_lock_failed"
		}
	} else if claim.attempt.ProviderJobID == "" {
		if !claim.attempt.SubmitStarted {
			if route == "cancel" {
				reply.State = "canceled"
				reply.notSubmitted = protocol == argoLink || protocol == openDesign
				return reply, ""
			}
			if protocol == argoLink && route == "status" {
				reply.State, reply.notSubmitted = "failed", true
				reply.rejection = claim.attempt.LastError
				if reply.rejection == "" {
					reply.rejection = "argolink_submission_timeout"
				}
				return reply, ""
			}
			if protocol == volcVisual {
				reply.State, reply.rejection = "failed", "visual_rate_limit"
				return reply, ""
			}
			return reply, "provider_status_unknown"
		}
		if protocol != volcASR {
			return reply, "provider_submission_unknown"
		}
	}
	var result nativeResult
	var diagnostic string
	switch protocol {
	case aliyunDrama:
		result, diagnostic = s.aliyunDramaAnalysis(ctx, endpoint, credentials.APIKey, claim, route, submit, links)
	case argoLink:
		result, diagnostic = s.argolinkVideo(ctx, endpoint, credentials.APIKey, claim, submit, videoInput)
	case openDesign:
		result, diagnostic = s.openDesignVideo(ctx, endpoint, credentials.APIKey, claim, submit, openDesignInput)
	case volcVisual:
		result, diagnostic = s.visualDrawing(ctx, endpoint, credentials, claim, submit, links)
	case volcArkResponses:
		result, diagnostic = s.arkText(ctx, claim, credentials.APIKey, submit, textInput)
	case volcArkImages:
		result, diagnostic = s.arkImage(ctx, claim, credentials.APIKey, submit, imageInput)
	case volcMediaKit:
		if claim.job.Capability == dramaAnalysis {
			result, diagnostic = s.volcDramaAnalysis(ctx, endpoint, credentials.APIKey, claim, submit, links)
		} else {
			result, diagnostic = s.mediaKit(ctx, endpoint, credentials.APIKey, claim, submit, links)
		}
	case volcASR:
		result, diagnostic = s.doubaoASR(ctx, endpoint, credentials.APIKey, claim, submit, links)
	case aliyunASR:
		result, diagnostic = s.fileTransASR(ctx, endpoint, credentials, claim, submit, links)
	default:
		return reply, "configuration_missing"
	}
	if result.archive != nil {
		defer os.Remove(result.archive.Name())
		defer result.archive.Close()
	}
	if diagnostic != "" {
		if submit && protocol != volcASR {
			diagnostic = "provider_submission_unknown"
		}
		return result.providerReply, diagnostic
	}
	if result.State == "succeeded" {
		if claim.attempt.ProviderJobID != "" && result.ProviderJobID != claim.attempt.ProviderJobID {
			return result.providerReply, "provider_job_mismatch"
		}
		if result.directDrama != nil {
			return result.providerReply, ""
		}
		return s.stageNativeArtifact(ctx, claim, result)
	}
	return result.providerReply, ""
}
