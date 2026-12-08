package main

import (
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestGetDeviceLifeLimitUsesPingTimeoutConfig(t *testing.T) {
	backup := serverConfig
	defer func() {
		serverConfig = backup
	}()

	serverConfig.PingTimeout = 7
	if got := getDeviceLifeLimit(); got != 7 {
		t.Fatalf("expected life limit 7, got %d", got)
	}
}

func TestGetDeviceLifeLimitFallsBackToDefaultConfig(t *testing.T) {
	backup := serverConfig
	defer func() {
		serverConfig = backup
	}()

	serverConfig.PingTimeout = 0
	want := DefaultConfig.PingTimeout
	if want <= 0 {
		want = DefaultDeviceLife
	}

	if got := getDeviceLifeLimit(); got != want {
		t.Fatalf("expected fallback life limit %d, got %d", want, got)
	}
}

func TestWebSocketActivityRetainsPingRoundTimeout(t *testing.T) {
	configBackup := serverConfig
	t.Cleanup(func() { serverConfig = configBackup })
	serverConfig.PingTimeout = 2
	ping := make(chan struct{}, 4)
	conn := &SafeConn{writeMessageHook: func(kind int, _ []byte) error {
		if kind == websocket.PingMessage {
			ping <- struct{}{}
		}
		return nil
	}}
	const udid = "activity-test"
	setupSnapshotBatchDeviceState(t, map[string]*SafeConn{udid: conn}, nil, map[*SafeConn]string{conn: udid})
	noteDeviceActivity(conn)
	for range 2 {
		sendPingToAllDevices()
		waitForWebSocketSignal(t, ping)
	}

	// The read loop must be able to record activity while the hub lock is held.
	refreshed := make(chan struct{})
	mu.Lock()
	go func() {
		noteDeviceActivity(conn)
		close(refreshed)
	}()
	select {
	case <-refreshed:
		mu.Unlock()
	case <-time.After(time.Second):
		mu.Unlock()
		t.Fatal("recording inbound activity blocked on the hub lock")
	}
	for range 2 {
		sendPingToAllDevices()
		waitForWebSocketSignal(t, ping)
	}
	sendPingToAllDevices()
	waitForWebSocketCondition(t, func() bool {
		_, connected := getDeviceUDIDByConn(conn)
		return !connected
	})
}
