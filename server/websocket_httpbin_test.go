package main

import (
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type recordedWebSocketWrite struct {
	messageType int
	data        []byte
}

func signTestControlMessage(t *testing.T, typ string, body any, nonce string) Message {
	t.Helper()

	ts := time.Now().Unix()
	signatureBase := buildMessageSignatureString(ts, nonce, typ, hashJSONHex(body))
	return Message{
		Type:  typ,
		Body:  body,
		TS:    ts,
		Nonce: nonce,
		Sign:  computeSignatureHex(signatureBase),
	}
}

func buildTestHTTPBinFrame(t *testing.T, requestID string, seq, total uint32, payload []byte) []byte {
	t.Helper()

	idBytes, err := hex.DecodeString(requestID)
	if err != nil {
		t.Fatalf("decode request id: %v", err)
	}
	if len(idBytes) != 16 {
		t.Fatalf("request id must decode to 16 bytes, got %d", len(idBytes))
	}

	frame := make([]byte, binaryHeaderSize+len(payload))
	copy(frame[:16], idBytes)
	binary.BigEndian.PutUint32(frame[16:20], seq)
	binary.BigEndian.PutUint32(frame[20:24], total)
	copy(frame[binaryHeaderSize:], payload)
	return frame
}

func setupHTTPBinProxyTestState(t *testing.T, controllerConn, deviceConn *SafeConn) {
	t.Helper()

	resetUsedNoncesForTest()

	mu.Lock()
	passhashBackup := passhash
	deviceLinksBackup := deviceLinks
	deviceLinksMapBackup := deviceLinksMap
	controllersBackup := controllers
	binaryRoutesBackup := binaryRoutes
	passhash = []byte("http-bin-test-secret")
	deviceLinks = map[string]*SafeConn{"device-http-bin": deviceConn}
	deviceLinksMap = map[*SafeConn]string{}
	controllers = map[*SafeConn]bool{}
	binaryRoutes = newBinaryRouteIndex()
	mu.Unlock()

	t.Cleanup(func() {
		mu.Lock()
		passhash = passhashBackup
		deviceLinks = deviceLinksBackup
		deviceLinksMap = deviceLinksMapBackup
		controllers = controllersBackup
		for id, route := range binaryRoutes.byRequest {
			binaryRoutes.removeLocked(id, route)
		}
		binaryRoutes = binaryRoutesBackup
		mu.Unlock()
		resetUsedNoncesForTest()
	})

	_ = controllerConn
}

func TestControlHTTPForwardsHeadersUnchanged(t *testing.T) {
	writes := make(chan recordedWebSocketWrite, 1)
	deviceConn := &SafeConn{writeMessageHook: func(messageType int, data []byte) error {
		writes <- recordedWebSocketWrite{
			messageType: messageType,
			data:        append([]byte(nil), data...),
		}
		return nil
	}}
	controllerConn := &SafeConn{}
	setupHTTPBinProxyTestState(t, controllerConn, deviceConn)

	body := map[string]any{
		"devices":   []any{"device-http-bin"},
		"requestId": "http-headers-1",
		"method":    "POST",
		"path":      "/api/webrtc/start",
		"query":     map[string]any{},
		"headers": map[string]any{
			"Content-Type":    "application/json",
			"Accept-Language": "fr-FR",
			"X-Test":          "preserved",
		},
		"body":      "e30=",
		"port":      46952,
		"timeoutMs": 45000,
	}
	msg := signTestControlMessage(t, "control/http", body, "http-headers-order-1")
	if err := handleMessage(controllerConn, msg); err != nil {
		t.Fatalf("handleMessage returned error: %v", err)
	}

	var write recordedWebSocketWrite
	select {
	case write = <-writes:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for forwarded HTTP request")
	}
	if write.messageType != websocket.TextMessage {
		t.Fatalf("forwarded request should be a text frame, got %d", write.messageType)
	}
	var forwarded Message
	if err := json.Unmarshal(write.data, &forwarded); err != nil {
		t.Fatalf("decode forwarded request: %v", err)
	}
	if forwarded.Type != "http/request" {
		t.Fatalf("unexpected forwarded request type: %s", forwarded.Type)
	}
	forwardedBody, err := decodeBodyMap(forwarded.Body)
	if err != nil {
		t.Fatalf("decode forwarded request body: %v", err)
	}
	forwardedHeaders, ok := toMapStringString(forwardedBody["headers"])
	if !ok {
		t.Fatalf("unexpected forwarded headers: %#v", forwardedBody["headers"])
	}
	if forwardedHeaders["Content-Type"] != "application/json" || forwardedHeaders["Accept-Language"] != "fr-FR" || forwardedHeaders["X-Test"] != "preserved" {
		t.Fatalf("headers were changed during forwarding: %+v", forwardedHeaders)
	}
}

func TestControlHTTPBinWithRequestBodyKeepsMetadataAheadOfChunks(t *testing.T) {
	requestID := "00112233445566778899aabbccddeeff"
	writeStarted := make(chan struct{}, 1)
	releaseWrite := make(chan struct{})
	release := sync.OnceFunc(func() { close(releaseWrite) })
	t.Cleanup(release)
	writeDone := make(chan struct{}, 4)
	var writesMu sync.Mutex
	writes := make([]recordedWebSocketWrite, 0, 2)

	deviceConn := &SafeConn{
		writeMessageHook: func(messageType int, data []byte) error {
			select {
			case writeStarted <- struct{}{}:
			default:
			}
			<-releaseWrite
			writesMu.Lock()
			writes = append(writes, recordedWebSocketWrite{
				messageType: messageType,
				data:        append([]byte(nil), data...),
			})
			writesMu.Unlock()
			writeDone <- struct{}{}
			return nil
		},
	}
	controllerConn := &SafeConn{}
	setupHTTPBinProxyTestState(t, controllerConn, deviceConn)

	body := map[string]any{
		"devices":   []any{"device-http-bin"},
		"requestId": requestID,
		"method":    "POST",
		"path":      "/api/ui-element/query",
		"query":     map[string]any{},
		"headers": map[string]any{
			"Content-Type":    "application/json",
			"Accept-Language": "pt-BR",
			"X-Test":          "preserved",
		},
		"bodySize":  17,
		"chunkSize": 65536,
		"timeoutMs": 90000,
	}
	msg := signTestControlMessage(t, "control/http-bin", body, "http-bin-order-1")

	done := make(chan error, 1)
	go func() {
		done <- handleMessage(controllerConn, msg)
	}()

	select {
	case <-writeStarted:
	case <-time.After(time.Second):
		t.Fatalf("metadata write was not started")
	}

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("handleMessage returned error: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatalf("slow device blocked the HTTP-bin handler")
	}

	bodyBytes := []byte(`{"method":"list"}`)
	handleBinaryMessage(controllerConn, buildTestHTTPBinFrame(t, requestID, 0, 2, bodyBytes[:8]))
	handleBinaryMessage(controllerConn, buildTestHTTPBinFrame(t, requestID, 1, 2, bodyBytes[8:]))
	release()

	for {
		writesMu.Lock()
		writeCount := len(writes)
		writesMu.Unlock()
		if writeCount >= 3 {
			break
		}
		select {
		case <-writeDone:
		case <-time.After(time.Second):
			t.Fatalf("timed out waiting for forwarded request body frame")
		}
	}

	writesMu.Lock()
	defer writesMu.Unlock()
	if writes[0].messageType != websocket.TextMessage {
		t.Fatalf("first write should be metadata text frame, got %d", writes[0].messageType)
	}
	var forwarded Message
	if err := json.Unmarshal(writes[0].data, &forwarded); err != nil {
		t.Fatalf("decode forwarded metadata: %v", err)
	}
	if forwarded.Type != "http/request-bin" {
		t.Fatalf("unexpected forwarded metadata type: %s", forwarded.Type)
	}
	forwardedBody, err := decodeBodyMap(forwarded.Body)
	if err != nil {
		t.Fatalf("decode forwarded metadata body: %v", err)
	}
	forwardedHeaders, ok := toMapStringString(forwardedBody["headers"])
	if !ok {
		t.Fatalf("unexpected forwarded headers: %#v", forwardedBody["headers"])
	}
	if forwardedHeaders["Content-Type"] != "application/json" || forwardedHeaders["Accept-Language"] != "pt-BR" || forwardedHeaders["X-Test"] != "preserved" {
		t.Fatalf("headers were changed during forwarding: %+v", forwardedHeaders)
	}
	for i, write := range writes[1:] {
		id, seq, total, ok := parseBinaryHeader(write.data)
		if write.messageType != websocket.BinaryMessage || !ok || id != requestID || seq != uint32(i) || total != 2 {
			t.Fatalf("request body chunk %d was reordered or changed: %+v", i, write)
		}
	}
}
