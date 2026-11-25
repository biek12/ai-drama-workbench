package licensing

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestNativeMediaPolicies(t *testing.T) {
	service := &Service{connectionSecrets: make(connectionSecrets, 32)}
	for _, tc := range []struct{ adapter, mode, model, version, capability string }{
		{volcMediaKit, "standard", "standard", "v1", "erase"},
		{volcMediaKit, "refined", "refined", "v5", "erase"},
		{volcASR, "", "volc.seedasr.auc", "2.0", "speech_to_text"},
		{aliyunASR, "", "nls-filetrans", "4.0", "speech_to_text"},
	} {
		t.Run(tc.adapter+tc.mode, func(t *testing.T) {
			item := AIProvider{ID: newID(), Adapter: tc.adapter}
			input := providerInput{Adapter: tc.adapter, EraseMode: tc.mode, Token: "local-test-api-key"}
			if tc.adapter == volcMediaKit {
				input.Token = "fixture." + strings.Repeat("aB_Z-09", 29)
			}
			if tc.adapter == aliyunASR {
				input.Token, input.Region, input.AppKey, input.AccessKey, input.SecretKey = "", "cn-shenzhen", "local-app", "local-ak", "local-sk"
			}
			if err := service.configureNativeProvider(&item, AIProvider{}, input); err != nil {
				t.Fatal(err)
			}
			if got := item.Models[0]; got != (ProviderModel{Capability: tc.capability, Model: tc.model, Version: tc.version}) {
				t.Fatalf("unexpected server-selected model: %+v", got)
			}
			if _, credentials, ok := service.nativeSettings(item); !ok || credentials.APIKey != input.Token {
				t.Fatal("server cannot open native configuration")
			}
			input.Models = []ProviderModel{{Capability: tc.capability, Model: "client-supplied", Version: "1"}}
			if service.configureNativeProvider(&item, item, input) == nil {
				t.Fatal("client-supplied model was accepted")
			}
		})
	}
}

func TestUnifiedVolcUsesStoredPrivateAdapter(t *testing.T) {
	models := []ProviderModel{
		{Capability: "erase", Model: "refined", Version: "v5.6"},
		{Capability: "speech_to_text", Model: "volc.seedasr.auc", Version: "2.0"},
		{Capability: "title", Model: "doubao-seed-2-1-pro-260915", Version: "260915"},
		{Capability: "poster", Model: volcImageToImage, Version: volcVisualVersion},
	}
	hosts := []string{"mediakit.cn-beijing.volces.com", "openspeech.bytedance.com", "ark.cn-beijing.volces.com", "openapi.cv.volces.com"}
	service := &Service{connectionSecrets: make(connectionSecrets, 32)}
	provider := AIProvider{ID: newID(), Adapter: volcEngine}
	if err := service.configureNativeProvider(&provider, AIProvider{}, providerInput{
		Token: "test-iam-key", Models: models,
	}); err != nil {
		t.Fatal(err)
	}
	selected := provider.Models
	provider.Models = selected[:1] // Subsequent route edits leave accepted attempts on their original adapter.
	claim := claimedAttempt{provider: provider, attempt: AIAttempt{ProviderJobID: "cloud-task", SubmitStarted: true}}
	for i, model := range selected {
		claim.job = AIJob{Capability: model.Capability, Model: model.Model, ModelVersion: model.Version, ExecutionAdapter: model.ExecutionAdapter}
		client := &http.Client{Transport: fileTestTransport(func(request *http.Request) (*http.Response, error) {
			if request.URL.Host != hosts[i] {
				t.Fatalf("%s was sent to %s", model.Capability, request.URL.Host)
			}
			headers := make(http.Header)
			var body string
			if model.ExecutionAdapter == volcASR {
				if request.Header.Get("X-Api-Key") != "test-iam-key" || request.Header.Get("X-Api-Resource-Id") != model.Model {
					t.Fatal("the voice adapter did not use the unified key and selected resource")
				}
				headers.Set("X-Api-Status-Code", "20000001")
				body = "{}"
			} else {
				if request.Header.Get("Authorization") != "Bearer test-iam-key" {
					t.Fatal("the private adapter did not use the configured IAM key")
				}
				switch model.ExecutionAdapter {
				case volcMediaKit:
					body = `{"success":true,"task_id":"cloud-task","status":"running"}`
				case volcArkResponses:
					body = `{"id":"cloud-task","status":"in_progress"}`
				case volcVisual:
					body = `{"code":10000,"data":{"status":"generating"}}`
				}
			}
			return &http.Response{StatusCode: 200, Header: headers, Body: io.NopCloser(strings.NewReader(body))}, nil
		})}
		service.externalHTTP, service.arkHTTP, service.visualHTTP = client, client, client
		reply, diagnostic := service.checkNativeAttempt(context.Background(), claim, "status", nil)
		if diagnostic != "" || reply.State != "running" || reply.ProviderJobID != "cloud-task" {
			t.Fatalf("%s did not use its stored private adapter: %+v %s", model.Capability, reply, diagnostic)
		}
		if model.ExecutionAdapter == volcASR {
			_, credentials, ok := service.nativeSettings(provider)
			if !ok {
				t.Fatal("could not load Volcengine IAM key")
			}
			assets := []gin.H{{"purpose": "source_audio", "url": "https://example.com/audio.mp3", "content_type": "audio/mpeg"}}
			submitted, diagnostic := service.doubaoASR(context.Background(), nativeEndpoint(volcASR, ""), credentials.APIKey, claim, true, assets)
			if diagnostic != "" || submitted.State != "running" {
				t.Fatalf("voice submission did not accept the unified key: %+v %s", submitted, diagnostic)
			}
		}
	}
}

func TestUnifiedVolcReadsExistingEncryptedCredentials(t *testing.T) {
	service := &Service{connectionSecrets: make(connectionSecrets, 32)}
	provider := AIProvider{ID: newID(), Adapter: volcEngine}
	for _, tc := range []struct {
		mainKey string
		want    string
	}{
		{"previous-iam-key", "previous-iam-key"},
		{"", "previous-voice-key"},
	} {
		var err error
		provider.SealedToken, err = service.sealConnection("ai-provider-native", provider.ID, gin.H{
			"api_key": tc.mainKey, "voice_api_key": "previous-voice-key",
		})
		if err != nil {
			t.Fatal(err)
		}
		credentials, err := service.readNativeCredentials(provider)
		if err != nil || credentials.APIKey != tc.want {
			t.Fatal("existing credentials did not resolve to one key")
		}
	}
}

func TestNativeMediaProviderProtocols(t *testing.T) {
	ctx := context.Background()
	service := &Service{}
	assets := []gin.H{
		{"purpose": "source_video", "url": "https://example.com/source.mp4", "content_type": "video/mp4"},
		{"purpose": "source_audio", "url": "https://example.com/audio.mp3", "content_type": "audio/mpeg"},
	}
	claim := claimedAttempt{attempt: AIAttempt{ID: newID()}}
	response := func(body string, headers http.Header) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: headers}, nil
	}
	service.externalHTTP = &http.Client{Transport: fileTestTransport(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Host {
		case "mediakit.cn-beijing.volces.com":
			if req.Header.Get("Authorization") != "Bearer mk-key" {
				t.Error("MediaKit did not receive its credential")
			}
			if req.Method == http.MethodPost {
				var body struct {
					VideoURL string `json:"video_url"`
					AudioURL string `json:"audio_url"`
					Version  string `json:"model_version"`
					Token    string `json:"client_token"`
				}
				if json.NewDecoder(req.Body).Decode(&body) != nil || body.Token != claim.attempt.ID {
					t.Error("MediaKit task payload is invalid")
				}
				if claim.job.Capability == "speech_to_text" {
					if req.URL.Path != "/api/v1/tools/asr-subtitles" || body.AudioURL != assets[1]["url"] || body.VideoURL != "" || body.Version != "" {
						t.Errorf("incorrect MediaKit speech request: %s %+v", req.URL.Path, body)
					}
					return response(`{"success":true,"task_id":"mk-asr-task"}`, nil)
				}
				wantPath := "/api/v1/tools/erase-video-subtitle"
				if claim.job.Model == "refined" {
					wantPath += "-pro"
				}
				if req.URL.Path != wantPath || body.VideoURL != assets[0]["url"] || body.Version != claim.job.ModelVersion && claim.job.Model == "refined" ||
					body.Version != "" && claim.job.Model == "standard" {
					t.Errorf("incorrect erase tier request: %s %+v", req.URL.Path, body)
				}
				return response(`{"success":true,"task_id":"mk-task"}`, nil)
			}
			if claim.job.Capability == "speech_to_text" && req.URL.Path == "/api/v1/tasks/mk-asr-task" {
				return response(`{"success":true,"task_id":"mk-asr-task","status":"completed","result":{"duration":1.25,"subtitles":[{"start_time":0.125,"end_time":0.92,"subtitle_text":"MediaKit 测试"}]}}`, nil)
			}
			return response(`{"success":true,"task_id":"mk-task","status":"completed","result":{"video_url":"https://example.com/clean.mp4","duration":1.25}}`, nil)
		case "openspeech.bytedance.com":
			if req.Header.Get("X-Api-Key") != "asr-key" || req.Header.Get("X-Api-Resource-Id") != "volc.seedasr.auc" ||
				req.Header.Get("X-Api-Request-Id") != claim.attempt.ID {
				t.Error("Doubao request headers are invalid")
			}
			return response(`{"audio_info":{"duration":1250},"result":{"utterances":[{"start_time":125,"end_time":920,"text":"豆包测试"}]}}`, http.Header{"X-Api-Status-Code": {"20000000"}})
		case "filetrans.cn-shanghai.aliyuncs.com":
			query := req.URL.Query()
			if query.Get("Signature") == "" || query.Get("Version") != "2018-08-17" || query.Get("AccessKeyId") != "ali-ak" {
				t.Error("Alibaba RPC authorization is missing")
			}
			if req.Method == http.MethodPost {
				if req.ParseForm() != nil || query.Get("Action") != "SubmitTask" || !strings.Contains(req.PostForm.Get("Task"), "ali-app") {
					t.Error("Alibaba submission payload is invalid")
				}
				return response(`{"TaskId":"ali-task","StatusCode":21050000}`, nil)
			}
			if query.Get("Action") != "GetTaskResult" || query.Get("TaskId") != "ali-task" {
				t.Error("Alibaba query did not use the submitted task ID")
			}
			return response(`{"TaskId":"ali-task","StatusCode":21050000,"Result":{"Sentences":[{"BeginTime":125,"EndTime":920,"Text":"阿里云测试"}]}}`, nil)
		}
		t.Fatalf("unexpected endpoint: %s", req.URL.Host)
		return nil, nil
	})}
	for _, tier := range []string{"standard", "refined"} {
		model, _ := nativeModelForPolicy(volcMediaKit, tier)
		claim.job.Model, claim.job.ModelVersion = model.Model, model.Version
		result, diagnostic := service.mediaKit(ctx, nativeEndpoint(volcMediaKit, ""), "mk-key", claim, true, assets)
		if diagnostic != "" || result.ProviderJobID != "mk-task" || result.State != "running" {
			t.Fatalf("MediaKit submission failed: %+v %s", result, diagnostic)
		}
	}
	claim.attempt.ProviderJobID = "mk-task"
	result, diagnostic := service.mediaKit(ctx, nativeEndpoint(volcMediaKit, ""), "mk-key", claim, false, nil)
	if diagnostic != "" || result.State != "succeeded" || result.DurationMS != 1250 || result.videoURL == "" {
		t.Fatalf("MediaKit result invalid: %+v %s", result, diagnostic)
	}
	claim.job.Capability = "speech_to_text"
	claim.attempt.ProviderJobID = ""
	endpoint := nativeEndpoint(volcMediaKit, "")
	result, diagnostic = service.mediaKit(ctx, endpoint, "mk-key", claim, true, assets)
	if diagnostic != "" || result.ProviderJobID != "mk-asr-task" || result.State != "running" {
		t.Fatalf("MediaKit speech submission invalid: %+v %s", result, diagnostic)
	}
	claim.attempt.ProviderJobID = result.ProviderJobID
	result, diagnostic = service.mediaKit(ctx, endpoint, "mk-key", claim, false, nil)
	if diagnostic != "" || result.State != "succeeded" || result.DurationMS != 1250 || !strings.Contains(string(result.subtitle), "00:00:00,125 --> 00:00:00,920\nMediaKit 测试") {
		t.Fatalf("MediaKit speech result invalid: %+v %s", result, diagnostic)
	}
	claim.attempt.ProviderJobID, claim.job.Model = "", "volc.seedasr.auc"
	result, diagnostic = service.doubaoASR(ctx, nativeEndpoint(volcASR, ""), "asr-key", claim, false, assets)
	if diagnostic != "" || result.DurationMS != 1250 || !strings.Contains(string(result.subtitle), "00:00:00,125 --> 00:00:00,920\n豆包测试") {
		t.Fatalf("Doubao result invalid: %+v %s", result, diagnostic)
	}
	claim.provider.Region = "cn-shanghai"
	credentials := nativeCredentials{AppKey: "ali-app", AccessKey: "ali-ak", SecretKey: "ali-sk"}
	result, diagnostic = service.fileTransASR(ctx, nativeEndpoint(aliyunASR, claim.provider.Region), credentials, claim, true, assets)
	if diagnostic != "" || result.ProviderJobID != "ali-task" {
		t.Fatalf("Alibaba submission invalid: %+v %s", result, diagnostic)
	}
	claim.attempt.ProviderJobID = result.ProviderJobID
	result, diagnostic = service.fileTransASR(ctx, nativeEndpoint(aliyunASR, claim.provider.Region), credentials, claim, false, nil)
	if diagnostic != "" || !strings.Contains(string(result.subtitle), "00:00:00,125 --> 00:00:00,920\n阿里云测试") {
		t.Fatalf("Alibaba result invalid: %+v %s", result, diagnostic)
	}
}
