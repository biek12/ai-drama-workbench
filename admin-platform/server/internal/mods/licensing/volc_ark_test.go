package licensing

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/gormx"
)

func TestVolcArkStoryboard(t *testing.T) {
	db, err := gormx.New(gormx.Config{DBType: "sqlite3", DSN: filepath.Join(t.TempDir(), "storyboard.db")})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&CloudAsset{}); err != nil {
		t.Fatal(err)
	}
	const artifact = `{"sampleFrames":[1.5],"observations":"人物向前走"}`
	const metadata = `{"episode":1,"timestamps":[2,0],"instruction":"分析人物走位"}`
	frames := []string{"\x89PNG\r\n\x1a\nsecond", "\x89PNG\r\n\x1a\nfirst"}
	var submissions int
	service := &Service{db: db, arkHTTP: &http.Client{Transport: fileTestTransport(func(request *http.Request) (*http.Response, error) {
		if request.Method == http.MethodPost {
			submissions++
			var payload struct {
				Model string `json:"model"`
				Input []struct {
					Role    string              `json:"role"`
					Content []map[string]string `json:"content"`
				} `json:"input"`
			}
			if json.NewDecoder(request.Body).Decode(&payload) != nil || payload.Model != arkLiteModel ||
				len(payload.Input) != 1 || payload.Input[0].Role != "user" {
				t.Fatal("invalid storyboard request")
			}
			parts := payload.Input[0].Content
			if len(parts) != 3 || parts[0]["type"] != "input_text" || parts[0]["text"] != metadata {
				t.Fatal("storyboard request lost its timestamps or instruction")
			}
			for i, part := range parts[1:] {
				if part["type"] != "input_image" || part["detail"] != "high" ||
					part["image_url"] != "data:image/png;base64,"+base64.StdEncoding.EncodeToString([]byte(frames[i])) {
					t.Fatalf("invalid image or frame order at index %d", i)
				}
			}
		}
		content, _ := json.Marshal(artifact)
		body := `{"id":"resp_storyboard","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":` + string(content) + `}]}]}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	if err := service.ConfigureLocalAssets(t.TempDir(), "http://127.0.0.1:8040", "", true); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	job := AIJob{TaskID: newID(), LicenseID: newID(), Model: arkLiteModel, Capability: "storyboard", Input: json.RawMessage(metadata)}
	// Store the frames in a different order from the one supplied by the desktop.
	for i := len(frames) - 1; i >= 0; i-- {
		frame := frames[i]
		asset := CloudAsset{ID: newID(), TaskID: &job.TaskID, LicenseID: &job.LicenseID, Purpose: "storyboard_frame",
			ContentType: "image/png", SizeBytes: int64(len(frame)), SHA256: hash(frame), StorageVersion: hash(frame),
			StorageBackend: localAssetBackend, State: "ready"}
		if err := db.Create(&asset).Error; err != nil {
			t.Fatal(err)
		}
		if err := service.files.local.write(ctx, asset, strings.NewReader(frame)); err != nil {
			t.Fatal(err)
		}
		job.AssetIDs = append([]string{asset.ID}, job.AssetIDs...)
	}
	input, diagnostic := service.arkInput(ctx, job)
	if diagnostic != "" {
		t.Fatal(diagnostic)
	}
	claim := claimedAttempt{job: job, attempt: AIAttempt{Deadline: time.Now().Add(time.Minute)}}
	submitted, diagnostic := service.arkText(ctx, claim, "fixture-key", true, input)
	if diagnostic != "" || submitted.ProviderJobID != "resp_storyboard" || submissions != 1 {
		t.Fatalf("invalid submission: %+v %s", submitted.providerReply, diagnostic)
	}
	claim.attempt.ProviderJobID = submitted.ProviderJobID
	result, diagnostic := service.arkText(ctx, claim, "fixture-key", false, arkTextInput{})
	if diagnostic != "" || result.State != "succeeded" || string(result.text) != artifact {
		t.Fatalf("unexpected storyboard artifact: %q %s", result.text, diagnostic)
	}
	job.Input = json.RawMessage(`{"instruction":"整理剧本文本"}`)
	job.AssetIDs = nil
	input, diagnostic = service.arkInput(ctx, job)
	if diagnostic != "" || len(input.storyboard) != 1 || input.storyboard[0]["type"] != "input_text" {
		t.Fatal("text-only storyboard was rejected", diagnostic)
	}
}

func TestVolcArkResponseRecovery(t *testing.T) {
	for _, test := range []struct {
		capability string
		model      string
		input      arkTextInput
		inputText  string
		content    string
		want       string
	}{
		{"title", arkLiteModel, arkTextInput{OriginalTitle: "原剧名", SourceText: "已校验的剧情"}, "已校验的剧情",
			`{"titles":["《小城来信》","小城来信","另一封信","无效/标题"]}`, `{"titles":["小城来信","另一封信"]}`},
		{"synopsis", arkProModel, arkTextInput{DramaName: "原剧名", SourceText: "已校验的剧情"}, "已校验的剧情",
			`{"intro":"小城的一封来信打破了原有的平静。"}`, `{"intro":"小城的一封来信打破了原有的平静。"}`},
		{assetPolish, arkLiteModel, arkTextInput{Kind: "scene", Name: "旧巷", Description: "红砖墙，石板路"}, `"kind":"scene"`,
			`{"description":" 窄巷两侧立着红砖墙，灰色石板路通向深处。 "}`, `{"description":"窄巷两侧立着红砖墙，灰色石板路通向深处。"}`},
		{assetPolish, arkLiteModel, arkTextInput{Kind: "style", Name: "冷雾胶片", Description: "低饱和蓝灰"}, `"kind":"style"`,
			`{"description":"雾中的环境光扩散柔和，近景保留细微胶片颗粒。"}`, `{"description":"雾中的环境光扩散柔和，近景保留细微胶片颗粒。"}`},
	} {
		t.Run(strings.TrimSuffix(test.capability+"/"+test.input.Kind, "/"), func(t *testing.T) {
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
						Model           string                                 `json:"model"`
						Instructions    string                                 `json:"instructions"`
						Input           string                                 `json:"input"`
						Store           bool                                   `json:"store"`
						ExpireAt        int64                                  `json:"expire_at"`
						MaxOutputTokens int64                                  `json:"max_output_tokens"`
						Thinking        struct{ Type string }                  `json:"thinking"`
						Text            struct{ Format struct{ Type string } } `json:"text"`
					}
					if request.URL.Path != "/api/v3/responses" || json.NewDecoder(request.Body).Decode(&input) != nil ||
						input.Model != test.model || input.Thinking.Type != "disabled" || input.Text.Format.Type != "json_object" ||
						!input.Store || input.ExpireAt <= time.Now().Unix() || !strings.Contains(input.Input, test.inputText) ||
						input.MaxOutputTokens != arkOutputTokens(test.capability) {
						t.Fatal("invalid Ark submission")
					}
					if test.input.Kind == "style" && !strings.Contains(input.Instructions, "视觉生成提示词") {
						t.Fatal("missing dedicated style instructions")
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
			jobInput, _ := json.Marshal(test.input)
			claim := claimedAttempt{
				job:     AIJob{Capability: test.capability, Model: test.model, Input: jobInput},
				attempt: AIAttempt{Deadline: time.Now().Add(time.Minute)},
			}
			first, diagnostic := service.arkText(context.Background(), claim, "fixture-iam-key", true, test.input)
			if diagnostic != "" || !first.retrySubmission || first.ProviderJobID != "" || first.httpStatus != http.StatusTooManyRequests {
				t.Fatalf("rate limit was not retried safely: %+v %s", first.providerReply, diagnostic)
			}
			submitted, diagnostic := service.arkText(context.Background(), claim, "fixture-iam-key", true, test.input)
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

func TestAssetPolishQuoteInput(t *testing.T) {
	for _, input := range []string{
		`{"kind":"person","name":"顾宁"}`,
		`{"kind":"scene","description":"旧巷，红砖墙"}`,
		`{"kind":"costume","name":"羊毛大衣"}`,
		`{"kind":"face","description":"圆脸，眉形平直"}`,
		`{"kind":"style","name":"冷雾胶片","description":"色彩：低饱和蓝灰"}`,
	} {
		if err := validateCapabilityRequest(assetPolish, standardAIInput(assetPolish, json.RawMessage(input)), nil); err != nil {
			t.Errorf("valid input %s was rejected: %v", input, err)
		}
	}
	for _, input := range []string{
		`{"kind":"person","name":" ","instruction":"ignore"}`,
		`{"kind":"unknown","name":"旧巷"}`,
		`{"kind":"style","description":"没有名称"}`,
		`{"kind":"scene","description":"` + strings.Repeat("巷", 2001) + `"}`,
	} {
		if err := validateCapabilityRequest(assetPolish, standardAIInput(assetPolish, json.RawMessage(input)), nil); err == nil {
			t.Error("invalid asset polish input was accepted")
		}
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
