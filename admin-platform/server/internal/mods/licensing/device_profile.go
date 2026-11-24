package licensing

import (
	"encoding/json"
	"net/netip"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var deviceCodePattern = regexp.MustCompile(`^MB-[0-9A-F]{6}(-[0-9A-F]{6}){3}$`)

type deviceProfile struct {
	Code       string         `json:"device_code"`
	Source     string         `json:"code_source"`
	BoardMaker string         `json:"board_manufacturer"`
	BoardModel string         `json:"board_model"`
	BoardVer   string         `json:"board_version"`
	System     *systemProfile `json:"system"`
}

type systemProfile struct {
	CPU               string   `json:"cpu_model"`
	LogicalProcessors int      `json:"logical_processors"`
	Memory            int64    `json:"memory_bytes"`
	GPU               []string `json:"gpu_models"`
	GPUHardwareOnly   bool     `json:"gpu_hardware_only"`
	OS                string   `json:"os_version"`
	OSSummary         string   `json:"os_summary,omitempty"`
	Architecture      string   `json:"architecture"`
}

func (p *deviceProfile) validate() error {
	if p == nil {
		return nil
	}
	if !deviceCodePattern.MatchString(p.Code) {
		return bad("设备码格式无效")
	}
	switch p.Source {
	case "board_serial", "system_uuid", "board_model":
	default:
		return bad("设备码来源无效")
	}
	fields := []*string{&p.BoardMaker, &p.BoardModel, &p.BoardVer}
	if hw := p.System; hw != nil {
		if hw.LogicalProcessors < 0 || hw.LogicalProcessors > 16384 || hw.Memory < 0 || hw.Memory > 1<<53 || len(hw.GPU) > 8 {
			return bad("系统信息超出范围")
		}
		fields = append(fields, &hw.CPU, &hw.OS, &hw.OSSummary, &hw.Architecture)
		if !hw.GPUHardwareOnly {
			hw.GPU = nil
		}
		for i := range hw.GPU {
			fields = append(fields, &hw.GPU[i])
		}
	}
	for _, field := range fields {
		*field = strings.TrimSpace(*field)
		if utf8.RuneCountInString(*field) > 120 || strings.IndexFunc(*field, unicode.IsControl) >= 0 {
			return bad("设备信息格式无效")
		}
	}
	if p.System != nil && utf8.RuneCountInString(p.System.OSSummary) > 80 {
		return bad("设备摘要过长")
	}
	return nil
}

func recordDeviceVerification(c *gin.Context, tx *gorm.DB, device *LicenseDevice, now time.Time, profile *deviceProfile) error {
	device.LastVerified = now
	updates := map[string]any{"last_verified": now}
	if ip, err := netip.ParseAddr(c.ClientIP()); err == nil {
		device.LastIP = ip.Unmap().WithZone("").String()
		updates["last_ip"] = device.LastIP
	}
	if profile != nil {
		device.DeviceCode, device.CodeSource = profile.Code, profile.Source
		device.BoardMaker, device.BoardModel, device.BoardVersion = profile.BoardMaker, profile.BoardModel, profile.BoardVer
		updates["device_code"], updates["code_source"] = device.DeviceCode, device.CodeSource
		updates["board_maker"], updates["board_model"], updates["board_version"] = device.BoardMaker, device.BoardModel, device.BoardVersion
		if profile.System != nil {
			encoded, err := json.Marshal(profile.System)
			if err != nil {
				return err
			}
			updates["system_info"] = encoded
			if summary := profile.System.OSSummary; summary != "" {
				device.Summary = summary
				updates["summary"] = summary
			}
		}
	}
	return tx.Model(device).Updates(updates).Error
}

func (s *Service) deviceDetails(device LicenseDevice) any {
	var system *systemProfile
	if len(device.SystemInfo) > 0 {
		_ = json.Unmarshal(device.SystemInfo, &system)
		if system != nil && !system.GPUHardwareOnly {
			system.GPU = nil
		}
	}
	return struct {
		deviceView
		Hardware gin.H          `json:"hardware"`
		LastIP   string         `json:"last_ip"`
		IPRegion string         `json:"ip_region"`
		System   *systemProfile `json:"system,omitempty"`
	}{
		deviceView: viewDevice(device, ""),
		Hardware: gin.H{
			"code_source": device.CodeSource, "board_manufacturer": device.BoardMaker,
			"board_model": device.BoardModel, "board_version": device.BoardVersion,
		},
		LastIP: device.LastIP, IPRegion: s.ipRegions.describe(device.LastIP), System: system,
	}
}
