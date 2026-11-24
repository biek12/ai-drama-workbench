package licensing

import (
	"context"
	"os"
	"testing"
	"time"
)

func TestOfficialTariffUsesRegularArkRates(t *testing.T) {
	page := `|模型名称|条件|输入|音频|缓存存储<br>元/M token/小时|缓存命中|缓存音频|输出|
		|---|---|---|---|---|---|---|---|
		|doubao\-seed\-2.1\-lite|输入长度 [0, 1024]|0.80|12|0.017|0.16|2.4|2.70|

		|模型名称|条件|输入|音频|缓存命中|缓存音频|输出|
		|---|---|---|---|---|---|---|
		|doubao\-seed\-2.1\-lite|输入长度 [0, 1024]|1.60|24|0.32|4.8|5.40|`
	rows := officialPriceRows(page)
	price, ok := arkTariff(arkLiteModel, "doubao-seed-2.1-lite").parse(rows, arkPriceURL, time.Now())
	if !ok || price.RateMicros != 800 || price.OutputRateMicros != 2700 || price.CachedRateMicros != 160 {
		t.Fatalf("wrong tariff: %+v", price)
	}
	usage := AIUsage{InputTokens: 10000, CachedInputTokens: 5000, OutputTokens: 100}
	if cost := price.compute(usage); cost != 5070 {
		t.Fatalf("wrong cache-adjusted cost: %d", cost)
	}
}

func TestOfficialDurationTariffAndStaleness(t *testing.T) {
	s := &Service{}
	model := ProviderModel{Capability: "erase", Model: "standard", Version: "v1"}
	provider := AIProvider{Adapter: volcEngine, Models: []ProviderModel{model}, ExplicitModels: true,
		ModelCosts: []AIModelCost{{ProviderModel: model, Meter: aiDurationMeter, RateMicros: 1}}}
	next := initialOfficialTariffs()
	key := officialTariffKey{volcMediaKit, "standard"}
	rate := next[key]
	rate.CheckedAt = time.Now()
	next[key] = rate
	s.officialRates.Store(&next)
	cost, ok := s.modelCost(provider, model)
	budget := AIBillingBudget{Meter: aiDurationMeter, PriceMicros: 6500, Limit: AIUsage{DurationMS: 90001}}
	if !ok || cost.compute(budget.Limit) != 600007 || budget.admits(cost) {
		t.Fatalf("wrong exact duration cost or unsafe routing: %+v", cost)
	}
	budget.PriceMicros = 7000
	if !budget.admits(cost) {
		t.Fatal("profitable duration tariff was rejected")
	}
	stale := initialOfficialTariffs()
	rate.CheckedAt = time.Now().Add(-officialPriceMaxAge - time.Hour)
	stale[key] = rate
	s.officialRates.Store(&stale)
	if _, ok := s.modelCost(provider, model); ok {
		t.Fatal("expired official tariff fell back to an old manual rate")
	}
}

func TestOfficialTariffPublicPages(t *testing.T) {
	if os.Getenv("GINADMIN_TEST_PUBLIC_AI_PRICES") != "1" {
		t.Skip("public price pages require internet access")
	}
	client := fixedVolcClient()
	t.Cleanup(client.CloseIdleConnections)
	for _, source := range officialTariffSources {
		t.Run(source.url, func(t *testing.T) {
			t.Parallel()
			rows, err := readOfficialPricePage(context.Background(), client, source.url)
			if err != nil {
				t.Fatal(err)
			}
			for _, rule := range source.rules {
				rate, ok := rule.parse(rows, source.url, time.Now())
				if !ok {
					t.Errorf("missing model tariff: %+v", rule.key)
				} else {
					t.Logf("%s: %d/%d/%d (%s %s)", rule.key.model, rate.RateMicros, rate.OutputRateMicros, rate.CachedRateMicros, rate.Meter, rate.RateUnit)
				}
			}
		})
	}
}
