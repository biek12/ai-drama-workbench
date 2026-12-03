package licensing

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.uber.org/zap"
)

const (
	arkPriceURL     = "https://docs.volcengine.com/docs/ark/model-pricing?lang=zh&redirect=1"
	mediaPriceURL   = "https://docs.volcengine.com/docs/intelligent-processing/video-tool-billing?lang=zh"
	voicePriceURL   = "https://docs.volcengine.com/docs/doubao-voice/billing-instructions?lang=zh"
	drawingPriceURL = "https://docs.volcengine.com/docs/intelligent-vision-services/uni-versal30-text-to-image?lang=zh"
	editingPriceURL = "https://docs.volcengine.com/docs/intelligent-vision-services/graphics30-instruction-editing-seededit30?lang=zh"
	effectsPriceURL = "https://docs.volcengine.com/docs/large-model-of-image-generation/image-effects-1?lang=zh"
	arkProModel     = "doubao-seed-2-1-pro-260915"

	officialPriceMaxAge  = 24 * time.Hour
	officialPriceMaxPage = 1 << 20
)

type officialTariffKey struct {
	adapter string
	model   string
}

type officialTariff struct {
	AIModelCost
	CheckedAt time.Time `json:"checked_at"`
}

type officialTariffs map[officialTariffKey]officialTariff

type tariffRule struct {
	key   officialTariffKey
	meter string
	unit  string
	match func([][]string) (string, string, string)
}

type tariffSource struct {
	url   string
	rules []tariffRule
}

var officialTariffSources = []tariffSource{
	{arkPriceURL, []tariffRule{
		arkTariff(arkLiteModel, "doubao-seed-2.1-lite"),
		arkTariff(arkProModel, "doubao-seed-2.1-pro"),
		{officialTariffKey{volcArkImages, arkSeedreamModel}, aiRequestMeter, "", func(rows [][]string) (string, string, string) {
			for _, row := range rows {
				if len(row) == 3 && row[0] == "doubao-seedream-4-0" && row[1] == "免费" {
					return row[2], "", ""
				}
			}
			return "", "", ""
		}},
		{officialTariffKey{volcArkImages, arkSeedream55}, aiRequestMeter, "", func(rows [][]string) (string, string, string) {
			for _, row := range rows {
				if len(row) == 3 && row[0] == "doubao-seedream-5-5" {
					if price := seedream55FirstTier.FindStringSubmatch(strings.ReplaceAll(row[2], " ", "")); price != nil {
						return price[1], row[1], ""
					}
				}
			}
			return "", "", ""
		}},
	}},
	{mediaPriceURL, []tariffRule{
		mediaEraseTariff("standard", "标准版"),
		mediaEraseTariff("refined", "精细化版"),
		{officialTariffKey{volcMediaKit, "asr-subtitles"}, aiDurationMeter, "minute", func(rows [][]string) (string, string, string) {
			for _, row := range rows {
				if len(row) != 2 || row[0] != "计费公式" {
					continue
				}
				if match := mediaASRFormula.FindStringSubmatch(strings.ReplaceAll(row[1], " ", "")); match != nil {
					return match[1], "", ""
				}
			}
			return "", "", ""
		}},
		{officialTariffKey{volcMediaKit, "drama-script"}, aiDurationMeter, "minute", func(rows [][]string) (string, string, string) {
			for _, row := range rows {
				if len(row) == 2 && row[0] == "计费公式" {
					if match := mediaDramaFormula.FindStringSubmatch(strings.ReplaceAll(row[1], " ", "")); match != nil {
						return match[1], "", ""
					}
				}
			}
			return "", "", ""
		}},
	}},
	{voicePriceURL, []tariffRule{
		voiceTariff("volc.seedasr.auc", "豆包录音文件识别模型2.0"),
		voiceTariff("volc.bigasr.auc", "大模型录音文件识别（标准版）"),
	}},
	{drawingPriceURL, []tariffRule{visualTariff(volcTextToImage, "智能绘图（文生图）")}},
	{editingPriceURL, []tariffRule{visualTariff(volcImageToImage, "智能绘图（图生图）")}},
	{effectsPriceURL, []tariffRule{visualTariff(volcImageEffects, "智能绘图（图像特效）")}},
}

// These rates were independently verified against the public tariff pages. The
// bundled snapshot is only usable within the same freshness window as a refresh.
func initialOfficialTariffs() officialTariffs {
	at := time.Date(2026, time.November, 23, 3, 13, 0, 0, time.UTC)
	return officialTariffs{
		{volcArkResponses, arkLiteModel}:  {AIModelCost{Meter: aiTokenMeter, RateMicros: 800, OutputRateMicros: 2700, CachedRateMicros: 160, SourceURL: arkPriceURL}, at},
		{volcArkResponses, arkProModel}:   {AIModelCost{Meter: aiTokenMeter, RateMicros: 6000, OutputRateMicros: 30000, CachedRateMicros: 1200, SourceURL: arkPriceURL}, at},
		{volcArkImages, arkSeedreamModel}: {AIModelCost{Meter: aiRequestMeter, RateMicros: 200000, SourceURL: arkPriceURL}, time.Date(2026, time.December, 3, 0, 0, 0, 0, time.UTC)},
		{volcArkImages, arkSeedream55}:    {AIModelCost{Meter: aiRequestMeter, RateMicros: 130000, InputImageRateMicros: 50000, SourceURL: arkPriceURL}, time.Date(2026, time.December, 3, 0, 0, 0, 0, time.UTC)},
		{volcMediaKit, "standard"}:        {AIModelCost{Meter: aiDurationMeter, RateMicros: 400000, RateUnit: "minute", SourceURL: mediaPriceURL}, at},
		{volcMediaKit, "refined"}:         {AIModelCost{Meter: aiDurationMeter, RateMicros: 1000000, RateUnit: "minute", SourceURL: mediaPriceURL}, at},
		{volcMediaKit, "asr-subtitles"}:   {AIModelCost{Meter: aiDurationMeter, RateMicros: 30000, RateUnit: "minute", SourceURL: mediaPriceURL}, at},
		{volcMediaKit, "drama-script"}:    {AIModelCost{Meter: aiDurationMeter, RateMicros: 3000000, RateUnit: "minute", SourceURL: mediaPriceURL}, time.Date(2026, time.November, 29, 0, 0, 0, 0, time.UTC)},
		{volcASR, "volc.seedasr.auc"}:     {AIModelCost{Meter: aiDurationMeter, RateMicros: 800000, RateUnit: "hour", SourceURL: voicePriceURL}, at},
		{volcASR, "volc.bigasr.auc"}:      {AIModelCost{Meter: aiDurationMeter, RateMicros: 2300000, RateUnit: "hour", SourceURL: voicePriceURL}, at},
		{volcVisual, volcTextToImage}:     {AIModelCost{Meter: aiRequestMeter, RateMicros: 200000, SourceURL: drawingPriceURL}, at},
		{volcVisual, volcImageToImage}:    {AIModelCost{Meter: aiRequestMeter, RateMicros: 200000, SourceURL: editingPriceURL}, at},
		{volcVisual, volcImageEffects}:    {AIModelCost{Meter: aiRequestMeter, RateMicros: 300000, SourceURL: effectsPriceURL}, at},
	}
}

func arkTariff(model, label string) tariffRule {
	return tariffRule{officialTariffKey{volcArkResponses, model}, aiTokenMeter, "", func(rows [][]string) (string, string, string) {
		// The regular online table has a cache storage column. The fast, flex
		// and batch tables list the same models with different rates.
		for i, row := range rows {
			if len(row) != 8 || row[0] != "模型名称" || !strings.Contains(row[4], "缓存存储") {
				continue
			}
			for _, price := range rows[i+1:] {
				if len(price) != 8 || price[0] == "模型名称" {
					break
				}
				if price[0] == label && price[1] == "输入长度 [0, 1024]" {
					return price[2], price[7], price[5]
				}
			}
		}
		return "", "", ""
	}}
}

func mediaEraseTariff(model, label string) tariffRule {
	return tariffRule{officialTariffKey{volcMediaKit, model}, aiDurationMeter, "minute", func(rows [][]string) (string, string, string) {
		for i, row := range rows {
			if len(row) != 3 || row[0] != "工具版本" || row[2] != "换算后单价（元/分钟）" {
				continue
			}
			for _, price := range rows[i+1:] {
				if len(price) != 3 || price[0] == "工具版本" {
					break
				}
				if price[0] == label {
					return price[2], "", ""
				}
			}
		}
		return "", "", ""
	}}
}

var mediaASRFormula = regexp.MustCompile(`^语音转字幕费用=输入文件时长（分钟）×([0-9.]+)元/分钟$`)
var mediaDramaFormula = regexp.MustCompile(`^剧本还原费用=输入视频时长（分钟）×([0-9.]+)元/分钟$`)

func voiceTariff(model, label string) tariffRule {
	return tariffRule{officialTariffKey{volcASR, model}, aiDurationMeter, "hour", func(rows [][]string) (string, string, string) {
		for _, row := range rows {
			if len(row) == 3 && row[0] == label && row[1] == "推理服务-API调用" {
				if rate, ok := strings.CutSuffix(strings.ReplaceAll(row[2], " ", ""), "元/小时"); ok {
					return rate, "", ""
				}
			}
		}
		return "", "", ""
	}}
}

func visualTariff(model, label string) tariffRule {
	return tariffRule{officialTariffKey{volcVisual, model}, aiRequestMeter, "", func(rows [][]string) (string, string, string) {
		for _, row := range rows {
			if len(row) == 3 && row[0] == label && row[1] == "按调用次数扣费" {
				return row[2], "", ""
			}
		}
		return "", "", ""
	}}
}

var officialCellText = strings.NewReplacer(`\-`, "-", "<br>", " ", "\u200b", "")

func officialPriceRows(page string) [][]string {
	var rows [][]string
	for line := range strings.SplitSeq(page, "\n") {
		line = strings.TrimSpace(line)
		if len(line) < 2 || line[0] != '|' || line[len(line)-1] != '|' {
			continue
		}
		cells := strings.Split(line[1:len(line)-1], "|")
		if strings.Trim(strings.TrimSpace(cells[0]), "-:") == "" && strings.TrimSpace(cells[0]) != "" {
			continue
		}
		for i, cell := range cells {
			cell = officialCellText.Replace(strings.TrimSpace(cell))
			cells[i] = strings.Join(strings.Fields(strings.Trim(cell, "*")), " ")
		}
		rows = append(rows, cells)
	}
	return rows
}

var officialDecimal = regexp.MustCompile(`^[0-9]{1,4}(?:\.[0-9]{1,6})?$`)
var seedream55FirstTier = regexp.MustCompile(`P≤2\.61M[：:]([0-9]+(?:\.[0-9]{1,6})?)(?:\*|$)`)

func parseOfficialRate(raw string, scale int64) (int64, bool) {
	if !officialDecimal.MatchString(raw) {
		return 0, false
	}
	whole, fraction, _ := strings.Cut(raw, ".")
	integer, _ := strconv.ParseInt(whole, 10, 64)
	decimal, _ := strconv.ParseInt(fraction+strings.Repeat("0", 6-len(fraction)), 10, 64)
	scaled := integer*1000000 + decimal
	rate := (scaled*scale + 999999) / 1000000
	return rate, rate > 0 && rate <= aiMaxRate
}

func (r tariffRule) parse(rows [][]string, url string, checked time.Time) (officialTariff, bool) {
	raw, rawOutput, rawCached := r.match(rows)
	scale := int64(1000000)
	var output, cached, inputImage int64
	if r.meter == aiTokenMeter {
		scale = 1000 // The page lists CNY per million tokens. We store micros per thousand.
		var outputOK, cachedOK bool
		output, outputOK = parseOfficialRate(rawOutput, scale)
		cached, cachedOK = parseOfficialRate(rawCached, scale)
		if !outputOK || !cachedOK {
			return officialTariff{}, false
		}
	}
	if r.key == (officialTariffKey{volcArkImages, arkSeedream55}) {
		if rawOutput != "免费" {
			var ok bool
			inputImage, ok = parseOfficialRate(rawOutput, scale)
			if !ok {
				return officialTariff{}, false
			}
		}
	}
	rate, ok := parseOfficialRate(raw, scale)
	if !ok || cached > rate {
		return officialTariff{}, false
	}
	return officialTariff{AIModelCost{Meter: r.meter, RateMicros: rate, OutputRateMicros: output,
		CachedRateMicros: cached, InputImageRateMicros: inputImage, RateUnit: r.unit, SourceURL: url}, checked}, true
}

func readOfficialPricePage(ctx context.Context, client *http.Client, url string) ([][]string, error) {
	// The official Markdown mirror exposes the same price tables without the
	// doc center's JavaScript or variable server-side rendering.
	path, _, _ := strings.Cut(strings.TrimPrefix(url, "https://docs.volcengine.com/docs/"), "?")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://docs.volcengine.com/docs/zh/"+path+".md", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "text/markdown")
	response, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unexpected pricing status %d", response.StatusCode)
	}
	page, err := io.ReadAll(io.LimitReader(response.Body, officialPriceMaxPage+1))
	if err != nil {
		return nil, err
	}
	if len(page) > officialPriceMaxPage {
		return nil, fmt.Errorf("pricing page exceeds %d bytes", officialPriceMaxPage)
	}
	rows := officialPriceRows(string(page))
	if len(rows) == 0 {
		return nil, fmt.Errorf("no tariff table in official Markdown")
	}
	return rows, nil
}

func (s *Service) refreshOfficialTariffs(ctx context.Context, client *http.Client) {
	next := make(officialTariffs)
	for key, rate := range *s.officialRates.Load() {
		next[key] = rate
	}
	var workers sync.WaitGroup
	var nextLock sync.Mutex
	for _, source := range officialTariffSources {
		workers.Go(func() {
			rows, err := readOfficialPricePage(ctx, client, source.url)
			if err != nil {
				zap.L().Warn("Official AI pricing refresh failed", zap.String("url", source.url), zap.Error(err))
				return
			}
			checked := time.Now().UTC()
			for _, rule := range source.rules {
				rate, ok := rule.parse(rows, source.url, checked)
				if !ok {
					zap.L().Warn("Official AI tariff could not be verified", zap.String("url", source.url), zap.String("model", rule.key.model))
				}
				nextLock.Lock()
				// An available document with a missing or changed row needs
				// verification before the route can run again.
				next[rule.key] = rate
				nextLock.Unlock()
			}
		})
	}
	workers.Wait()
	s.officialRates.Store(&next)
	now := time.Now()
	verified := 0
	for _, rate := range next {
		if !rate.CheckedAt.IsZero() && now.Sub(rate.CheckedAt) < officialPriceMaxAge {
			verified++
		}
	}
	zap.L().Info("Official AI tariff refresh completed", zap.Int("verified", verified), zap.Int("models", len(next)))
}

func (s *Service) runOfficialTariffs(ctx context.Context) {
	client := fixedVolcClient()
	s.refreshOfficialTariffs(ctx, client)
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.refreshOfficialTariffs(ctx, client)
		}
	}
}

func fixedVolcClient() *http.Client {
	// Only code-defined Volcengine HTTPS origins are contacted; no provider configuration or
	// request input can supply a destination, and redirects are not followed.
	return &http.Client{Timeout: 12 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func (s *Service) officialModelTariff(option nativeModelOption) (officialTariff, bool, bool) {
	rate, ok := (*s.officialRates.Load())[officialTariffKey{option.ExecutionAdapter, option.Model}]
	if !ok || time.Since(rate.CheckedAt) >= officialPriceMaxAge {
		return officialTariff{}, ok, false
	}
	rate.ProviderModel = option.ProviderModel.identity()
	return rate, true, true
}

func (s *Service) modelCost(provider AIProvider, candidate ProviderModel) (AIModelCost, bool) {
	var saved AIModelCost
	for _, cost := range provider.ModelCosts {
		if cost.ProviderModel.identity() == candidate.identity() {
			saved = cost
			break
		}
	}
	if option, ok := nativeModelRoute(provider.Adapter, candidate); ok {
		rate, covered, fresh := s.officialModelTariff(option)
		if covered {
			rate.BlockedReason = saved.BlockedReason
			return rate.AIModelCost, fresh
		}
	}
	return saved, saved.Meter != ""
}
