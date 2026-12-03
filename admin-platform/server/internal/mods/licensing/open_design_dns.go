package licensing

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"time"
)

// Some development networks synthesize addresses in this range for their local proxy.
var proxyDNSRange = netip.MustParsePrefix("198.18.0.0/15")

func openDesignPublicDNSClient() *http.Client {
	dns := &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	return resolvedConnectionClient(func(ctx context.Context, network, host string) ([]netip.Addr, error) {
		addresses, err := net.DefaultResolver.LookupNetIP(ctx, network, host)
		if err != nil || len(addresses) == 0 {
			return addresses, err
		}
		for _, address := range addresses {
			if !proxyDNSRange.Contains(address.Unmap()) {
				return addresses, nil
			}
		}
		return resolveOpenDesignPublicIP(ctx, dns, host)
	})
}

func resolveOpenDesignPublicIP(ctx context.Context, dns *http.Client, host string) ([]netip.Addr, error) {
	query := url.Values{"name": {host}, "type": {"A"}}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://dns.google/resolve?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	response, err := dns.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	var result struct {
		Status int
		Answer []struct {
			Type int
			Data string
		}
	}
	if response.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(response.Body, 16<<10)).Decode(&result) != nil || result.Status != 0 {
		return nil, errors.New("public DNS lookup failed")
	}
	var addresses []netip.Addr
	for _, record := range result.Answer {
		if record.Type != 1 {
			continue
		}
		ip, err := netip.ParseAddr(record.Data)
		if err != nil || !ip.Is4() || !publicConnectionIP(ip) {
			return nil, errors.New("public DNS returned a restricted address")
		}
		addresses = append(addresses, ip)
	}
	if len(addresses) == 0 {
		return nil, errors.New("public DNS returned no addresses")
	}
	return addresses, nil
}

func (s *Service) openDesignClient() *http.Client {
	if s.openDesignHTTP != nil {
		return s.openDesignHTTP
	}
	return s.externalHTTP
}
