// Receive the same private WebRTC lease as the player. Only H.264 goes to FFmpeg.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media/h264writer"
)

const relay = "qc-camera-rtc:9081"

// The relay advertises its public address for browsers. Here the peer is on
// the same Docker network. Use only its private UDP socket, never public ICE.
func localAnswer(sdp string, ip net.IP) (string, error) {
	if ip.To4() == nil || !ip.IsPrivate() {
		return "", errors.New("private relay required")
	}
	var lines []string
	found := false
	for _, line := range strings.Split(sdp, "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.HasPrefix(line, "a=candidate:") {
			f := strings.Fields(line)
			if len(f) < 8 || !strings.EqualFold(f[2], "udp") || f[5] != "8556" || f[7] != "host" {
				continue
			}
			f[4] = ip.String()
			line = strings.Join(f, " ")
			found = true
		}
		if line != "" {
			lines = append(lines, line)
		}
	}
	if !found {
		return "", errors.New("missing video relay")
	}
	return strings.Join(lines, "\r\n") + "\r\n", nil
}

func receive(id, auth string) error {
	if (id != "camera.gitter" && id != "camera.bear") || !strings.HasPrefix(auth, "Bearer ") {
		return errors.New("invalid request")
	}
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	timeout := time.AfterFunc(45*time.Second, stop)
	defer timeout.Stop()
	addr, err := net.ResolveTCPAddr("tcp4", relay)
	if err != nil || !addr.IP.IsPrivate() {
		return errors.New("missing relay")
	}
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return err
	}
	defer pc.Close()
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		if s == webrtc.PeerConnectionStateFailed || s == webrtc.PeerConnectionStateDisconnected {
			stop()
		}
	})
	pc.OnTrack(func(t *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		defer stop()
		writer := h264writer.NewWith(os.Stdout)
		for {
			packet, _, err := t.ReadRTP()
			if err != nil {
				return
			}
			if t.Kind() == webrtc.RTPCodecTypeVideo {
				if !strings.EqualFold(t.Codec().MimeType, webrtc.MimeTypeH264) || writer.WriteRTP(packet) != nil {
					return
				}
				timeout.Stop()
			}
		}
	})
	for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeVideo, webrtc.RTPCodecTypeAudio} {
		if _, err = pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
			return err
		}
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		return err
	}
	if err = pc.SetLocalDescription(offer); err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]string{"camera": id, "sdp": offer.SDP})
	req, err := http.NewRequestWithContext(ctx, "POST", "http://"+addr.String()+"/watch", strings.NewReader(string(body)))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	// One request, no proxy, redirects or credential-bearing URLs.
	resp, err := (&http.Transport{}).RoundTrip(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var answer webrtc.SessionDescription
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 70000)).Decode(&answer) != nil || answer.Type != webrtc.SDPTypeAnswer {
		return errors.New("camera unavailable")
	}
	answer.SDP, err = localAnswer(answer.SDP, addr.IP)
	if err != nil {
		return err
	}
	if err = pc.SetRemoteDescription(answer); err != nil {
		return err
	}
	_, err = io.Copy(io.Discard, resp.Body)
	return err
}

func main() {
	auth, err := io.ReadAll(io.LimitReader(os.Stdin, 2048))
	if err != nil || len(os.Args) != 2 || receive(os.Args[1], string(auth)) != nil {
		os.Exit(1)
	}
}
