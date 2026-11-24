package licensing

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/gin-gonic/gin"
)

type modelDiscoveryInput struct {
	Adapter  string `json:"adapter"`
	Endpoint string `json:"endpoint"`
	Token    string `json:"token"`
}

type discoveredModel struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

type modelListing struct {
	Data []struct {
		ID          string `json:"id"`
		DisplayName string `json:"display_name"`
	} `json:"data"`
	Models []struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		Model       string `json:"model"`
		DisplayName string `json:"displayName"`
	} `json:"models"`
	HasMore       bool   `json:"has_more"`
	LastID        string `json:"last_id"`
	NextPageToken string `json:"nextPageToken"`
}

func modelDiscoveryRequest(ctx context.Context, base *url.URL, input modelDiscoveryInput, page string) (*http.Request, error) {
	host := strings.ToLower(strings.TrimSuffix(base.Hostname(), "."))
	path := "models"
	headers := make(http.Header)
	headers.Set("Accept", "application/json")
	headers.Set("Authorization", "Bearer "+input.Token)
	query := make(url.Values)
	switch {
	case input.Adapter == "ANTHROPIC" && host == "api.anthropic.com":
		headers.Del("Authorization")
		headers.Set("x-api-key", input.Token)
		headers.Set("anthropic-version", "2023-06-01")
		query.Set("limit", "100")
		if page != "" {
			query.Set("after_id", page)
		}
	case input.Adapter == "GEMINI" && host == "generativelanguage.googleapis.com":
		headers.Del("Authorization")
		headers.Set("x-goog-api-key", input.Token)
		query.Set("pageSize", "100")
		if page != "" {
			query.Set("pageToken", page)
		}
	case input.Adapter == "AZURE_OPENAI" && (strings.HasSuffix(host, ".openai.azure.com") || strings.HasSuffix(host, ".services.ai.azure.com")):
		headers.Del("Authorization")
		headers.Set("api-key", input.Token)
	case input.Adapter == "OLLAMA":
		path = "tags"
	}
	target := base.JoinPath(path)
	target.RawQuery = query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, err
	}
	request.Header = headers
	return request, nil
}

func readModelListing(client *http.Client, request *http.Request) (modelListing, error) {
	var listing modelListing
	reply, err := client.Do(request)
	if err != nil {
		return listing, &fault{502, "MODEL_DISCOVERY_UNAVAILABLE", "无法连接模型列表，请检查 HTTPS 节点或手动填写模型标识"}
	}
	defer reply.Body.Close()
	switch reply.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		return listing, &fault{502, "MODEL_DISCOVERY_DENIED", "服务商拒绝读取模型列表，请检查令牌或访问权限"}
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		return listing, &fault{502, "MODEL_DISCOVERY_UNSUPPORTED", "当前节点未提供可识别的模型列表，请手动填写模型标识"}
	case http.StatusTooManyRequests:
		return listing, &fault{429, "MODEL_DISCOVERY_LIMITED", "服务商模型列表访问受限，请稍后再试"}
	case http.StatusOK:
	default:
		return listing, &fault{502, "MODEL_DISCOVERY_UNAVAILABLE", "服务商模型列表请求失败，可手动填写模型标识"}
	}
	const maxBytes = 2 << 20
	raw, err := io.ReadAll(io.LimitReader(reply.Body, maxBytes+1))
	if err != nil || len(raw) > maxBytes || json.Unmarshal(raw, &listing) != nil || (listing.Data == nil && listing.Models == nil) {
		return listing, &fault{502, "MODEL_DISCOVERY_INVALID", "服务商返回的模型列表格式无法识别，可手动填写模型标识"}
	}
	return listing, nil
}

func (s *Service) discoverProviderModels(c *gin.Context) {
	var input modelDiscoveryInput
	if !body(c, &input) {
		return
	}
	base, ok := connectionURL(input.Endpoint)
	if !ok || !adapterName.MatchString(input.Adapter) || !validConnectionCredential(input.Token, 4096) {
		fail(c, bad("请填写有效的公网 HTTPS 节点、适配器标识和访问令牌"))
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	const maxModels = 500
	items := make(map[string]discoveredModel)
	add := func(id, name string) {
		id, name = strings.TrimSpace(id), strings.TrimSpace(name)
		if !boundedText(id, 80) || strings.ContainsFunc(id, unicode.IsControl) || len(items) >= maxModels {
			return
		}
		if !boundedText(name, 120) || strings.ContainsFunc(name, unicode.IsControl) {
			name = ""
		}
		items[id] = discoveredModel{ID: id, Name: name}
	}
	page := ""
	for range 5 {
		request, err := modelDiscoveryRequest(ctx, base, input, page)
		if err != nil {
			fail(c, bad("HTTPS 节点格式无效"))
			return
		}
		listing, err := readModelListing(s.externalHTTP, request)
		if err != nil {
			if page != "" && len(items) > 0 {
				break
			}
			fail(c, err)
			return
		}
		for _, entry := range listing.Data {
			add(entry.ID, entry.DisplayName)
		}
		for _, entry := range listing.Models {
			id := entry.ID
			if id == "" {
				id = entry.Model
			}
			if id == "" {
				id = entry.Name
			}
			if input.Adapter == "GEMINI" {
				id = strings.TrimPrefix(id, "models/")
			}
			add(id, entry.DisplayName)
		}
		next := ""
		host := strings.ToLower(strings.TrimSuffix(base.Hostname(), "."))
		if input.Adapter == "GEMINI" && host == "generativelanguage.googleapis.com" {
			next = listing.NextPageToken
		}
		if input.Adapter == "ANTHROPIC" && host == "api.anthropic.com" && listing.HasMore {
			next = listing.LastID
		}
		if next == page || len(next) > 2000 {
			break
		}
		page = next
		if page == "" || len(items) >= maxModels {
			break
		}
	}
	result := make([]discoveredModel, 0, len(items))
	for _, item := range items {
		result = append(result, item)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	complete(c, gin.H{"items": result, "partial": page != "" || len(result) >= maxModels}, nil)
}
