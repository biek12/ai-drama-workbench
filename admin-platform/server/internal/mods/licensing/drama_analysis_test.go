package licensing

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func dramaTestPackage(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var data bytes.Buffer
	compressed := gzip.NewWriter(&data)
	writer := tar.NewWriter(compressed)
	for name, value := range files {
		if err := writer.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: int64(len(value))}); err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(writer, value); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := compressed.Close(); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func readDramaTestPackage(t *testing.T, file *os.File) map[string]string {
	t.Helper()
	defer os.Remove(file.Name())
	defer file.Close()
	compressed, err := gzip.NewReader(file)
	if err != nil {
		t.Fatal(err)
	}
	defer compressed.Close()
	entries := tar.NewReader(compressed)
	result := map[string]string{}
	for {
		entry, err := entries.Next()
		if err == io.EOF {
			return result
		}
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(entries)
		if err != nil {
			t.Fatal(err)
		}
		result[entry.Name] = string(data)
	}
}

func TestVolcDramaAnalysisPreservesFullPackage(t *testing.T) {
	const structured = `{"Plot":"介绍","Scenes":[{"Id":0,"Segments":[{"Id":0,"Camera":{"Angle":"平视"},"Visual":{"Lighting":"自然光"}}]}],"People":[{"Id":"P1","Looks":"短发","MicroExpression":"轻微皱眉"}],"Dialogues":[{"Id":0,"PeopleId":"P1","StartInVideoMillis":100,"EmotionId":"neutral","HasOnlyToneWords":null}],"Videos":[{"Vid":"vid-1","SpeechAudioFile":"speech.mp3"}],"FutureField":{"value":[1,null,false]}}`
	supplied := map[string]string{"result.json": structured, "script.md": "# 第一集", "faces/小林/12.jpg": "portrait",
		"scene_frames/000/0001.jpg": "location", "speech.mp3": "audio", "background.mp3": "music"}
	packaged := dramaTestPackage(t, supplied)
	var calls []string
	var linkExpired bool
	service := &Service{externalHTTP: &http.Client{Transport: fileTestTransport(func(req *http.Request) (*http.Response, error) {
		calls = append(calls, req.Method+" "+req.URL.Path)
		okJSON := func(value string) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(value))}, nil
		}
		switch req.URL.Path {
		case "/api/v1/tools/drama-script":
			var input struct {
				URLs   []string          `json:"video_urls"`
				Full   bool              `json:"return_pkg"`
				Token  string            `json:"client_token"`
				Format dramaScriptFormat `json:"script_format"`
			}
			if err := json.NewDecoder(req.Body).Decode(&input); err != nil || !input.Full || input.Token != "sequence-id" ||
				len(input.URLs) != 1 || input.URLs[0] != "https://media.example.com/source.mp4?sig=abc" ||
				input.Format.Instructions != "逐场分组" || req.Header.Get("Authorization") != "Bearer native-key" {
				t.Fatalf("unexpected submit request: %+v / %v", input, err)
			}
			return okJSON(`{"success":true,"task_id":"drama-1","request_id":"create-request"}`)
		case "/api/v1/tasks/drama-1":
			return okJSON(`{"success":true,"task_id":"drama-1","request_id":"poll-request","status":"completed","expires_at":123,"created_at":10,"finished_at":11,"result":{"result_url":"https://cdn.example.com/outputs.tar.gz?sig=test","duration":8.02,"drama_script_task_id":"provider-script","script_warnings":[{"code":"missing_source_field","scope":"/Scenes/0","field":"location","message":"缺少地点"}]}}`)
		case "/outputs.tar.gz":
			if req.Header.Get("Authorization") != "" || req.URL.Query().Get("sig") != "test" {
				t.Fatal("download must use only its signed link")
			}
			if linkExpired {
				return &http.Response{StatusCode: http.StatusForbidden, Body: io.NopCloser(strings.NewReader(""))}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(packaged))}, nil
		default:
			t.Fatalf("unexpected request %s", req.URL)
			return nil, nil
		}
	})}}
	ctx := context.Background()
	endpoint := nativeEndpoint(volcMediaKit, "")
	claim := claimedAttempt{job: AIJob{Input: json.RawMessage(`{"provider":"volc","script_format":{"instructions":"逐场分组"}}`)},
		attempt: AIAttempt{ID: "sequence-id"}}
	result, diagnostic := service.volcDramaAnalysis(ctx, endpoint, "native-key", claim, true,
		[]gin.H{{"purpose": "source_video", "url": "https://media.example.com/source.mp4?sig=abc"}})
	if diagnostic != "" || result.State != "running" || result.ProviderJobID != "drama-1" {
		t.Fatalf("submit: %+v %s", result, diagnostic)
	}
	claim.attempt.ProviderJobID = result.ProviderJobID
	result, diagnostic = service.volcDramaAnalysis(ctx, endpoint, "native-key", claim, false, nil)
	if diagnostic != "" || result.State != "succeeded" || result.DurationMS != 8020 || result.archive == nil || len(calls) != 3 {
		t.Fatalf("archive: %+v %s %v", result, diagnostic, calls)
	}
	archived := readDramaTestPackage(t, result.archive)
	for name, expected := range supplied {
		if archived[name] != expected {
			t.Errorf("archive lost %s", name)
		}
	}
	if receipt := archived[dramaReceiptFilename]; len(archived) != len(supplied)+1 || strings.Contains(receipt, "sig=") ||
		!strings.Contains(receipt, "script_warnings") || !strings.Contains(receipt, "provider-script") || !strings.Contains(receipt, "poll-request") {
		t.Fatal("missing redacted parsing receipt", receipt)
	}
	linkExpired = true
	result, diagnostic = service.volcDramaAnalysis(ctx, endpoint, "native-key", claim, false, nil)
	if result.archive != nil || result.ProviderJobID != "drama-1" || diagnostic != "drama_result_expired" {
		t.Fatalf("expected an expired result on the original job: %+v %s", result, diagnostic)
	}
}

func TestDramaArchiveJSONAndUnsafeEntries(t *testing.T) {
	var compressed bytes.Buffer
	writer := gzip.NewWriter(&compressed)
	if _, err := io.WriteString(writer, `{"Scenes":[]}`); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Transport: fileTestTransport(func(req *http.Request) (*http.Response, error) {
		value := compressed.Bytes()
		if req.URL.Path == "/script.md" {
			value = []byte("# Markdown")
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(value))}, nil
	})}
	result, reason := downloadDramaArchive(context.Background(), client, "https://cdn.example.com/result.json.gz",
		"https://cdn.example.com/script.md", gin.H{"provider": "volc"})
	if reason != "" || result == nil {
		t.Fatal(reason)
	}
	if entries := readDramaTestPackage(t, result); entries["script.md"] != "# Markdown" || entries["result.json"] != `{"Scenes":[]}` {
		t.Fatal(entries)
	}
	for _, name := range []string{"../script.md", "/result.json", "faces/NUL.jpg", "faces/file.jpg:Zone.Identifier", "a/../อ"} {
		if _, ok := dramaArchivePath(name); ok {
			t.Errorf("accepted unsafe archive path %q", name)
		}
	}
}

func TestAliyunDramaAnalysisProtocol(t *testing.T) {
	const clipResult = `{"task_id":"ali-job","run_id":"ali-run","target_language":"zh-CN","storyboard":{"total_clips":1,"clips":[{"clip_idx":0,"rel":12,"time_range":[0,5],"vl_description":"画面","lines":[{"source_text":"对白","rel_start":0.3,"rel_end":1.2}]}]},"assets":{"characters":[],"visual_assets":[{"asset_id":"prop-1","states":[{"label":"旧"}]}]}}`
	var requests []string
	service := &Service{externalHTTP: &http.Client{Transport: fileTestTransport(func(req *http.Request) (*http.Response, error) {
		requests = append(requests, req.Method+" "+req.URL.Path)
		if req.Header.Get("Authorization") != "Bearer ali-key" {
			t.Fatal("missing Aliyun authentication")
		}
		status, data := http.StatusOK, ""
		switch req.URL.Path {
		case "/api/v1/short_drama/video-storyboards":
			var body map[string]string
			if err := json.NewDecoder(req.Body).Decode(&body); err != nil || body["source"] == "" || body["language"] != "zh-CN" {
				t.Fatalf("invalid Aliyun submit request: %+v", body)
			}
			status, data = http.StatusAccepted, `{"task_id":"ali-job","run_id":"ali-run"}`
		case "/api/v1/short_drama/video-storyboards/ali-job":
			data = `{"task_id":"ali-job","run_id":"ali-run","status":"completed","result_available":true}`
		case "/api/v1/short_drama/video-storyboards/ali-job/result":
			data = clipResult
		default:
			t.Fatalf("unexpected Aliyun request: %s", req.URL)
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(data))}, nil
	})}}
	claim := claimedAttempt{job: AIJob{InputDurationMS: 5000}}
	endpoint := dramaAliyunEndpoint("https://adb.example.com")
	result, diagnostic := service.aliyunDramaAnalysis(context.Background(), endpoint, "ali-key", claim, "ensure", true,
		[]gin.H{{"purpose": "source_video", "url": "https://media.example.com/source.mp4"}})
	if diagnostic != "" || result.ProviderJobID != "ali-job" || result.State != "running" {
		t.Fatalf("invalid submit: %+v %s", result, diagnostic)
	}
	claim.attempt.ProviderJobID = result.ProviderJobID
	result, diagnostic = service.aliyunDramaAnalysis(context.Background(), endpoint, "ali-key", claim, "status", false, nil)
	if diagnostic != "" || result.State != "succeeded" || result.DurationMS != 5000 || result.archive == nil || len(requests) != 3 {
		t.Fatalf("invalid result: %+v %s %v", result, diagnostic, requests)
	}
	if raw := readDramaTestPackage(t, result.archive)["result.json"]; raw != clipResult {
		t.Fatalf("Aliyun result data changed: %s", raw)
	}
}

func TestDramaAnalysisNativeRoutingAndPricing(t *testing.T) {
	service := &Service{connectionSecrets: make(connectionSecrets, 32)}
	model, ok := nativeModelRoute(aliyunDrama, ProviderModel{Capability: dramaAnalysis, Model: "video-storyboards", Version: "v1"})
	if !ok {
		t.Fatal("Aliyun model is missing from the native catalog")
	}
	provider := AIProvider{ID: newID(), Adapter: aliyunDrama, Enabled: true, Health: "configured"}
	if err := service.configureNativeProvider(&provider, AIProvider{}, providerInput{
		Endpoint: "https://adb.example.com/", Token: "api-key", Models: []ProviderModel{model.ProviderModel},
	}); err != nil {
		t.Fatal(err)
	}
	if state := service.providerRoutingState(provider); state != "ready" || provider.Endpoint != "https://adb.example.com" {
		t.Fatalf("native tenant connection not routable: %s %s", state, provider.Endpoint)
	}
	assets := []CloudAsset{{Purpose: "source_video", ContentType: "video/mp4", SHA256: strings.Repeat("a", 64)}}
	ali := standardAIInput(dramaAnalysis, json.RawMessage(`{"provider":"aliyun","callback_url":"https://temporary.example.com"}`))
	volc := standardAIInput(dramaAnalysis, json.RawMessage(`{"provider":"volc","script_format":{"example":"第一集"}}`))
	if strings.Contains(string(ali), "callback") || validateDramaAnalysisInput(ali, assets) != nil ||
		validateDramaAnalysisInput(volc, assets) != nil || !acceptsDramaAnalysis(provider, model.ProviderModel, ali, assets) ||
		acceptsDramaAnalysis(provider, model.ProviderModel, volc, assets) ||
		validateJobAssets(dramaAnalysis, assets[0].SHA256, assets) != nil || validateJobAssets(dramaAnalysis, "other-hash", assets) == nil {
		t.Fatal("unexpected accepted route, actionable input, or asset identity")
	}
	rate := int64(60000)
	budget, err := newAIBillingBudget(AIPriceVersion{Capability: dramaAnalysis, Meter: aiDurationMeter, PriceMicros: &rate},
		ProductionEpisode{DurationMS: 5420}, ali, assets)
	if err != nil || budget.Limit.DurationMS != 6420 || budget.charge(AIUsage{DurationMS: 5420}) != 325200 {
		t.Fatalf("unexpected episode duration budget: %+v %v", budget, err)
	}
}
