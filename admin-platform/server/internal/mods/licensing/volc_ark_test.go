package licensing

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestVolcArkResponseRecovery(t *testing.T) {
	for _, test := range []struct {
		capability string
		model      string
		content    string
		want       string
	}{
		{"title", arkLiteModel, `{"titles":["《小城来信》","小城来信","另一封信","无效/标题"]}`, `{"titles":["小城来信","另一封信"]}`},
		{"synopsis", "doubao-seed-2-1-pro-260915", `{"intro":"小城的一封来信打破了原有的平静。"}`, `{"intro":"小城的一封来信打破了原有的平静。"}`},
	} {
		t.Run(test.capability, func(t *testing.T) {
			const host = "ark.cn-beijing.volces.com"
			const id = "resp_fixture"
			var submissions, lookups int
			service := &Service{arkHTTP: &http.Client{Transport: fileTestTransport(func(request *http.Request) (*http.Response, error) {
				if request.URL.Host != host || request.Header.Get("Authorization") != "Bearer fixture-iam-key" {
					t.Fatal("request used the wrong host or credential")
				}
				status, body := http.StatusOK, `{"id":"resp_fixture","status":"completed"}`
				switch request.Method {
				case http.MethodPost:
					submissions++
					var input struct {
						Model    string                                 `json:"model"`
						Input    string                                 `json:"input"`
						Store    bool                                   `json:"store"`
						ExpireAt int64                                  `json:"expire_at"`
						Thinking struct{ Type string }                  `json:"thinking"`
						Text     struct{ Format struct{ Type string } } `json:"text"`
					}
					if request.URL.Path != "/api/v3/responses" || json.NewDecoder(request.Body).Decode(&input) != nil ||
						input.Model != test.model || input.Thinking.Type != "disabled" || input.Text.Format.Type != "json_object" ||
						!input.Store || input.ExpireAt <= time.Now().Unix() || !strings.Contains(input.Input, "已校验的剧情") {
						t.Fatal("invalid Ark submission")
					}
					if submissions == 1 {
						status, body = http.StatusTooManyRequests, `{}`
					}
				case http.MethodGet:
					lookups++
					if request.URL.Path != "/api/v3/responses/"+id {
						t.Fatal("response was not retrieved by ID")
					}
					escaped, _ := json.Marshal(test.content)
					body = `{"id":"resp_fixture","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":` +
						string(escaped) + `}]}]}`
				default:
					t.Fatal("unexpected Ark method")
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}}
			claim := claimedAttempt{
				job:     AIJob{Capability: test.capability, Model: test.model},
				attempt: AIAttempt{Deadline: time.Now().Add(time.Minute)},
			}
			input := arkTextInput{OriginalTitle: "原剧名", SourceText: "已校验的剧情"}
			first, diagnostic := service.arkText(context.Background(), claim, "fixture-iam-key", true, input)
			if diagnostic != "" || !first.retrySubmission || first.ProviderJobID != "" || first.httpStatus != http.StatusTooManyRequests {
				t.Fatalf("rate limit was not retried safely: %+v %s", first.providerReply, diagnostic)
			}
			submitted, diagnostic := service.arkText(context.Background(), claim, "fixture-iam-key", true, input)
			if diagnostic != "" || submitted.State != "running" || submitted.ProviderJobID != id {
				t.Fatalf("response ID was not retained: %+v %s", submitted.providerReply, diagnostic)
			}
			claim.attempt.ProviderJobID = submitted.ProviderJobID
			for range 2 {
				result, diagnostic := service.arkText(context.Background(), claim, "fixture-iam-key", false, arkTextInput{})
				if diagnostic != "" || result.State != "succeeded" || string(result.text) != test.want {
					t.Fatalf("unexpected artifact: %q %s", result.text, diagnostic)
				}
			}
			if submissions != 2 || lookups != 2 {
				t.Fatalf("unexpected operation counts: %d submissions and %d lookups", submissions, lookups)
			}
		})
	}
}

func TestVolcArkModelNotOpen(t *testing.T) {
	service := &Service{arkHTTP: &http.Client{Transport: fileTestTransport(func(_ *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusNotFound, Body: io.NopCloser(strings.NewReader(
			`{"error":{"code":"ModelNotOpen","message":"account details must not become a diagnostic"}}`,
		))}, nil
	})}}
	claim := claimedAttempt{job: AIJob{Capability: "title", Model: arkLiteModel}}
	result, diagnostic := service.arkText(context.Background(), claim, "fixture-key", true, arkTextInput{OriginalTitle: "测试剧"})
	if diagnostic != "" || result.State != "failed" || !result.notSubmitted || result.rejection != "ark_model_not_open" ||
		result.httpStatus != http.StatusNotFound || result.diagnostic != "ModelNotOpen" {
		t.Fatalf("unexpected model activation error: %+v %s", result.providerReply, diagnostic)
	}
}
