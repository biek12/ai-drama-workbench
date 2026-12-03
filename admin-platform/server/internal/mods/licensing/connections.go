package licensing

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

func validConnectionCredential(value string, limit int) bool {
	if value == "" || len(value) > limit {
		return false
	}
	for _, c := range value {
		if c < 33 || c > 126 {
			return false
		}
	}
	return true
}

func connectionURL(value string) (*url.URL, bool) {
	u, err := url.Parse(strings.TrimSpace(value))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" || len(u.String()) > 500 {
		return nil, false
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if ip, err := netip.ParseAddr(host); err == nil {
		return u, publicConnectionIP(ip)
	}
	if !strings.Contains(host, ".") || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".local") {
		return nil, false
	}
	return u, true
}

var restrictedConnectionNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"), netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("64:ff9b::/96"), netip.MustParsePrefix("64:ff9b:1::/48"), netip.MustParsePrefix("2002::/16"),
}

func publicConnectionIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if ip.Zone() != "" || !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return false
	}
	for _, network := range restrictedConnectionNetworks {
		if network.Contains(ip) {
			return false
		}
	}
	return true
}

func externalConnectionClient() *http.Client {
	return resolvedConnectionClient(net.DefaultResolver.LookupNetIP)
}

func resolvedConnectionClient(resolve func(context.Context, string, string) ([]netip.Addr, error)) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialTLSContext = nil
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		addresses, err := resolve(ctx, "ip", host)
		if err != nil {
			return nil, err
		}
		for _, ip := range addresses {
			if !publicConnectionIP(ip) {
				return nil, errors.New("connection resolves to a restricted network")
			}
		}
		dialer := net.Dialer{Timeout: 4 * time.Second}
		for _, ip := range addresses {
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				return conn, nil
			}
		}
		return nil, errors.New("cannot connect to endpoint")
	}
	return &http.Client{Transport: transport, Timeout: 8 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

type connectionSecrets []byte

func (secret connectionSecrets) cipher() (cipher.AEAD, error) {
	block, err := aes.NewCipher(secret)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (secret connectionSecrets) sealConnection(scope, id string, input any) ([]byte, error) {
	aead, err := secret.cipher()
	if err != nil {
		return nil, err
	}
	clear, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	return aead.Seal(nil, nil, clear, []byte(scope+":"+id)), nil
}

func (secret connectionSecrets) openConnection(scope, id string, stored []byte, output any) error {
	aead, err := secret.cipher()
	if err != nil {
		return err
	}
	clear, err := aead.Open(nil, nil, stored, []byte(scope+":"+id))
	if err != nil {
		return err
	}
	return json.Unmarshal(clear, output)
}
