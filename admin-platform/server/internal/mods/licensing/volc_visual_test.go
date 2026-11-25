package licensing

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestVisualQuoteModel(t *testing.T) {
	service := &Service{connectionSecrets: make(connectionSecrets, 32)}
	provider := AIProvider{ID: newID(), Adapter: volcVisual}
	if err := service.configureNativeProvider(&provider, AIProvider{}, providerInput{Token: "test-api-key"}); err != nil {
		t.Fatal(err)
	}
	if endpoint, credential, ok := service.nativeSettings(provider); !ok || credential.APIKey != "test-api-key" || endpoint.Host != "openapi.cv.volces.com" {
		t.Fatal("visual credentials were not restored")
	}
	reference := []CloudAsset{{Purpose: "reference_image", ContentType: "image/png", SizeBytes: 100}}
	for _, test := range []struct {
		capability string
		input      string
		assets     []CloudAsset
		want       string
	}{
		{"poster", `{"title":"测试剧"}`, nil, volcTextToImage},
		{"poster", `{"title":"测试剧"}`, reference, volcImageToImage},
		{"poster", `{"title":"测试剧"}`, []CloudAsset{{Purpose: "reference_image", ContentType: "image/webp", SizeBytes: 100}}, ""},
		{"image_effects", `{"template_id":"my_world"}`, reference, volcImageEffects},
		{"image_effects", `{"template_id":"invalid"}`, reference, ""},
		{"image_effects", `{"template_id":"my_world"}`, nil, ""},
	} {
		model, ok := providerModelFor(provider, test.capability)
		if !ok {
			t.Fatalf("missing model for %s", test.capability)
		}
		model, err := visualQuoteModel(model, json.RawMessage(test.input), test.assets)
		if test.want == "" && err == nil || test.want != "" && (err != nil || model.Model != test.want || model.Version != volcVisualVersion) {
			t.Fatalf("%s: picked %+v, error %v, want %q", test.input, model, err, test.want)
		}
	}
}

func TestVisualDrawingProtocol(t *testing.T) {
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 2, 3))); err != nil {
		t.Fatal(err)
	}
	const reference = "https://storage.example.com/poster?signature=example"
	for _, test := range []struct {
		model  string
		token  providerInput
		inline bool
	}{
		{volcTextToImage, providerInput{Token: "test-api-key"}, false},
		{volcImageToImage, providerInput{Token: "test-api-key"}, false},
		{volcImageToImage, providerInput{Token: "test-api-key"}, true},
		{volcImageEffects, providerInput{Token: "test-api-key"}, false},
		{volcTextToImage, providerInput{AccessKey: "test-ak", SecretKey: "test-sk"}, false},
	} {
		model := test.model
		method := "api-key"
		if test.token.Token == "" {
			method = "access-key"
		}
		t.Run(model+"/"+method, func(t *testing.T) {
			assets := []gin.H{{"purpose": "reference_image", "url": reference}}
			if test.inline {
				assets = []gin.H{{"purpose": "reference_image", "image_bytes": picture.Bytes()}}
			}
			requests := 0
			service := &Service{connectionSecrets: make(connectionSecrets, 32)}
			provider := AIProvider{ID: newID(), Adapter: volcVisual}
			if err := service.configureNativeProvider(&provider, AIProvider{}, test.token); err != nil {
				t.Fatal(err)
			}
			endpoint, credential, ok := service.nativeSettings(provider)
			if !ok {
				t.Fatal("visual provider configuration unavailable")
			}
			service.externalHTTP = &http.Client{Transport: fileTestTransport(func(request *http.Request) (*http.Response, error) {
				requests++
				status, body := http.StatusOK, ""
				if request.URL.Host == "images.example.com" {
					if request.Method != http.MethodGet || request.Header.Get("Authorization") != "" || request.URL.Query().Get("token") != "temporary" {
						t.Error("invalid artifact download request")
					}
					return &http.Response{StatusCode: status, Body: io.NopCloser(bytes.NewReader(picture.Bytes()))}, nil
				}
				raw, err := io.ReadAll(request.Body)
				var input map[string]any
				if err != nil || json.Unmarshal(raw, &input) != nil {
					t.Fatal("invalid body")
				}
				if request.Method != http.MethodPost || input["req_key"] != model {
					t.Errorf("invalid visual request: %s", request.URL)
				}
				action := request.URL.Query().Get("Action")
				if method == "api-key" {
					if request.URL.Host != "openapi.cv.volces.com" || request.URL.RawQuery != "" ||
						request.Header.Get("Authorization") != "Bearer test-api-key" || request.Header.Get("X-Date") != "" {
						t.Errorf("invalid API Key request: %s", request.URL)
					}
					switch request.URL.Path {
					case "/api/common/v3/submit_task_v2":
						action = "CVSync2AsyncSubmitTask"
					case "/api/common/v3/get_result_v2":
						action = "CVSync2AsyncGetResult"
					}
				} else {
					sum := sha256.Sum256(raw)
					date := request.Header.Get("X-Date")
					if len(date) < 8 {
						t.Fatal("missing signing timestamp")
					}
					prefix := "HMAC-SHA256 Credential=test-ak/" + date[:8] + "/cn-north-1/cv/request"
					if request.URL.Host != "visual.volcengineapi.com" || request.URL.Path != "/" || request.URL.Query().Get("Version") != volcVisualVersion ||
						!strings.HasPrefix(request.Header.Get("Authorization"), prefix) || request.Header.Get("X-Content-Sha256") != hex.EncodeToString(sum[:]) {
						t.Errorf("invalid signed request: %s", request.URL)
					}
				}
				switch action {
				case "CVSync2AsyncSubmitTask":
					switch model {
					case volcTextToImage:
						if input["width"] != float64(1056) || input["height"] != float64(1584) || !strings.Contains(fmt.Sprint(input["prompt"]), "测试剧") || input["image_urls"] != nil {
							t.Error("incorrect text-to-image payload")
						}
					case volcImageToImage:
						if !strings.Contains(fmt.Sprint(input["prompt"]), "测试剧") {
							t.Error("incorrect image-to-image payload")
						}
						if test.inline {
							var inline struct {
								Images [][]byte `json:"binary_data_base64"`
							}
							if json.Unmarshal(raw, &inline) != nil || len(inline.Images) != 1 ||
								!bytes.Equal(inline.Images[0], picture.Bytes()) || input["image_urls"] != nil {
								t.Error("local reference must be transmitted as one Base64 image")
							}
						} else if !reflect.DeepEqual(input["image_urls"], []any{reference}) {
							t.Error("incorrect remote reference URL")
						}
					case volcImageEffects:
						if input["image_input1"] != reference || input["template_id"] != "my_world" || input["prompt"] != nil {
							t.Error("incorrect effects payload")
						}
					}
					if requests == 1 {
						status, body = http.StatusTooManyRequests, `{"code":50430}`
					} else {
						body = `{"code":10000,"data":{"task_id":"art-task"}}`
					}
				case "CVSync2AsyncGetResult":
					if input["task_id"] != "art-task" || input["req_json"] != `{"return_url":false}` {
						t.Error("incorrect poll payload")
					}
					body = `{"code":10000,"data":{"status":"done","image_urls":["https://images.example.com/result?token=temporary"]}}`
				default:
					t.Fatal("unexpected visual action")
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}
			service.visualHTTP = service.externalHTTP
			claim := claimedAttempt{job: AIJob{Model: model, Input: json.RawMessage(`{"title":"测试剧","template_id":"my_world"}`)},
				attempt: AIAttempt{Deadline: time.Now().Add(time.Minute)}}
			first, diagnostic := service.visualDrawing(context.Background(), endpoint, credential, claim, true, assets)
			if diagnostic != "" || !first.retrySubmission || first.ProviderJobID != "" {
				t.Fatalf("unexpected rate limit outcome: %s %+v", diagnostic, first.providerReply)
			}
			submit, diagnostic := service.visualDrawing(context.Background(), endpoint, credential, claim, true, assets)
			if diagnostic != "" || submit.State != "running" || submit.ProviderJobID != "art-task" {
				t.Fatalf("unexpected submit outcome: %s %+v", diagnostic, submit.providerReply)
			}
			claim.attempt.ProviderJobID = submit.ProviderJobID
			result, diagnostic := service.visualDrawing(context.Background(), endpoint, credential, claim, false, nil)
			if diagnostic != "" || result.State != "succeeded" || !bytes.Equal(result.image, picture.Bytes()) || requests != 4 {
				t.Fatalf("unexpected result: %s %+v (%d requests)", diagnostic, result.providerReply, requests)
			}
		})
	}
}

func TestMediaKitDrawingUsesExistingAPIKey(t *testing.T) {
	service := &Service{connectionSecrets: make(connectionSecrets, 32)}
	provider := AIProvider{ID: newID(), Adapter: volcMediaKit}
	input := providerInput{Token: "same-iam-key", Capabilities: []string{"erase", "speech_to_text", "poster", "image_effects"}, EraseMode: "standard"}
	if err := service.configureNativeProvider(&provider, AIProvider{}, input); err != nil {
		t.Fatal(err)
	}
	requests := 0
	service.externalHTTP = &http.Client{Transport: fileTestTransport(func(request *http.Request) (*http.Response, error) {
		requests++
		if request.Header.Get("Authorization") != "Bearer same-iam-key" {
			t.Error("worker did not reuse the configured provider credential")
		}
		var body string
		switch request.URL.Host {
		case "openapi.cv.volces.com":
			if request.Method != http.MethodPost || request.URL.Path != "/api/common/v3/get_result_v2" {
				t.Errorf("unexpected drawing request: %s", request.URL)
			}
			body = `{"code":10000,"data":{"status":"generating"}}`
		case "mediakit.cn-beijing.volces.com":
			if request.Method != http.MethodGet || request.URL.Path != "/api/v1/tasks/cloud-task" {
				t.Errorf("unexpected MediaKit request: %s", request.URL)
			}
			body = `{"success":true,"task_id":"cloud-task","status":"running"}`
		default:
			t.Errorf("unexpected endpoint: %s", request.URL)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	service.visualHTTP = service.externalHTTP

	claim := claimedAttempt{provider: provider, attempt: AIAttempt{ProviderJobID: "cloud-task", SubmitStarted: true}}
	for _, model := range provider.Models {
		claim.job.Capability, claim.job.Model, claim.job.ModelVersion = model.Capability, model.Model, model.Version
		result, diagnostic := service.checkNativeAttempt(context.Background(), claim, "status", nil)
		if diagnostic != "" || result.State != "running" || result.ProviderJobID != "cloud-task" {
			t.Fatalf("failed to route %s: %+v %s", model.Capability, result, diagnostic)
		}
	}
	if requests != 4 {
		t.Fatalf("expected one request for each configured capability, got %d", requests)
	}
}
