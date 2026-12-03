package licensing

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestOpenDesignPublicDNSRejectsRestrictedAddresses(t *testing.T) {
	for _, test := range []struct {
		name, response, want string
	}{
		{"public target", `{"Status":0,"Answer":[{"type":5,"data":"edge.example.com."},{"type":1,"data":"104.21.45.58"}]}`, "104.21.45.58"},
		{"mixed private result", `{"Status":0,"Answer":[{"type":1,"data":"104.21.45.58"},{"type":1,"data":"10.0.0.1"}]}`, ""},
		{"proxy synthetic result", `{"Status":0,"Answer":[{"type":1,"data":"198.18.0.96"}]}`, ""},
		{"no records", `{"Status":0}`, ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			client := &http.Client{Transport: fileTestTransport(func(request *http.Request) (*http.Response, error) {
				if request.Method != http.MethodGet || request.URL.Host != "dns.google" || request.URL.Query().Get("name") != "vendor.example.com" {
					t.Fatalf("unexpected resolver request: %s %s", request.Method, request.URL)
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(test.response))}, nil
			})}
			ips, err := resolveOpenDesignPublicIP(context.Background(), client, "vendor.example.com")
			if test.want == "" {
				if err == nil || len(ips) != 0 {
					t.Fatalf("unexpected addresses: %v, error: %v", ips, err)
				}
			} else if err != nil || len(ips) != 1 || ips[0].String() != test.want {
				t.Fatalf("got %v, error %v, want %s", ips, err, test.want)
			}
		})
	}
}
