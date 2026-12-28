package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/webrtc/v4"
)

var sourceClient = &http.Client{Timeout: 14 * time.Second, Transport: &http.Transport{
	DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", "/bridge/bridge.sock")
	},
}}

type camera struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Available bool   `json:"available"`
}

func fromHA(ctx context.Context, method, path string, dest any) int {
	req, err := http.NewRequestWithContext(ctx, method, "http://ha"+path, nil)
	if err != nil {
		return 502
	}
	resp, err := sourceClient.Do(req)
	if err != nil {
		return 502
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return resp.StatusCode
	}
	if json.NewDecoder(resp.Body).Decode(dest) != nil {
		return 502
	}
	return 200
}

// One producer per camera. Multiple peer connections subscribe to the same RTP tracks.
type producer struct {
	video, audio *webrtc.TrackLocalStaticRTP
	ctx          context.Context
	cancel       context.CancelFunc
	users        int
	ready        chan struct{}
	status       int
}

var producers = map[string]*producer{}
var mu sync.Mutex

func acquire(id string) (*producer, func()) {
	mu.Lock()
	defer mu.Unlock()
	p := producers[id]
	if p == nil || p.ctx.Err() != nil {
		ctx, cancel := context.WithCancel(context.Background())
		p = &producer{ctx: ctx, cancel: cancel, ready: make(chan struct{})}
		p.video, _ = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: videoFmtp}, "video", "camera")
		p.audio, _ = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "audio", "camera")
		producers[id] = p
		go func() {
			p.status = p.start(id)
			close(p.ready)
			if p.status != 200 {
				p.cancel()
			}
		}()
	}
	p.users++
	return p, func() {
		mu.Lock()
		defer mu.Unlock()
		p.users--
		if p.users == 0 {
			if producers[id] == p {
				delete(producers, id)
			}
			p.cancel()
		}
	}
}
func (p *producer) start(id string) int {
	var source struct{ URL string }
	status := fromHA(p.ctx, "POST", "/source/"+id, &source)
	if status != 200 {
		return status
	}
	u, err := url.Parse(source.URL)
	if err != nil || (u.Scheme != "rtsp" && u.Scheme != "rtsps") || u.Hostname() == "" {
		return 502
	}
	return p.ingest([]string{"-rtsp_transport", "tcp", "-timeout", "10000000", "-i", source.URL})
}

const videoFmtp = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"

func (p *producer) ingest(input []string) int {
	// Never publish the local RTP receivers. RTCP is disabled on this loopback hop.
	first := make(chan string, 2)
	args := append([]string{"-nostdin", "-hide_banner", "-loglevel", "error", "-fflags", "+genpts", "-analyzeduration", "2000000", "-probesize", "1500000"}, input...)
	var last [2]atomic.Int64
	for i, track := range []*webrtc.TrackLocalStaticRTP{p.video, p.audio} {
		conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
		if err != nil {
			return 502
		}
		go func() { <-p.ctx.Done(); conn.Close() }()
		go forward(conn, track, &last[i], first)
		if i == 0 {
			args = append(args, "-map", "0:v:0", "-an", "-vf", "scale=w='min(iw,960)':h='min(ih,720)':force_original_aspect_ratio=decrease:force_divisible_by=2", "-c:v", "libx264", "-profile:v", "baseline", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-tune", "zerolatency", "-threads", "2", "-fpsmax", "25", "-g", "24", "-x264-params", "repeat-headers=1", "-maxrate", "1800k", "-bufsize", "900k")
		} else {
			args = append(args, "-map", "0:a:0", "-vn", "-c:a", "libopus", "-ar", "48000", "-ac", "1", "-b:a", "48k", "-application", "lowdelay")
		}
		args = append(args, "-f", "rtp", "-rtpflags", "skip_rtcp", "-flush_packets", "1", fmt.Sprintf("rtp://%s?pkt_size=1150", conn.LocalAddr()))
	}
	// Do not log FFmpeg command lines or errors containing ephemeral camera URLs.
	cmd := exec.CommandContext(p.ctx, "ffmpeg", args...)
	if cmd.Start() != nil {
		return 502
	}
	go func() { _ = cmd.Wait(); p.cancel() }()
	timeout := time.NewTimer(18 * time.Second)
	defer timeout.Stop()
	for range 2 {
		select {
		case <-first:
		case <-timeout.C:
			return 502
		case <-p.ctx.Done():
			return 502
		}
	}
	go func() {
		ticker := time.NewTicker(4 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-p.ctx.Done():
				return
			case now := <-ticker.C:
				for i := range last {
					if now.Unix()-last[i].Load() > 15 {
						p.cancel()
						return
					}
				}
			}
		}
	}()
	return 200
}

func forward(conn *net.UDPConn, track *webrtc.TrackLocalStaticRTP, last *atomic.Int64, first chan<- string) {
	buf := make([]byte, 2048)
	for {
		n, err := conn.Read(buf)
		if err != nil {
			if !errors.Is(err, net.ErrClosed) {
				conn.Close()
			}
			return
		}
		if n < 12 {
			continue
		}
		if last.Swap(time.Now().Unix()) == 0 {
			first <- track.ID()
		}
		_, _ = track.Write(buf[:n])
	}
}
