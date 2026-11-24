package licensing

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestVolcBillingReadsBalanceAndProductPages(t *testing.T) {
	const month = "2026-11"
	key := volcBillingCredentials{"fixture-ak", "fixture-sk"}
	s := &Service{billingHTTP: &http.Client{Transport: fileTestTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host != "open.volcengineapi.com" || req.URL.Query().Get("Version") != "2022-01-01" ||
			!strings.Contains(req.Header.Get("Authorization"), "/cn-north-1/billing/request") {
			t.Error("billing request used the wrong endpoint or signature scope")
		}
		var body string
		switch req.URL.Query().Get("Action") {
		case "QueryBalanceAcct":
			if req.Method != http.MethodGet {
				t.Error("balance lookup should use GET")
			}
			body = `{"Result":{"AccountID":2100012345,"AvailableBalance":"-1.025","CashBalance":"2.50"}}`
		case "ListBillOverviewByProd":
			var input struct{ BillPeriod, NextToken string }
			if req.Method != http.MethodPost || json.NewDecoder(req.Body).Decode(&input) != nil || input.BillPeriod != month {
				t.Error("product overview did not request the correct bill period")
			}
			if input.NextToken == "" {
				body = `{"Result":{"List":[{"Product":"ark","ProductZh":"火山方舟","PayableAmount":"6.100005","Currency":"CNY"}],"Total":3,"NextToken":"more"}}`
			} else if input.NextToken == "more" {
				body = `{"Result":{"List":[{"Product":"ark","ProductZh":"火山方舟","PayableAmount":"-0.10"},{"Product":"speech","PayableAmount":"0.1","Currency":"USD","SettlePayableAmount":"0.2","CurrencySettlement":"CNY"}],"Total":3}}`
			} else {
				t.Error("unrecognized bill page cursor")
			}
		default:
			t.Error("unexpected billing API action")
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	balance, err := s.volcAccountBalance(context.Background(), key)
	if err != nil || balance.AccountID != "2100012345" || balance.AvailableMicros != -1025000 || balance.CashMicros != 2500000 {
		t.Fatalf("wrong account balance: %+v %v", balance, err)
	}
	bill, err := s.volcMonthlyBill(context.Background(), key, month)
	if err != nil || bill.PayableMicros != 6200005 || len(bill.Products) != 2 || bill.Products[0].PayableMicros != 6000005 {
		t.Fatalf("wrong month-end total: %+v %v", bill, err)
	}
}

func TestTariffHistoryIsNotActualEvidence(t *testing.T) {
	cost, margin := int64(20000), int64(50000)
	legacy := AIJob{CostMicros: &cost, MarginMicros: &margin, CostSource: "tariff"}
	view := legacy.withCostEvidence()
	if view.UsageCostMicros == nil || *view.UsageCostMicros != cost ||
		view.CostMicros != nil || view.MarginMicros != nil || view.CostSource != "" {
		t.Fatalf("historical tariff was not separated from actual costs: %+v", view)
	}
	legacy.CostSource = "receipt"
	if view := legacy.withCostEvidence(); view.CostMicros == nil || *view.CostMicros != cost || view.MarginMicros == nil {
		t.Fatalf("valid receipt was not preserved: %+v", view)
	}
}
