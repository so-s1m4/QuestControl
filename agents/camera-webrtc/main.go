package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

var cameraID = regexp.MustCompile(`^camera\.[a-z0-9_]{1,180}$`)

type service struct {
	api    *webrtc.API
	slots  chan struct{}
	digest string
}

func main() {
	ip := os.Getenv("PUBLIC_IP")
	key, err := os.ReadFile("/run/relay.sha256")
	if err != nil || len(strings.TrimSpace(string(key))) != 64 || net.ParseIP(ip).To4() == nil {
		log.Fatal("invalid configuration")
	}
	udp, err := net.ListenPacket("udp4", ":8556")
	if err != nil {
		log.Fatal(err)
	}
	tcp, err := net.Listen("tcp4", ":8556")
	if err != nil {
		log.Fatal(err)
	}
	se := webrtc.SettingEngine{}
	se.SetLite(true)
	se.SetNAT1To1IPs([]string{ip}, webrtc.ICECandidateTypeHost)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4, webrtc.NetworkTypeTCP4})
	se.SetICEUDPMux(ice.NewUDPMuxDefault(ice.UDPMuxParams{UDPConn: udp}))
	se.SetICETCPMux(ice.NewTCPMuxDefault(ice.TCPMuxParams{Listener: tcp, WriteBufferSize: 2 << 20, FirstStunBindTimeout: 5 * time.Second}))
	s := &service{api: webrtc.NewAPI(webrtc.WithSettingEngine(se)), slots: make(chan struct{}, 32), digest: strings.TrimSpace(string(key))}
	server := &http.Server{Addr: ":9081", Handler: s, ReadTimeout: 8 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8192}
	log.Fatal(server.ListenAndServe())
}
func (s *service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte(r.Header.Get("Authorization"))))
	if subtle.ConstantTimeCompare([]byte(hash), []byte(s.digest)) != 1 {
		w.WriteHeader(401)
		return
	}
	if r.Method == "GET" && r.URL.Path == "/cameras" {
		var items []camera
		if fromHA(r.Context(), "GET", "/cameras", &items) != 200 {
			w.WriteHeader(502)
			return
		}
		_ = json.NewEncoder(w).Encode(items)
		return
	}
	if r.Method != "POST" || r.URL.Path != "/watch" {
		w.WriteHeader(404)
		return
	}
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	default:
		w.WriteHeader(429)
		return
	}
	var input struct{ Camera, SDP string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768)).Decode(&input) != nil || !cameraID.MatchString(input.Camera) || len(input.SDP) > 24000 {
		w.WriteHeader(400)
		return
	}
	pc, err := s.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer pc.Close()
	// ICE-lite is passive. Never send ICE checks to addresses supplied by a caller.
	var lines []string
	for _, l := range strings.Split(input.SDP, "\n") {
		l = strings.TrimSuffix(l, "\r")
		if strings.HasPrefix(l, "a=candidate:") || l == "a=end-of-candidates" || l == "" {
			continue
		}
		lines = append(lines, l)
	}
	if pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: strings.Join(lines, "\r\n") + "\r\n"}) != nil {
		w.WriteHeader(400)
		return
	}
	ts := pc.GetTransceivers()
	if len(ts) != 2 || ts[0].Kind() == ts[1].Kind() {
		w.WriteHeader(400)
		return
	}
	for _, tr := range ts {
		if tr.Direction() != webrtc.RTPTransceiverDirectionSendonly {
			w.WriteHeader(400)
			return
		}
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateDisconnected, webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			cancel()
		}
	})
	p, release := acquire(input.Camera)
	defer release()
	for _, t := range []*webrtc.TrackLocalStaticRTP{p.video, p.audio} {
		sender, err := pc.AddTrack(t)
		if err != nil {
			w.WriteHeader(400)
			return
		}
		go func() { _, _ = io.Copy(io.Discard, rtcpReader{sender}) }()
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		w.WriteHeader(400)
		return
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if pc.SetLocalDescription(answer) != nil {
		w.WriteHeader(400)
		return
	}
	select {
	case <-gathered:
	case <-time.After(5 * time.Second):
		w.WriteHeader(502)
		return
	case <-ctx.Done():
		return
	}
	answerSDP := pc.LocalDescription().SDP
	if strings.Count(answerSDP, "a=sendonly") != 2 || !strings.Contains(answerSDP, "a=candidate:") {
		w.WriteHeader(400)
		return
	}
	select {
	case <-p.ready:
	case <-ctx.Done():
		return
	}
	if p.status != 200 {
		w.WriteHeader(p.status)
		return
	}
	// The private HTTP connection is the lease. Closing it destroys the peer.
	id := make([]byte, 16)
	rand.Read(id)
	if json.NewEncoder(w).Encode(map[string]string{"type": "answer", "sdp": answerSDP, "session": hex.EncodeToString(id)}) != nil {
		return
	}
	w.(http.Flusher).Flush()
	deadline := time.NewTimer(25 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-p.ctx.Done():
			return
		case <-ctx.Done():
			return
		case <-deadline.C:
			if pc.ConnectionState() != webrtc.PeerConnectionStateConnected {
				return
			}
		case <-tick.C:
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(4 * time.Second))
			if _, err := io.WriteString(w, "\n"); err != nil {
				return
			}
			if http.NewResponseController(w).Flush() != nil {
				return
			}
			_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
		}
	}
}

type rtcpReader struct{ *webrtc.RTPSender }

func (r rtcpReader) Read(b []byte) (int, error) { n, _, err := r.RTPSender.Read(b); return n, err }
