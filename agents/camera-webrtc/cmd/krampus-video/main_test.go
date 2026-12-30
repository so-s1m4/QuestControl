package main

import (
	"net"
	"strings"
	"testing"
)

func TestPrivateMediaOnly(t *testing.T) {
	const udp = "a=candidate:1 1 udp 100 203.0.113.1 8556 typ host\r\n"
	const tcp = "a=candidate:2 1 tcp 100 203.0.113.1 8556 typ host tcptype passive\r\n"
	local := net.ParseIP("172.22.0.4")
	got, err := localAnswer("v=0\r\n"+udp+tcp, local)
	if err != nil || got != "v=0\r\n"+strings.Replace(udp, "203.0.113.1", "172.22.0.4", 1) {
		t.Fatal(got, err)
	}
	for _, bad := range []string{tcp, strings.Replace(udp, "8556", "5555", 1), "a=candidate:bad"} {
		if _, err := localAnswer(bad, local); err == nil {
			t.Fatal("unexpected candidate accepted")
		}
	}
	if _, err := localAnswer(udp, net.ParseIP("203.0.113.1")); err == nil {
		t.Fatal("public relay")
	}
	if err := receive("camera.other", "Bearer test"); err == nil {
		t.Fatal("other camera")
	}
}
