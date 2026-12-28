package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

func TestLease(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("requires ffmpeg")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	p := &producer{ctx: ctx, cancel: cancel, ready: make(chan struct{})}
	p.video, _ = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: videoFmtp}, "video", "camera")
	p.audio, _ = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "audio", "camera")
	producers["camera.demo"] = p
	go func() {
		p.status = p.ingest([]string{"-re", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=20[out0];sine=frequency=450:sample_rate=48000[out1]"})
		close(p.ready)
	}()
	se := webrtc.SettingEngine{}
	se.SetLite(true)
	se.SetIncludeLoopbackCandidate(true)
	s := httptest.NewServer(&service{api: webrtc.NewAPI(webrtc.WithSettingEngine(se)), digest: fmt.Sprintf("%x", sha256.Sum256([]byte("test"))), slots: make(chan struct{}, 2)})
	defer s.Close()
	defer cancel()
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	got := make(chan string, 2)
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for range 30 {
			if _, _, err := track.ReadRTP(); err != nil {
				return
			}
		}
		got <- track.Codec().MimeType
	})
	for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeAudio, webrtc.RTPCodecTypeVideo} {
		if _, err = pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
			t.Fatal(err)
		}
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(map[string]string{"camera": "camera.demo", "sdp": offer.SDP})
	req, _ := http.NewRequestWithContext(ctx, "POST", s.URL+"/watch", bytes.NewReader(raw))
	req.Header.Set("Authorization", "test")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatal(resp.Status)
	}
	var answer struct{ SDP string }
	if err = json.NewDecoder(resp.Body).Decode(&answer); err != nil {
		t.Fatal(err)
	}
	if err = pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer.SDP}); err != nil {
		t.Fatal(err)
	}
	tracks := ""
	for range 2 {
		select {
		case kind := <-got:
			tracks += strings.ToLower(kind) + " "
		case <-ctx.Done():
			t.Fatalf("timeout %s, %v", tracks, pc.ConnectionState())
		}
	}
	if !strings.Contains(tracks, "audio/opus") || !strings.Contains(tracks, "video/h264") {
		t.Fatalf("tracks %s", tracks)
	}
	t.Log(tracks)
	resp.Body.Close()
	select {
	case <-p.ctx.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("producer not released")
	}
}
func TestAuth(t *testing.T) {
	s := &service{digest: "wrong"}
	for _, path := range []string{"/cameras", "/watch"} {
		w := httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		body, _ := io.ReadAll(w.Result().Body)
		if w.Code != 401 || len(body) != 0 {
			t.Fatal("unauthorized")
		}
	}
}
