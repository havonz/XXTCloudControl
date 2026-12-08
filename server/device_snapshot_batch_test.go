package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func setupSnapshotBatchDeviceState(t *testing.T, links map[string]*SafeConn, table map[string]interface{}, linkMap map[*SafeConn]string) {
	t.Helper()

	mu.Lock()
	linksBackup := deviceLinks
	tableBackup := deviceTable
	linkMapBackup := deviceLinksMap
	deviceLinks = links
	deviceTable = table
	deviceLinksMap = linkMap
	mu.Unlock()

	t.Cleanup(func() {
		mu.Lock()
		deviceLinks = linksBackup
		deviceTable = tableBackup
		deviceLinksMap = linkMapBackup
		mu.Unlock()
	})
}

func resetInternalHTTPBinState(t *testing.T) {
	t.Helper()

	internalHTTPBinMu.Lock()
	requestsBackup := internalHTTPBinRequests
	requestsByConnBackup := internalHTTPBinRequestsByConn

	internalHTTPBinRequests = make(map[string]*internalHTTPBinRequestState)
	internalHTTPBinRequestsByConn = make(map[*SafeConn]map[string]*internalHTTPBinRequestState)

	internalHTTPBinMu.Unlock()

	t.Cleanup(func() {
		internalHTTPBinMu.Lock()
		internalHTTPBinRequests = requestsBackup
		internalHTTPBinRequestsByConn = requestsByConnBackup

		internalHTTPBinMu.Unlock()
	})
}

func TestSnapshotSaveBatchHandlerWritesScreenshotAndSanitizesPath(t *testing.T) {
	gin.SetMode(gin.TestMode)
	dataDir := setupFileHandlersTestDataDir(t)
	if err := os.WriteFile(filepath.Join(dataDir, ".snapshot-staging"), nil, 0o600); err != nil {
		t.Fatal(err)
	}

	conn := &SafeConn{}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{"device-1": conn},
		map[string]interface{}{
			"device-1": map[string]interface{}{
				"system": map[string]interface{}{
					"name": "Alpha/Beta:One",
					"ip":   "10.0.0.1:46952",
				},
			},
		},
		map[*SafeConn]string{},
	)

	originalCapture := captureDeviceScreenshot
	captureDeviceScreenshot = func(_ context.Context, _ *SafeConn, udid, requestLanguage string, file *os.File) error {
		if udid != "device-1" {
			return fmt.Errorf("unexpected udid: %s", udid)
		}
		if requestLanguage != "" {
			return fmt.Errorf("unexpected request language: %s", requestLanguage)
		}
		_, err := file.WriteString("png-data")
		return err
	}
	t.Cleanup(func() {
		captureDeviceScreenshot = originalCapture
	})

	w := performJSONHandlerRequest(t, http.MethodPost, "/api/devices/snapshot-save-batch", map[string]any{
		"deviceIds": []string{"device-1"},
	}, snapshotSaveBatchHandler)
	if w.Code != http.StatusOK {
		t.Fatalf("unexpected status: %d body=%s", w.Code, w.Body.String())
	}

	var resp struct {
		OK      bool                      `json:"ok"`
		Results []snapshotSaveBatchResult `json:"results"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !resp.OK || len(resp.Results) != 1 {
		t.Fatalf("unexpected response: %+v", resp)
	}
	if !resp.Results[0].OK {
		t.Fatalf("expected success result, got %+v", resp.Results[0])
	}
	expectedPrefix := "files/snapshots/Alpha_Beta_One-10.0.0.1_46952/"
	if !strings.HasPrefix(resp.Results[0].Path, expectedPrefix) {
		t.Fatalf("unexpected path: %s", resp.Results[0].Path)
	}

	data, err := os.ReadFile(filepath.Join(serverConfig.DataDir, filepath.FromSlash(resp.Results[0].Path)))
	if err != nil {
		t.Fatalf("read saved file: %v", err)
	}
	if !bytes.Equal(data, []byte("png-data")) {
		t.Fatalf("unexpected file content: %q", string(data))
	}
}

func TestSnapshotSaveBatchHandlerReturnsPerDeviceFailures(t *testing.T) {
	gin.SetMode(gin.TestMode)
	setupFileHandlersTestDataDir(t)

	conn := &SafeConn{}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{"device-online": conn},
		map[string]interface{}{
			"device-online": map[string]interface{}{
				"system": map[string]interface{}{
					"name": "Online",
					"ip":   "10.0.0.2",
				},
			},
		},
		map[*SafeConn]string{},
	)

	originalCapture := captureDeviceScreenshot
	captureDeviceScreenshot = func(_ context.Context, _ *SafeConn, udid, _ string, file *os.File) error {
		if udid == "device-online" {
			return errors.New("capture failed")
		}
		_, err := file.WriteString("png-data")
		return err
	}
	t.Cleanup(func() {
		captureDeviceScreenshot = originalCapture
	})

	w := performJSONHandlerRequest(t, http.MethodPost, "/api/devices/snapshot-save-batch", map[string]any{
		"deviceIds": []string{"device-online", "device-offline"},
	}, snapshotSaveBatchHandler)
	if w.Code != http.StatusOK {
		t.Fatalf("unexpected status: %d body=%s", w.Code, w.Body.String())
	}

	var resp struct {
		Results []snapshotSaveBatchResult `json:"results"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(resp.Results) != 2 {
		t.Fatalf("unexpected results length: %d", len(resp.Results))
	}

	got := make(map[string]snapshotSaveBatchResult, len(resp.Results))
	for _, item := range resp.Results {
		got[item.UDID] = item
	}

	if got["device-online"].OK || got["device-online"].Error != "截图失败" || got["device-online"].ErrorCode != "error.snapshot.failed" || got["device-online"].Detail != "capture failed" {
		t.Fatalf("unexpected online result: %+v", got["device-online"])
	}
	if got["device-offline"].OK || got["device-offline"].Error != "设备离线" || got["device-offline"].ErrorCode != "error.device.offline" || got["device-offline"].Detail != "" {
		t.Fatalf("unexpected offline result: %+v", got["device-offline"])
	}
}

func TestSnapshotSaveBatchHandlerPreservesDeviceLanguageFallbackSemantics(t *testing.T) {
	gin.SetMode(gin.TestMode)
	setupFileHandlersTestDataDir(t)

	conn := &SafeConn{}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{"device-language": conn},
		map[string]interface{}{
			"device-language": map[string]interface{}{
				"system": map[string]interface{}{
					"name": "Language Device",
					"ip":   "10.0.0.3",
				},
			},
		},
		map[*SafeConn]string{},
	)

	capturedLanguages := make(chan string, 1)
	originalCapture := captureDeviceScreenshot
	captureDeviceScreenshot = func(_ context.Context, _ *SafeConn, _, requestLanguage string, _ *os.File) error {
		capturedLanguages <- requestLanguage
		return errors.New("capture failed")
	}
	t.Cleanup(func() {
		captureDeviceScreenshot = originalCapture
	})

	body, err := json.Marshal(map[string]any{"deviceIds": []string{"device-language"}})
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}
	tests := []struct {
		name           string
		target         string
		acceptLanguage string
		wantLanguage   string
	}{
		{
			name:         "missing language uses device fallback",
			target:       "/api/devices/snapshot-save-batch",
			wantLanguage: "",
		},
		{
			name:           "unknown language remains device scoped",
			target:         "/api/devices/snapshot-save-batch",
			acceptLanguage: "xx-YY;q=1",
			wantLanguage:   "xx-YY;q=1",
		},
		{
			name:           "malformed quality remains device scoped",
			target:         "/api/devices/snapshot-save-batch",
			acceptLanguage: "fr-FR;q=bogus",
			wantLanguage:   "fr-FR;q=bogus",
		},
		{
			name:           "mixed language negotiation remains intact",
			target:         "/api/devices/snapshot-save-batch",
			acceptLanguage: "xx-YY;q=1, ko-KR;q=0.5",
			wantLanguage:   "xx-YY;q=1, ko-KR;q=0.5",
		},
		{
			name:           "supported query locale takes precedence",
			target:         "/api/devices/snapshot-save-batch?locale=ja-JP",
			acceptLanguage: "fr-FR",
			wantLanguage:   "ja-JP",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodPost, tc.target, bytes.NewReader(body))
			c.Request.Header.Set("Content-Type", "application/json")
			if tc.acceptLanguage != "" {
				c.Request.Header.Set("Accept-Language", tc.acceptLanguage)
			}
			snapshotSaveBatchHandler(c)
			if w.Code != http.StatusOK {
				t.Fatalf("unexpected status %d: %s", w.Code, w.Body.String())
			}

			select {
			case got := <-capturedLanguages:
				if got != tc.wantLanguage {
					t.Fatalf("request language %q, expected %q", got, tc.wantLanguage)
				}
			case <-time.After(time.Second):
				t.Fatalf("timed out waiting for screenshot capture")
			}
		})
	}
}

func TestSnapshotSaveBatchHandlerKeepsLocalesRequestScoped(t *testing.T) {
	gin.SetMode(gin.TestMode)
	setupFileHandlersTestDataDir(t)

	deviceIDs := []string{"fr-device-1", "fr-device-2", "de-device-1", "de-device-2"}
	links := make(map[string]*SafeConn, len(deviceIDs))
	table := make(map[string]interface{}, len(deviceIDs))
	for _, udid := range deviceIDs {
		links[udid] = &SafeConn{}
		table[udid] = map[string]interface{}{
			"system": map[string]interface{}{
				"name": udid,
				"ip":   "10.0.0.1",
			},
		}
	}
	setupSnapshotBatchDeviceState(t, links, table, map[*SafeConn]string{})

	type captureCall struct {
		udid   string
		locale string
	}
	captures := make(chan captureCall, len(deviceIDs))
	releaseCaptures := make(chan struct{})
	originalCapture := captureDeviceScreenshot
	captureDeviceScreenshot = func(_ context.Context, _ *SafeConn, udid, requestLanguage string, file *os.File) error {
		captures <- captureCall{udid: udid, locale: requestLanguage}
		<-releaseCaptures
		_, err := file.WriteString("png-data")
		return err
	}
	t.Cleanup(func() {
		captureDeviceScreenshot = originalCapture
	})

	requestBodies := map[string][]byte{}
	for locale, ids := range map[string][]string{
		"fr-FR": {"fr-device-1", "fr-device-2"},
		"de-DE": {"de-device-1", "de-device-2"},
	} {
		body, err := json.Marshal(map[string]any{"deviceIds": ids})
		if err != nil {
			t.Fatalf("marshal %s request: %v", locale, err)
		}
		requestBodies[locale] = body
	}

	type handlerResult struct {
		locale string
		w      *httptest.ResponseRecorder
	}
	results := make(chan handlerResult, len(requestBodies))
	for locale, body := range requestBodies {
		locale := locale
		body := append([]byte(nil), body...)
		go func() {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodPost, "/api/devices/snapshot-save-batch", bytes.NewReader(body))
			c.Request.Header.Set("Content-Type", "application/json")
			c.Request.Header.Set("Accept-Language", locale)
			snapshotSaveBatchHandler(c)
			results <- handlerResult{locale: locale, w: w}
		}()
	}

	calls := make([]captureCall, 0, len(deviceIDs))
	startedLocales := map[string]bool{}
	deadline := time.After(time.Second)
	for !startedLocales["fr-FR"] || !startedLocales["de-DE"] {
		select {
		case call := <-captures:
			calls = append(calls, call)
			startedLocales[call.locale] = true
		case <-deadline:
			t.Fatalf("timed out waiting for concurrent localized captures: %+v", calls)
		}
	}
	close(releaseCaptures)

	for i := 0; i < len(requestBodies); i++ {
		select {
		case result := <-results:
			if result.w.Code != http.StatusOK {
				t.Fatalf("%s request returned %d: %s", result.locale, result.w.Code, result.w.Body.String())
			}
			if got := result.w.Header().Get("Content-Language"); got != result.locale {
				t.Fatalf("%s request returned Content-Language %q", result.locale, got)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for localized batch response")
		}
	}

	for len(calls) < len(deviceIDs) {
		select {
		case call := <-captures:
			calls = append(calls, call)
		case <-time.After(time.Second):
			t.Fatalf("timed out waiting for all localized captures: %+v", calls)
		}
	}
	for _, call := range calls {
		expectedLocale := "de-DE"
		if strings.HasPrefix(call.udid, "fr-") {
			expectedLocale = "fr-FR"
		}
		if call.locale != expectedLocale {
			t.Fatalf("device %s received locale %q, expected %q", call.udid, call.locale, expectedLocale)
		}
	}
}

func TestSnapshotSaveStreamsOutOfOrderChunksAndPublishesAtomically(t *testing.T) {
	dataDir := setupFileHandlersTestDataDir(t)
	resetInternalHTTPBinState(t)
	stagingDir := filepath.Join(dataDir, ".snapshot-staging")
	chunks := make([][]byte, 33)
	var want []byte
	for i := range chunks {
		size := internalHTTPBinChunkSize
		switch i {
		case 0:
			size -= 7 // 较短的首分片要求保留按序拼接语义。
		case len(chunks) - 1:
			size = 31
		}
		chunks[i] = bytes.Repeat([]byte{byte(i + 1)}, size)
		want = append(want, chunks[i]...)
	}

	conn := &SafeConn{}
	conn.writeMessageHook = func(_ int, payload []byte) error {
		id, err := snapshotRequestIDFromWire(payload)
		if err != nil {
			return err
		}
		last := uint32(len(chunks) - 1)
		total := uint32(len(chunks))
		handleInternalHTTPResponseBinChunk(conn, id, last, total, chunks[last])
		staged, err := os.ReadDir(stagingDir)
		if err != nil || len(staged) != 1 {
			return fmt.Errorf("staging entries: %v, %v", staged, err)
		}
		info, err := staged[0].Info()
		if err != nil || info.Size() != int64(last)*internalHTTPBinChunkSize+int64(len(chunks[last])) {
			return fmt.Errorf("first received chunk was not written to disk: %v, %v", info, err)
		}
		if _, err := os.Stat(filepath.Join(dataDir, "files", "snapshots")); !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("snapshot appeared before completion: %v", err)
		}
		handleInternalHTTPResponseBinChunk(conn, id, last, total, []byte("duplicate"))
		for i := int(last) - 1; i >= 0; i-- {
			handleInternalHTTPResponseBinChunk(conn, id, uint32(i), total, chunks[i])
		}
		if !handleInternalHTTPResponseBinMeta(conn, Message{Type: "http/response-bin", Body: map[string]any{
			"requestId": id, "statusCode": http.StatusOK, "bodySize": len(want),
		}}) {
			return errors.New("response metadata was not consumed")
		}
		return nil
	}
	defer conn.Close()
	setupSnapshotBatchDeviceState(t, map[string]*SafeConn{"stream": conn}, nil, map[*SafeConn]string{conn: "stream"})

	result := saveSingleDeviceSnapshot(t.Context(), "stream", "zh-CN")
	if !result.OK {
		t.Fatalf("save snapshot failed: %+v", result)
	}
	got, err := os.ReadFile(filepath.Join(dataDir, filepath.FromSlash(result.Path)))
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("saved snapshot mismatch: read %d bytes, expected %d, error %v", len(got), len(want), err)
	}
	if staged, err := os.ReadDir(stagingDir); err != nil || len(staged) != 0 {
		t.Fatalf("staging entries after publication: %v, %v", staged, err)
	}
}

func TestSnapshotSaveCleansUpPartialResponses(t *testing.T) {
	for _, tc := range []struct {
		name       string
		wantDetail string
	}{
		{"invalid response size", "response body size mismatch"},
		{"device error", "capture denied"},
		{"cancellation", "context canceled"},
		{"timeout", "context deadline exceeded"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dataDir := setupFileHandlersTestDataDir(t)
			resetInternalHTTPBinState(t)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if tc.name == "timeout" {
				var stop context.CancelFunc
				ctx, stop = context.WithTimeout(ctx, 150*time.Millisecond)
				defer stop()
			}
			conn := &SafeConn{}
			idSent := make(chan string, 1)
			conn.writeMessageHook = func(_ int, payload []byte) error {
				id, err := snapshotRequestIDFromWire(payload)
				if err != nil {
					return err
				}
				chunk := []byte(`{"error":"capture denied"}`)
				if !handleInternalHTTPResponseBinChunk(conn, id, 0, 1, chunk) {
					return errors.New("response chunk was not consumed")
				}
				idSent <- id
				var status, size int
				switch tc.name {
				case "cancellation":
					cancel()
					return nil
				case "timeout":
					return nil
				case "invalid response size":
					status, size = http.StatusOK, len(chunk)+1
				case "device error":
					status, size = http.StatusForbidden, len(chunk)
				}
				handleInternalHTTPResponseBinMeta(conn, Message{Type: "http/response-bin", Body: map[string]any{
					"requestId": id, "statusCode": status, "bodySize": size,
				}})
				return nil
			}
			defer conn.Close()
			setupSnapshotBatchDeviceState(t, map[string]*SafeConn{"stream": conn}, nil, map[*SafeConn]string{conn: "stream"})

			result := saveSingleDeviceSnapshot(ctx, "stream", "")
			if result.OK || result.Path != "" || result.errorSpec.Detail != tc.wantDetail {
				t.Fatalf("unexpected save result: %+v", result)
			}
			select {
			case id := <-idSent:
				assertInternalHTTPBinRequestRemoved(t, conn, id)
				if !handleInternalHTTPResponseBinChunk(conn, id, 0, 1, []byte("late")) {
					t.Fatal("late internal frame was forwarded")
				}
			default:
				t.Fatal("device did not send a partial response")
			}
			if staged, err := os.ReadDir(filepath.Join(dataDir, ".snapshot-staging")); err != nil || len(staged) != 0 {
				t.Fatalf("staging entries after error: %v, %v", staged, err)
			}
			if _, err := os.Stat(filepath.Join(dataDir, "files", "snapshots")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("snapshot appeared after failed response: %v", err)
			}
		})
	}
}

func snapshotRequestIDFromWire(payload []byte) (string, error) {
	var msg struct {
		Body struct {
			RequestID string `json:"requestId"`
		} `json:"body"`
	}
	if err := json.Unmarshal(payload, &msg); err != nil {
		return "", err
	}
	if msg.Body.RequestID == "" {
		return "", errors.New("forwarded request is missing requestId")
	}
	return msg.Body.RequestID, nil
}

func TestSnapshotCaptureLimiterEnforcesDeviceWorkersAndByteBudget(t *testing.T) {
	limiter := newSnapshotCaptureLimiter(2, 8)
	if err := limiter.acquire(t.Context(), "first", 6); err != nil {
		t.Fatal(err)
	}
	assertBlocked := func(device string, bytes int64) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
		defer cancel()
		if err := limiter.acquire(ctx, device, bytes); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("device %s unexpectedly admitted: %v", device, err)
		}
	}
	assertBlocked("first", 1)
	assertBlocked("second", 3)
	if err := limiter.acquire(t.Context(), "second", 1); err != nil {
		t.Fatal(err)
	}
	assertBlocked("third", 1)
	limiter.release("first", 6)
	if err := limiter.acquire(t.Context(), "third", 7); err != nil {
		t.Fatal(err)
	}
	limiter.release("third", 7)
	limiter.release("second", 1)
}

func TestRequestDeviceHTTPBinForwardsHeadersUnchanged(t *testing.T) {
	resetInternalHTTPBinState(t)

	var forwardedHeaders map[string]string
	var conn *SafeConn
	conn = &SafeConn{writeMessageHook: func(_ int, payload []byte) error {
		var forwarded Message
		if err := json.Unmarshal(payload, &forwarded); err != nil {
			return err
		}
		body, err := decodeBodyMap(forwarded.Body)
		if err != nil {
			return err
		}
		requestID, ok := toString(body["requestId"])
		if !ok {
			return errors.New("forwarded request is missing requestId")
		}
		forwardedHeaders, ok = toMapStringString(body["headers"])
		if !ok {
			return errors.New("forwarded request has invalid headers")
		}
		if !handleInternalHTTPResponseBinMeta(conn, Message{
			Type: "http/response-bin",
			Body: map[string]interface{}{
				"requestId":  requestID,
				"statusCode": http.StatusNoContent,
				"bodySize":   0,
			},
		}) {
			return errors.New("forwarded response metadata was not consumed")
		}
		return nil
	}}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{"device-headers": conn},
		map[string]interface{}{},
		map[*SafeConn]string{conn: "device-headers"},
	)

	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	response, err := deviceHTTP(
		ctx,
		conn,
		"device-headers",
		"GET",
		"/api/screen/snapshot",
		map[string]interface{}{"format": "png"},
		map[string]string{
			"Accept-Language": "pt-BR",
			"X-Test":          "preserved",
		},
		nil,
		nil,
	)
	if err != nil {
		t.Fatalf("deviceHTTP returned error: %v", err)
	}
	if response.StatusCode != http.StatusNoContent {
		t.Fatalf("unexpected response status: %d", response.StatusCode)
	}
	if forwardedHeaders["Accept-Language"] != "pt-BR" || forwardedHeaders["X-Test"] != "preserved" {
		t.Fatalf("headers were changed during forwarding: %+v", forwardedHeaders)
	}
}

func TestRequestDeviceScreenshotOmitsAcceptLanguageWhenUnspecified(t *testing.T) {
	resetInternalHTTPBinState(t)

	var forwardedHeaders map[string]string
	var conn *SafeConn
	conn = &SafeConn{writeMessageHook: func(_ int, payload []byte) error {
		var forwarded Message
		if err := json.Unmarshal(payload, &forwarded); err != nil {
			return err
		}
		body, err := decodeBodyMap(forwarded.Body)
		if err != nil {
			return err
		}
		requestID, ok := toString(body["requestId"])
		if !ok {
			return errors.New("forwarded request is missing requestId")
		}
		forwardedHeaders, ok = toMapStringString(body["headers"])
		if !ok {
			return errors.New("forwarded request has invalid headers")
		}
		chunk := []byte("png-data")
		if !handleInternalHTTPResponseBinChunk(conn, requestID, 0, 1, chunk) {
			return errors.New("forwarded response chunk was not consumed")
		}
		if !handleInternalHTTPResponseBinMeta(conn, Message{
			Type: "http/response-bin",
			Body: map[string]interface{}{
				"requestId":  requestID,
				"statusCode": http.StatusOK,
				"bodySize":   len(chunk),
			},
		}) {
			return errors.New("forwarded response metadata was not consumed")
		}
		return nil
	}}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{"device-fallback": conn},
		map[string]interface{}{},
		map[*SafeConn]string{conn: "device-fallback"},
	)

	file, err := os.CreateTemp(t.TempDir(), "snapshot-")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if err := requestDeviceScreenshotViaHTTPBin(ctx, conn, "device-fallback", "  ", file); err != nil {
		t.Fatalf("requestDeviceScreenshotViaHTTPBin returned error: %v", err)
	}
	data, err := os.ReadFile(file.Name())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(data, []byte("png-data")) {
		t.Fatalf("unexpected screenshot data: %q", data)
	}
	if _, exists := forwardedHeaders["Accept-Language"]; exists {
		t.Fatalf("unspecified language should not send Accept-Language: %+v", forwardedHeaders)
	}
}

func TestInternalHTTPBinRequestCollectsChunksAndCompletes(t *testing.T) {
	resetInternalHTTPBinState(t)

	conn := &SafeConn{}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{},
		map[string]interface{}{},
		map[*SafeConn]string{conn: "device-1"},
	)

	requestID := "00112233445566778899aabbccddeeff"
	req := registerInternalHTTPBinRequest(requestID, "device-1", conn, nil)
	firstChunk := bytes.Repeat([]byte("a"), internalHTTPBinChunkSize)
	secondChunk := []byte("bc")

	if !handleInternalHTTPResponseBinChunk(conn, requestID, 0, 2, firstChunk) {
		t.Fatalf("expected first chunk to be consumed")
	}
	if !handleInternalHTTPResponseBinChunk(conn, requestID, 1, 2, secondChunk) {
		t.Fatalf("expected second chunk to be consumed")
	}

	select {
	case <-req.Done:
		t.Fatalf("request should wait for metadata before completion")
	default:
	}

	if !handleInternalHTTPResponseBinMeta(conn, Message{
		Type: "http/response-bin",
		Body: map[string]interface{}{
			"requestId":  requestID,
			"statusCode": 200,
			"bodySize":   internalHTTPBinChunkSize + len(secondChunk),
		},
	}) {
		t.Fatalf("expected metadata to be consumed")
	}

	select {
	case <-req.Done:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for internal request completion")
	}

	if req.Result.StatusCode != 200 {
		t.Fatalf("unexpected status code: %d", req.Result.StatusCode)
	}
	expectedBody := append(append([]byte(nil), firstChunk...), secondChunk...)
	if !bytes.Equal(req.Result.Body, expectedBody) {
		t.Fatalf("unexpected body length: got=%d want=%d", len(req.Result.Body), len(expectedBody))
	}

	assertInternalHTTPBinRequestRemoved(t, conn, requestID)
}

func TestAbortInternalHTTPBinRequestsForDevice(t *testing.T) {
	resetInternalHTTPBinState(t)

	requestID := "ffeeddccbbaa99887766554433221100"
	conn := &SafeConn{}
	req := registerInternalHTTPBinRequest(requestID, "device-2", conn, nil)
	otherConn := &SafeConn{}
	other := registerInternalHTTPBinRequest("00112233445566778899aabbccddeeff", "device-2", otherConn, nil)

	abortInternalHTTPBinRequestsForDevice(conn, "device disconnected")

	select {
	case <-req.Done:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for request abort")
	}

	if req.Result.Error != "device disconnected" {
		t.Fatalf("unexpected abort error: %q", req.Result.Error)
	}

	assertInternalHTTPBinRequestRemoved(t, conn, requestID)
	select {
	case <-other.Done:
		t.Fatal("disconnect also aborted the replacement connection")
	default:
	}
	finalizeInternalHTTPBinRequest(other, internalHTTPBinResponse{})
}

func TestInternalHTTPBinRequestDisconnectRacesWithResponse(t *testing.T) {
	resetInternalHTTPBinState(t)
	conn := &SafeConn{}
	setupSnapshotBatchDeviceState(t, map[string]*SafeConn{"device": conn}, nil, map[*SafeConn]string{conn: "device"})
	const id = internalIDPrefix + "00112233445566778899aabb"
	for range 32 {
		req := registerInternalHTTPBinRequest(id, "device", conn, nil)
		var wg sync.WaitGroup
		wg.Go(func() {
			abortInternalHTTPBinRequestsForDevice(conn, "device disconnected")
		})
		wg.Go(func() {
			handleInternalHTTPResponseBinChunk(conn, id, 0, 1, []byte("ok"))
			handleInternalHTTPResponseBinMeta(conn, Message{Type: "http/response-bin", Body: map[string]any{
				"requestId": id, "bodySize": 2, "statusCode": http.StatusOK,
			}})
		})
		<-req.Done
		if req.Result.Error != "device disconnected" && (req.Result.StatusCode != http.StatusOK || string(req.Result.Body) != "ok") {
			t.Errorf("unexpected result: %+v", req.Result)
		}
		wg.Wait()
		assertInternalHTTPBinRequestRemoved(t, conn, id)
	}
}

func assertInternalHTTPBinRequestRemoved(t *testing.T, conn *SafeConn, id string) {
	t.Helper()
	internalHTTPBinMu.Lock()
	defer internalHTTPBinMu.Unlock()
	if internalHTTPBinRequests[id] != nil || internalHTTPBinRequestsByConn[conn] != nil {
		t.Fatalf("request %s is still indexed after completion", id)
	}
}

func TestHandleInternalHTTPResponseBinChunkIgnoresUnknownRequest(t *testing.T) {
	resetInternalHTTPBinState(t)

	conn := &SafeConn{}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{},
		map[string]interface{}{},
		map[*SafeConn]string{conn: "device-3"},
	)

	requestID := "abcdefabcdefabcdefabcdefabcdefab"
	frame := buildInternalHTTPBinTestFrame(t, requestID, 0, 1, []byte("data"))
	gotReqID, seq, total, ok := parseBinaryHeader(frame)
	if !ok {
		t.Fatalf("expected valid test frame")
	}
	if gotReqID != requestID {
		t.Fatalf("unexpected request id: %s", gotReqID)
	}
	if handleInternalHTTPResponseBinChunk(conn, gotReqID, seq, total, frame[binaryHeaderSize:]) {
		t.Fatalf("unknown request should not be consumed")
	}
}

func TestInternalHTTPBinRequestRejectsOversizedBodyMeta(t *testing.T) {
	resetInternalHTTPBinState(t)

	conn := &SafeConn{}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{},
		map[string]interface{}{},
		map[*SafeConn]string{conn: "device-4"},
	)

	requestID := "1234567890abcdef1234567890abcdef"
	req := registerInternalHTTPBinRequest(requestID, "device-4", conn, nil)

	if !handleInternalHTTPResponseBinMeta(conn, Message{
		Type: "http/response-bin",
		Body: map[string]interface{}{
			"requestId":  requestID,
			"statusCode": 200,
			"bodySize":   internalHTTPBinMaxBodySize + 1,
		},
	}) {
		t.Fatalf("expected oversized metadata to be consumed")
	}

	select {
	case <-req.Done:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for oversized metadata rejection")
	}

	if req.Result.Error != "response body too large" {
		t.Fatalf("unexpected error: %q", req.Result.Error)
	}
}

func TestInternalHTTPBinRequestRejectsExcessiveChunkCount(t *testing.T) {
	resetInternalHTTPBinState(t)

	conn := &SafeConn{}
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{},
		map[string]interface{}{},
		map[*SafeConn]string{conn: "device-5"},
	)

	requestID := "fedcba0987654321fedcba0987654321"
	req := registerInternalHTTPBinRequest(requestID, "device-5", conn, nil)

	if !handleInternalHTTPResponseBinChunk(conn, requestID, 0, maxInternalHTTPBinChunksForBody(internalHTTPBinMaxBodySize)+1, []byte("boom")) {
		t.Fatalf("expected invalid chunk count to be consumed")
	}

	select {
	case <-req.Done:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for invalid chunk count rejection")
	}

	if req.Result.Error != "response chunk count invalid" {
		t.Fatalf("unexpected error: %q", req.Result.Error)
	}
}

func buildInternalHTTPBinTestFrame(t *testing.T, requestID string, seq, total uint32, payload []byte) []byte {
	t.Helper()

	idBytes, err := hex.DecodeString(requestID)
	if err != nil {
		t.Fatalf("decode request id: %v", err)
	}
	if len(idBytes) != 16 {
		t.Fatalf("request id must be 16 bytes, got %d", len(idBytes))
	}

	frame := make([]byte, binaryHeaderSize+len(payload))
	copy(frame[:16], idBytes)
	binary.BigEndian.PutUint32(frame[16:20], seq)
	binary.BigEndian.PutUint32(frame[20:24], total)
	copy(frame[binaryHeaderSize:], payload)
	return frame
}
