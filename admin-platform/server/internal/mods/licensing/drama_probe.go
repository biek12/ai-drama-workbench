package licensing

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"time"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/service/s3"
)

// Fragmented or unusually indexed media can require more data than a normal
// MP4/MOV header. Bound the amount the API host reads to verify billable duration.
const (
	dramaProbeWindow = 256 << 10
	dramaProbeLimit  = 16 << 20
)

type dramaProbe struct {
	store *privateAssets
	file  CloudAsset
	asked atomic.Int64
	read  atomic.Int64
}

type dramaRangeReader struct {
	probe *dramaProbe
	ctx   context.Context
	start int64
	data  []byte
}

func (r *dramaRangeReader) ReadAt(buffer []byte, offset int64) (int, error) {
	if offset < 0 || offset >= r.probe.file.SizeBytes {
		return 0, io.EOF
	}
	length := min(int64(len(buffer)), r.probe.file.SizeBytes-offset)
	if offset < r.start || offset+length > r.start+int64(len(r.data)) {
		data, err := r.probe.fetch(r.ctx, offset, max(dramaProbeWindow, length))
		if err != nil {
			return 0, err
		}
		r.start, r.data = offset, data
	}
	start := offset - r.start
	n := copy(buffer, r.data[start:start+length])
	if n != len(buffer) {
		return n, io.EOF
	}
	return n, nil
}

func (p *dramaProbe) fetch(ctx context.Context, offset, length int64) ([]byte, error) {
	length = min(length, p.file.SizeBytes-offset)
	if p.asked.Add(length) > dramaProbeLimit {
		return nil, errors.New("drama duration probe range limit exceeded")
	}
	end := offset + length - 1
	span := fmt.Sprintf("%d-%d", offset, end)
	object, err := p.store.client.GetObjectWithContext(ctx, &s3.GetObjectInput{Bucket: &p.store.bucket,
		Key: aws.String(p.file.storageKey()), VersionId: &p.file.StorageVersion, Range: aws.String("bytes=" + span)})
	if err != nil {
		return nil, err
	}
	defer object.Body.Close()
	if aws.StringValue(object.ContentRange) != fmt.Sprintf("bytes %s/%d", span, p.file.SizeBytes) ||
		aws.Int64Value(object.ContentLength) != length {
		return nil, errors.New("unexpected object storage range response")
	}
	data := make([]byte, length)
	n, err := io.ReadFull(object.Body, data)
	p.read.Add(int64(n))
	return data, err
}

func probeStoredDrama(ctx context.Context, store *privateAssets, file CloudAsset) ([]byte, int64, string) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, 0, "input_storage_unavailable"
	}
	defer listener.Close()
	probe := dramaProbe{store: store, file: file}
	// ffprobe can read and seek only within the checked, immutable object.
	// This listener exists for the subprocess lifetime and accepts no file path.
	probePath := "/" + newID()
	server := &http.Server{ReadHeaderTimeout: 3 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != probePath || req.Method != http.MethodGet && req.Method != http.MethodHead ||
			strings.Contains(req.Header.Get("Range"), ",") {
			http.NotFound(w, req)
			return
		}
		reader := &dramaRangeReader{probe: &probe, ctx: req.Context()}
		w.Header().Set("Content-Type", file.ContentType)
		http.ServeContent(w, req, "", time.Time{}, io.NewSectionReader(reader, 0, file.SizeBytes))
	})}
	go func() { _ = server.Serve(listener) }()
	command := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "http,tcp", "-f", "mov",
		"-enable_drefs", "0", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1",
		"http://"+listener.Addr().String()+probePath)
	command.Env = append(os.Environ(), "no_proxy=127.0.0.1", "NO_PROXY=127.0.0.1")
	raw, err := command.Output()
	shutdown, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	if server.Shutdown(shutdown) != nil {
		_ = server.Close()
	}
	if err != nil || probe.asked.Load() > dramaProbeLimit {
		return nil, probe.read.Load(), "input_duration_unverified"
	}
	return raw, probe.read.Load(), ""
}
