package licensing

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type volcBillingCredentials struct {
	AccessKey string `json:"access_key"`
	SecretKey string `json:"secret_key"`
}

func volcBillingSupported(adapter string) bool {
	return unifiedVolcProvider(adapter) || adapter == volcASR || adapter == volcVisual
}

func (s *Service) setVolcBillingCredentials(provider *AIProvider, accessKey, secretKey string) error {
	accessKey, secretKey = strings.TrimSpace(accessKey), strings.TrimSpace(secretKey)
	if !validConnectionCredential(accessKey, 180) || strings.ContainsAny(accessKey, "/,=") ||
		!validConnectionCredential(secretKey, 1024) {
		return bad("请填写有效的费用中心 Access Key ID 和 Secret Access Key")
	}
	credentials, err := s.readNativeCredentials(*provider)
	if err != nil {
		return bad("无法读取供应商连接，请先检查原有推理凭证")
	}
	credentials.Billing = &volcBillingCredentials{AccessKey: accessKey, SecretKey: secretKey}
	provider.SealedToken, err = s.sealConnection("ai-provider-native", provider.ID, credentials)
	return err
}

type volcAccountBalance struct {
	AccountID       string `json:"account_id"`
	AvailableMicros int64  `json:"available_micros"`
	CashMicros      int64  `json:"cash_micros"`
}

type volcProductBill struct {
	Product       string `json:"product"`
	Name          string `json:"name"`
	PayableMicros int64  `json:"payable_micros"`
}

type volcBillOverview struct {
	Period        string            `json:"period"`
	PayableMicros int64             `json:"payable_micros"`
	Products      []volcProductBill `json:"products"`
}

type providerFinanceView struct {
	Configured   bool                `json:"configured"`
	Balance      *volcAccountBalance `json:"balance,omitempty"`
	BalanceError string              `json:"balance_error,omitempty"`
	Bill         *volcBillOverview   `json:"bill,omitempty"`
	BillError    string              `json:"bill_error,omitempty"`
	CheckedAt    *time.Time          `json:"checked_at,omitempty"`
}

var (
	volcBillMoney          = regexp.MustCompile(`^-?[0-9]{1,10}(?:\.[0-9]{1,6})?$`)
	errVolcBillingResponse = errors.New("billing_invalid_response")
)

func volcBillMicros(amount string) (int64, error) {
	if !volcBillMoney.MatchString(amount) {
		return 0, errVolcBillingResponse
	}
	unsigned, negative := strings.CutPrefix(amount, "-")
	whole, fraction, _ := strings.Cut(unsigned, ".")
	units, _ := strconv.ParseInt(whole, 10, 64)
	micros, _ := strconv.ParseInt(fraction+strings.Repeat("0", 6-len(fraction)), 10, 64)
	result := units*1000000 + micros
	if negative {
		result = -result
	}
	return result, nil
}

func (s *Service) volcBillingCall(ctx context.Context, credential volcBillingCredentials, action string, input any, result any) error {
	endpoint := url.URL{Scheme: "https", Host: "open.volcengineapi.com", Path: "/"}
	endpoint.RawQuery = url.Values{"Action": {action}, "Version": {"2022-01-01"}}.Encode()
	method := http.MethodGet
	var payload []byte
	if input != nil {
		var err error
		payload, err = json.Marshal(input)
		if err != nil {
			return errVolcBillingResponse
		}
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), bytes.NewReader(payload))
	if err != nil {
		return errVolcBillingResponse
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	signVolcOpenAPI(req, payload, credential.AccessKey, credential.SecretKey, "cn-north-1", "billing", time.Now())
	response, err := s.billingHTTP.Do(req)
	if err != nil {
		return errors.New("billing_unavailable")
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		return errors.New("billing_access_denied")
	}
	if response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500 {
		return errors.New("billing_unavailable")
	}
	var reply struct {
		ResponseMetadata struct {
			Error *struct{ Code string }
		}
		Result json.RawMessage
	}
	const maxBillResponse = 2 << 20
	body, err := io.ReadAll(io.LimitReader(response.Body, maxBillResponse+1))
	if err != nil || len(body) > maxBillResponse || json.Unmarshal(body, &reply) != nil {
		return errVolcBillingResponse
	}
	if failure := reply.ResponseMetadata.Error; failure != nil {
		code := strings.ToLower(failure.Code)
		for _, marker := range []string{"accessdenied", "unauthorized", "authorization", "signature", "accesskey", "permission", "forbidden"} {
			if strings.Contains(code, marker) {
				return errors.New("billing_access_denied")
			}
		}
		return errors.New("billing_unavailable")
	}
	if response.StatusCode != http.StatusOK || len(reply.Result) == 0 || string(reply.Result) == "null" ||
		json.Unmarshal(reply.Result, result) != nil {
		return errVolcBillingResponse
	}
	return nil
}

func (s *Service) volcAccountBalance(ctx context.Context, credential volcBillingCredentials) (*volcAccountBalance, error) {
	var result struct {
		AccountID        json.Number
		AvailableBalance string
		CashBalance      string
	}
	if err := s.volcBillingCall(ctx, credential, "QueryBalanceAcct", nil, &result); err != nil {
		return nil, err
	}
	available, err := volcBillMicros(result.AvailableBalance)
	cash, cashErr := volcBillMicros(result.CashBalance)
	accountID, accountErr := result.AccountID.Int64()
	if err != nil || cashErr != nil || accountErr != nil || accountID <= 0 {
		return nil, errVolcBillingResponse
	}
	return &volcAccountBalance{AccountID: result.AccountID.String(), AvailableMicros: available, CashMicros: cash}, nil
}

func (s *Service) volcMonthlyBill(ctx context.Context, credential volcBillingCredentials, period string) (*volcBillOverview, error) {
	bill := &volcBillOverview{Period: period, Products: []volcProductBill{}}
	products := map[string]int{}
	pageSize := 300
	nextToken := ""
	usedTokens := map[string]bool{}
	processed := 0
	for range 30 {
		input := struct {
			BillPeriod         string
			BillCategoryParent []string
			MaxResults         int
			NextToken          string `json:",omitempty"`
		}{period, []string{"consume", "refund"}, pageSize, nextToken}
		var result struct {
			List *[]struct {
				Product, ProductZh, PayableAmount, Currency string
				SettlePayableAmount, CurrencySettlement     string
			}
			Total     int
			NextToken string
		}
		if err := s.volcBillingCall(ctx, credential, "ListBillOverviewByProd", input, &result); err != nil {
			return nil, err
		}
		if result.List == nil || len(*result.List) > pageSize {
			return nil, errVolcBillingResponse
		}
		processed += len(*result.List)
		for _, row := range *result.List {
			value, currency := row.PayableAmount, row.Currency
			if row.CurrencySettlement == aiCurrency && row.SettlePayableAmount != "" {
				value, currency = row.SettlePayableAmount, row.CurrencySettlement
			}
			// The domestic billing endpoint's documented response also permits
			// omitting the currency. Explicit non-CNY amounts are rejected.
			amount, err := volcBillMicros(value)
			if err != nil || currency != "" && currency != aiCurrency ||
				currency == "" && row.CurrencySettlement != "" && row.CurrencySettlement != aiCurrency || row.Product == "" ||
				amount > 0 && bill.PayableMicros > math.MaxInt64-amount ||
				amount < 0 && bill.PayableMicros < math.MinInt64-amount {
				return nil, errVolcBillingResponse
			}
			bill.PayableMicros += amount
			if at, exists := products[row.Product]; exists {
				product := &bill.Products[at]
				if amount > 0 && product.PayableMicros > math.MaxInt64-amount ||
					amount < 0 && product.PayableMicros < math.MinInt64-amount {
					return nil, errVolcBillingResponse
				}
				product.PayableMicros += amount
			} else {
				products[row.Product] = len(bill.Products)
				bill.Products = append(bill.Products, volcProductBill{Product: row.Product, Name: row.ProductZh, PayableMicros: amount})
			}
		}
		if result.NextToken == "" {
			if result.Total > processed {
				return nil, errVolcBillingResponse
			}
			return bill, nil
		}
		if usedTokens[result.NextToken] {
			return nil, errVolcBillingResponse
		}
		nextToken = result.NextToken
		usedTokens[nextToken] = true
		select {
		case <-ctx.Done():
			return nil, errors.New("billing_unavailable")
		case <-time.After(250 * time.Millisecond):
		}
	}
	return nil, errVolcBillingResponse
}

func (s *Service) readProviderFinance(c *gin.Context, provider AIProvider) {
	if !volcBillingSupported(provider.Adapter) {
		complete(c, nil, bad("此供应商暂未接入账户查询"))
		return
	}
	now := time.Now().In(time.FixedZone("UTC+08", 8*3600))
	monthStart := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
	period := c.DefaultQuery("period", now.Format("2006-01"))
	if date, err := time.Parse("2006-01", period); err != nil ||
		period != date.Format("2006-01") || period > now.Format("2006-01") || period < monthStart.AddDate(0, -23, 0).Format("2006-01") {
		complete(c, nil, bad("请选择近 24 个月内的账期"))
		return
	}
	var view providerFinanceView
	credentials, err := s.readNativeCredentials(provider)
	if err != nil || credentials.Billing == nil {
		complete(c, view, nil)
		return
	}
	view.Configured = true
	ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
	defer cancel()
	var queries sync.WaitGroup
	queries.Go(func() {
		var err error
		view.Balance, err = s.volcAccountBalance(ctx, *credentials.Billing)
		if err != nil {
			view.BalanceError = err.Error()
		}
	})
	queries.Go(func() {
		var err error
		view.Bill, err = s.volcMonthlyBill(ctx, *credentials.Billing, period)
		if err != nil {
			view.BillError = err.Error()
		}
	})
	queries.Wait()
	checked := time.Now().UTC()
	view.CheckedAt = &checked
	complete(c, view, nil)
}
