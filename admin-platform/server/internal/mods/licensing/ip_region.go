package licensing

import (
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/lionsoul2014/ip2region/binding/golang/xdb"
)

type ipRegions struct {
	ipv4 *xdb.Searcher
	ipv6 *xdb.Searcher
}

func (s *Service) LoadIPRegions(directory string) error {
	if directory == "" {
		directory = filepath.Join("data", "ip2region")
		if _, err := os.Stat(directory); errors.Is(err, os.ErrNotExist) {
			return nil
		}
	}
	for _, item := range []struct {
		name    string
		version *xdb.Version
		target  **xdb.Searcher
	}{
		{"ip2region_v4.xdb", xdb.IPv4, &s.ipRegions.ipv4},
		{"ip2region_v6.xdb", xdb.IPv6, &s.ipRegions.ipv6},
	} {
		path := filepath.Join(directory, item.name)
		if err := xdb.VerifyFromFile(path); err != nil {
			return fmt.Errorf("verify IP region database %s: %w", item.name, err)
		}
		content, err := xdb.LoadContentFromFile(path)
		if err != nil {
			return fmt.Errorf("load IP region database %s: %w", item.name, err)
		}
		searcher, err := xdb.NewWithBuffer(item.version, content)
		if err != nil {
			return fmt.Errorf("open IP region database %s: %w", item.name, err)
		}
		*item.target = searcher
	}
	return nil
}

var carrierNAT = netip.MustParsePrefix("100.64.0.0/10")

func (r ipRegions) describe(value string) string {
	ip, err := netip.ParseAddr(value)
	if err != nil {
		return ""
	}
	ip = ip.Unmap()
	switch {
	case ip.IsLoopback():
		return "本机回环"
	case ip.IsPrivate() || carrierNAT.Contains(ip):
		return "内网地址"
	case !ip.IsGlobalUnicast():
		return "非公网地址"
	}
	searcher := r.ipv6
	if ip.Is4() {
		searcher = r.ipv4
	}
	if searcher == nil {
		return "地区库未配置"
	}
	region, err := searcher.Search(ip.AsSlice())
	if err != nil {
		return "暂时无法识别"
	}
	parts := strings.SplitN(region, "|", 4)
	var names []string
	for _, part := range parts[:min(len(parts), 3)] {
		name := strings.TrimSpace(part)
		if name != "" && name != "0" && !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return "地区未知"
	}
	return strings.Join(names, " · ")
}
