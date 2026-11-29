package licensing

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	maxDramaArchiveBytes = 1 << 30 // Bound compressed transfer and extracted content for one episode.
	maxDramaJSONBytes    = 32 << 20
	maxDramaScriptBytes  = 8 << 20
	dramaReceiptFilename = "_workbench_receipt.json"
)

func readDramaBytes(source io.Reader, limit int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(source, limit+1))
	if err != nil || int64(len(data)) > limit || len(data) == 0 {
		return nil, errors.New("invalid drama artifact length")
	}
	return data, nil
}

func readDramaJSON(source io.Reader, limit int64) ([]byte, error) {
	data, err := readDramaBytes(source, limit)
	data = bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})
	if err != nil || !json.Valid(data) || !bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) {
		return nil, errors.New("invalid drama result JSON")
	}
	return data, nil
}

func dramaDownload(ctx context.Context, client *http.Client, address string) (*http.Response, error) {
	u, err := url.Parse(address)
	if err != nil || u.User != nil || u.Fragment != "" || len(address) > 8192 {
		return nil, errors.New("invalid drama artifact URL")
	}
	location := *u
	location.RawQuery, location.ForceQuery = "", false
	if _, ok := connectionURL(location.String()); !ok {
		return nil, errors.New("invalid drama artifact origin")
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	response, err := client.Do(request)
	if err == nil && (response.StatusCode != http.StatusOK || response.ContentLength > maxDramaArchiveBytes) {
		response.Body.Close()
		return nil, errors.New("drama artifact is unavailable")
	}
	return response, err
}

func downloadDramaArchive(ctx context.Context, client *http.Client, address, markdown string, receipt any) (*os.File, string) {
	response, err := dramaDownload(ctx, client, address)
	if err != nil {
		return nil, "artifact_transfer_failed"
	}
	defer response.Body.Close()
	limited := &io.LimitedReader{R: response.Body, N: maxDramaArchiveBytes + 1}
	reader := bufio.NewReader(limited)
	var unpacked io.Reader = reader
	if header, _ := reader.Peek(2); bytes.Equal(header, []byte{0x1f, 0x8b}) {
		compressed, err := gzip.NewReader(reader)
		if err != nil {
			return nil, "artifact_validation_failed"
		}
		defer compressed.Close()
		unpacked = compressed
	}
	expanded := &io.LimitedReader{R: unpacked, N: maxDramaArchiveBytes + 1}
	input := bufio.NewReader(expanded)
	probe, _ := input.Peek(512)
	var archive *tar.Reader
	var structured, script []byte
	if bytes.HasPrefix(bytes.TrimSpace(bytes.TrimPrefix(probe, []byte{0xef, 0xbb, 0xbf})), []byte("{")) {
		structured, err = readDramaJSON(input, maxDramaJSONBytes)
		if err != nil {
			return nil, "artifact_validation_failed"
		}
		if markdown != "" {
			scriptReply, err := dramaDownload(ctx, client, markdown)
			if err != nil {
				return nil, "artifact_transfer_failed"
			}
			defer scriptReply.Body.Close()
			script, err = readDramaBytes(scriptReply.Body, maxDramaScriptBytes)
			if err != nil {
				return nil, "artifact_transfer_failed"
			}
		}
	} else {
		archive = tar.NewReader(input)
	}
	file, err := stageDramaArchive(receipt, archive, structured, script)
	if err != nil {
		return nil, "artifact_transfer_failed"
	}
	// Consume gzip's trailer so transfer truncation and CRC failures are observable.
	if _, err = io.Copy(io.Discard, input); err != nil || expanded.N <= 0 || limited.N <= 0 {
		file.Close()
		os.Remove(file.Name())
		return nil, "artifact_transfer_failed"
	}
	return file, ""
}

// Archive entries are assigned fresh permissions. Links, special files and names
// that could alias or escape a Windows directory are rejected before staging.
func dramaArchivePath(name string) (string, bool) {
	name = strings.TrimPrefix(strings.TrimSuffix(name, "/"), "./")
	if name == "" || len(name) > 480 || path.Clean(name) != name {
		return "", false
	}
	for _, component := range strings.Split(name, "/") {
		if component == "" || component == "." || component == ".." || strings.HasSuffix(component, ".") ||
			strings.HasSuffix(component, " ") || strings.ContainsAny(component, "\\:*?\"<>|") ||
			strings.ContainsFunc(component, unicode.IsControl) {
			return "", false
		}
		device, _, _ := strings.Cut(component, ".")
		device = strings.ToUpper(strings.TrimSpace(device))
		switch device {
		case "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$":
			return "", false
		}
		if len(device) > 3 && (strings.HasPrefix(device, "COM") || strings.HasPrefix(device, "LPT")) &&
			utf8.RuneCountInString(device[3:]) == 1 && strings.Contains("0123456789¹²³", device[3:]) {
			return "", false
		}
	}
	return name, true
}

func stageDramaArchive(receipt any, source *tar.Reader, structured, script []byte) (_ *os.File, err error) {
	metadata, err := json.Marshal(receipt)
	if err != nil {
		return nil, err
	}
	file, err := os.CreateTemp("", "workbench-drama-result-*")
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			file.Close()
			os.Remove(file.Name())
		}
	}()
	compressed, err := gzip.NewWriterLevel(file, gzip.BestSpeed)
	if err != nil {
		return nil, err
	}
	writer := tar.NewWriter(compressed)
	write := func(name string, data []byte) error {
		if err := writer.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: int64(len(data))}); err != nil {
			return err
		}
		_, err := writer.Write(data)
		return err
	}
	if err = write(dramaReceiptFilename, metadata); err != nil {
		return nil, err
	}
	if source != nil {
		seen := map[string]bool{dramaReceiptFilename: true}
		for {
			header, readErr := source.Next()
			if errors.Is(readErr, io.EOF) {
				break
			}
			if readErr != nil {
				return nil, readErr
			}
			if header.Typeflag == tar.TypeDir {
				continue
			}
			name, ok := dramaArchivePath(header.Name)
			key := strings.ToLower(name)
			if !ok || seen[key] || len(seen) >= 20000 || header.Size < 0 || header.Size > maxDramaArchiveBytes ||
				header.Typeflag != tar.TypeReg && header.Typeflag != tar.TypeRegA {
				return nil, errors.New("invalid drama archive entry")
			}
			seen[key] = true
			switch name {
			case "result.json":
				structured, err = readDramaJSON(source, maxDramaJSONBytes)
			case "script.md":
				script, err = readDramaBytes(source, maxDramaScriptBytes)
			default:
				err = writer.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: header.Size})
				if err == nil {
					_, err = io.CopyN(writer, source, header.Size)
				}
			}
			if err != nil {
				return nil, err
			}
		}
	}
	if len(structured) == 0 {
		return nil, errors.New("missing structured drama result")
	}
	if err = write("result.json", structured); err != nil {
		return nil, err
	}
	if len(script) != 0 {
		if err = write("script.md", script); err != nil {
			return nil, err
		}
	}
	if err = writer.Close(); err != nil {
		return nil, err
	}
	if err = compressed.Close(); err != nil {
		return nil, err
	}
	_, err = file.Seek(0, io.SeekStart)
	return file, err
}
