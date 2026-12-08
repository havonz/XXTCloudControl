package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"golang.org/x/sync/semaphore"
)

const (
	batchSnapshotRequestTimeout = 20 * time.Second
	internalHTTPBinChunkSize    = 64 * 1024

	internalHTTPBinMaxBodySize = 32 * 1024 * 1024
	batchSnapshotMaxWorkers    = 4
	batchSnapshotMaxBytes      = 128 << 20
)

type snapshotSaveBatchRequest struct {
	DeviceIDs []string `json:"deviceIds"`
}

type snapshotSaveBatchResult struct {
	UDID        string         `json:"udid"`
	OK          bool           `json:"ok"`
	Path        string         `json:"path,omitempty"`
	Error       string         `json:"error,omitempty"`
	ErrorCode   string         `json:"errorCode,omitempty"`
	ErrorParams map[string]any `json:"errorParams,omitempty"`
	Detail      string         `json:"detail,omitempty"`
	errorSpec   messageSpec
}

type internalHTTPBinResponse struct {
	StatusCode int
	Body       []byte
	BodySize   int
	Error      string
}

type internalHTTPBinChunk struct {
	data []byte
	size int
	seen bool
}

type internalHTTPBinRequestState struct {
	RequestID  string
	DeviceUDID string
	Conn       *SafeConn
	Done       chan struct{}

	mu             sync.Mutex
	Result         internalHTTPBinResponse
	ResponseFile   *os.File
	MetaReceived   bool
	BodySize       int
	ExpectedChunks uint32
	Chunks         []internalHTTPBinChunk
	ReceivedChunks int
	ReceivedBytes  int
	Completed      bool
}

var (
	internalHTTPBinMu             sync.Mutex
	internalHTTPBinRequests       = make(map[string]*internalHTTPBinRequestState)
	internalHTTPBinRequestsByConn = make(map[*SafeConn]map[string]*internalHTTPBinRequestState)

	captureDeviceScreenshot = requestDeviceScreenshotViaHTTPBin
	batchSnapshotLimiter    = newSnapshotCaptureLimiter(batchSnapshotMaxWorkers, batchSnapshotMaxBytes)
)

type snapshotCaptureLimiter struct {
	workers *semaphore.Weighted
	bytes   *semaphore.Weighted
	mu      sync.Mutex
	devices map[string]*snapshotDeviceSlot
}

type snapshotDeviceSlot struct {
	active chan struct{}
	refs   int
}

func newSnapshotCaptureLimiter(maxWorkers, maxBytes int64) *snapshotCaptureLimiter {
	return &snapshotCaptureLimiter{
		workers: semaphore.NewWeighted(maxWorkers),
		bytes:   semaphore.NewWeighted(maxBytes),
		devices: make(map[string]*snapshotDeviceSlot),
	}
}

func (l *snapshotCaptureLimiter) acquire(ctx context.Context, udid string, bytes int64) error {
	// 同一设备的排队任务不能占用其它设备可用的全局预算。
	l.mu.Lock()
	slot := l.devices[udid]
	if slot == nil {
		slot = &snapshotDeviceSlot{active: make(chan struct{}, 1)}
		l.devices[udid] = slot
	}
	slot.refs++
	l.mu.Unlock()
	select {
	case slot.active <- struct{}{}:
	case <-ctx.Done():
		l.releaseDevice(udid, false)
		return ctx.Err()
	}
	if err := l.workers.Acquire(ctx, 1); err != nil {
		l.releaseDevice(udid, true)
		return err
	}
	if err := l.bytes.Acquire(ctx, bytes); err != nil {
		l.workers.Release(1)
		l.releaseDevice(udid, true)
		return err
	}
	return nil
}

func (l *snapshotCaptureLimiter) release(udid string, bytes int64) {
	l.bytes.Release(bytes)
	l.workers.Release(1)
	l.releaseDevice(udid, true)
}

func (l *snapshotCaptureLimiter) releaseDevice(udid string, active bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	slot := l.devices[udid]
	if active {
		<-slot.active
	}
	slot.refs--
	if slot.refs == 0 {
		delete(l.devices, udid)
	}
}

func snapshotSaveBatchHandler(c *gin.Context) {
	var req snapshotSaveBatchRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	deviceIDs := uniqueDeviceIDs(req.DeviceIDs)
	if len(deviceIDs) == 0 {
		jsonError(c, http.StatusBadRequest, "deviceIds is required")
		return
	}
	translator := requestTranslator(c)
	requestLanguage := strings.TrimSpace(c.GetHeader("Accept-Language"))
	if locale := NormalizeLocale(c.Query("locale")); locale != "" {
		requestLanguage = locale
	}

	results := make([]snapshotSaveBatchResult, len(deviceIDs))
	ctx := c.Request.Context()
	var wg sync.WaitGroup

	for index, udid := range deviceIDs {
		wg.Go(func() {
			results[index] = saveSingleDeviceSnapshot(ctx, udid, requestLanguage)
		})
	}

	wg.Wait()
	for index := range results {
		if results[index].OK || results[index].errorSpec.Code == "" {
			continue
		}
		results[index].Error = translator.translateSpec(results[index].errorSpec)
		results[index].ErrorCode = results[index].errorSpec.Code
		results[index].ErrorParams = results[index].errorSpec.Params
		results[index].Detail = results[index].errorSpec.Detail
	}
	c.Header("Content-Language", translator.Locale())
	c.JSON(http.StatusOK, gin.H{
		"ok":      true,
		"results": results,
	})
}

func saveSingleDeviceSnapshot(ctx context.Context, udid, requestLanguage string) snapshotSaveBatchResult {
	if _, _, _, ok := resolveConnectedSnapshotTarget(udid); !ok {
		return snapshotSaveBatchResult{UDID: udid, errorSpec: messageSpec{Code: "error.device.offline"}}
	}

	// 预留整个响应的上限，避免设备已经开始发送时再争抢预算。
	if err := batchSnapshotLimiter.acquire(ctx, udid, internalHTTPBinMaxBodySize); err != nil {
		return snapshotSaveBatchResult{UDID: udid, errorSpec: snapshotErrorSpec(err)}
	}
	defer batchSnapshotLimiter.release(udid, internalHTTPBinMaxBodySize)
	conn, deviceName, deviceIP, ok := resolveConnectedSnapshotTarget(udid)
	if !ok {
		return snapshotSaveBatchResult{UDID: udid, errorSpec: messageSpec{Code: "error.device.offline"}}
	}
	path, err := captureAndSaveDeviceScreenshot(ctx, conn, udid, deviceName, deviceIP, requestLanguage)
	if err != nil {
		return snapshotSaveBatchResult{UDID: udid, errorSpec: snapshotErrorSpec(err)}
	}
	return snapshotSaveBatchResult{UDID: udid, OK: true, Path: path}
}

func snapshotErrorSpec(err error) messageSpec {
	raw := strings.TrimSpace(err.Error())
	spec := resolveMessageSpec(raw)
	if _, known := translationCatalog[spec.Code]; known {
		return spec
	}
	return messageSpec{Code: "error.snapshot.failed", Detail: raw}
}

func resolveConnectedSnapshotTarget(udid string) (*SafeConn, string, string, bool) {
	mu.RLock()
	defer mu.RUnlock()

	conn, exists := deviceLinks[udid]
	if !exists || conn == nil {
		return nil, "", "", false
	}

	deviceName := udid
	deviceIP := "unknown"

	if rawState, ok := deviceTable[udid]; ok {
		if stateMap, ok := rawState.(map[string]interface{}); ok {
			if systemMap, ok := stateMap["system"].(map[string]interface{}); ok {
				if name, ok := systemMap["name"].(string); ok && strings.TrimSpace(name) != "" {
					deviceName = name
				}
				if ip, ok := systemMap["ip"].(string); ok && strings.TrimSpace(ip) != "" {
					deviceIP = ip
				}
			}
		}
	}

	return conn, deviceName, deviceIP, true
}

func captureAndSaveDeviceScreenshot(ctx context.Context, conn *SafeConn, udid, deviceName, deviceIP, requestLanguage string) (string, error) {
	fileName := buildSnapshotFilename(time.Now())
	folderName := fmt.Sprintf("%s-%s",
		sanitizeSnapshotPathSegment(deviceName, "device"),
		sanitizeSnapshotPathSegment(deviceIP, "unknown"),
	)
	baseDir := filepath.Join(serverConfig.DataDir, "files", "snapshots", folderName)
	stagingDir := filepath.Join(serverConfig.DataDir, ".snapshot-staging")
	// 暂存目录独立于托管目录，设备回复收齐前不会出现在文件列表中。
	var tmpFile *os.File
	err := os.MkdirAll(stagingDir, 0o700)
	if err == nil {
		tmpFile, err = os.CreateTemp(stagingDir, "snapshot-*")
	}
	managedTemp := err != nil
	if err != nil {
		// DataDir 可能只读，而单独挂载的托管目录仍允许写入。
		if err := os.MkdirAll(baseDir, 0o755); err != nil {
			return "", err
		}
		tmpFile, err = os.CreateTemp(baseDir, ".snapshot-*")
		if err != nil {
			return "", err
		}
		defer invalidateManagedDirectorySnapshots()
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)
	defer tmpFile.Close()

	requestCtx, cancel := context.WithTimeout(ctx, batchSnapshotRequestTimeout)
	defer cancel()
	if err := captureDeviceScreenshot(requestCtx, conn, udid, requestLanguage, tmpFile); err != nil {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := tmpFile.Sync(); err != nil {
		return "", err
	}
	if err := tmpFile.Close(); err != nil {
		return "", err
	}
	if !managedTemp {
		if err := os.MkdirAll(baseDir, 0o755); err != nil {
			return "", err
		}
	}
	if err := publishDeviceScreenshot(ctx, tmpPath, filepath.Join(baseDir, fileName)); err != nil {
		return "", err
	}
	if !managedTemp {
		invalidateManagedDirectorySnapshots()
	}

	relativePath := filepath.ToSlash(filepath.Join("files", "snapshots", folderName, fileName))
	return relativePath, nil
}

func publishDeviceScreenshot(ctx context.Context, src, dst string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	const windowsErrorNotSameDevice = syscall.Errno(17)
	if err := os.Rename(src, dst); !errors.Is(err, syscall.EXDEV) && !(runtime.GOOS == "windows" && errors.Is(err, windowsErrorNotSameDevice)) {
		return err
	}

	// 托管目录可能挂载在另一个卷上，此时仍须在目标卷内原子发布。
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.CreateTemp(filepath.Dir(dst), ".snapshot-*")
	if err != nil {
		return err
	}
	defer os.Remove(out.Name())
	defer out.Close()
	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	if err := out.Sync(); err != nil {
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return os.Rename(out.Name(), dst)
}

func sanitizeSnapshotPathSegment(value string, fallback string) string {
	cleaned := strings.TrimSpace(value)
	if cleaned == "" {
		return fallback
	}
	replacer := strings.NewReplacer(
		"/", "_",
		"\\", "_",
		":", "_",
		"*", "_",
		"?", "_",
		"\"", "_",
		"<", "_",
		">", "_",
		"|", "_",
	)
	cleaned = replacer.Replace(cleaned)
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return fallback
	}
	return cleaned
}

func buildSnapshotFilename(now time.Time) string {
	return fmt.Sprintf("%s.png", now.Format("2006-01-02_15-04-05.000"))
}

func uniqueDeviceIDs(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, raw := range values {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		if _, exists := seen[trimmed]; exists {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func requestDeviceScreenshotViaHTTPBin(ctx context.Context, conn *SafeConn, udid, requestLanguage string, responseFile *os.File) error {
	headers := map[string]string{}
	if requestLanguage = strings.TrimSpace(requestLanguage); requestLanguage != "" {
		headers["Accept-Language"] = requestLanguage
	}
	response, err := deviceHTTP(ctx, conn, udid, "GET", "/api/screen/snapshot", map[string]any{
		"format": "png",
	}, headers, nil, responseFile)
	if err != nil {
		return err
	}
	if response.Error != "" {
		return errors.New(strings.TrimSpace(response.Error))
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.BodySize > 0 {
			response.Body = make([]byte, response.BodySize)
			if _, err := responseFile.ReadAt(response.Body, 0); err != nil {
				return err
			}
		}
		return errors.New(extractSnapshotFailureReason(response))
	}
	if response.BodySize == 0 {
		return errors.New("empty screenshot payload")
	}
	return nil
}

// Internal IDs keep late replies private even after their request has been reclaimed.
const internalIDPrefix = "cc4d4350"

func deviceHTTP(ctx context.Context, conn *SafeConn, udid, method, path string, query map[string]any, headers map[string]string, body []byte, responseFile *os.File) (internalHTTPBinResponse, error) {
	id, err := generateInternalHTTPBinRequestID()
	if err != nil {
		return internalHTTPBinResponse{}, err
	}
	id = internalIDPrefix + id[len(internalIDPrefix):]
	meta := map[string]any{"requestId": id, "method": method, "path": path, "bodySize": len(body), "chunkSize": internalHTTPBinChunkSize}
	if query != nil {
		meta["query"] = query
	}
	if headers != nil {
		meta["headers"] = headers
	}
	if deadline, ok := ctx.Deadline(); ok {
		meta["timeoutMs"] = max(int64(1), time.Until(deadline).Milliseconds())
	}
	payload, err := json.Marshal(Message{Type: "http/request-bin", Body: meta})
	if err != nil {
		return internalHTTPBinResponse{}, err
	}
	// 元数据和请求体一起排队。一旦发出元数据，应发完同一请求的分片，以免设备永久等待剩余部分。
	frames := [][]byte{payload}
	if len(body) > 0 {
		rawID, _ := hex.DecodeString(id)
		total := (len(body) + internalHTTPBinChunkSize - 1) / internalHTTPBinChunkSize

		for i := 0; i < total; i++ {
			chunk := body[i*internalHTTPBinChunkSize : min((i+1)*internalHTTPBinChunkSize, len(body))]
			frame := make([]byte, binaryHeaderSize+len(chunk))
			copy(frame, rawID)
			binary.BigEndian.PutUint32(frame[16:20], uint32(i))
			binary.BigEndian.PutUint32(frame[20:24], uint32(total))
			copy(frame[24:], chunk)
			frames = append(frames, frame)
		}
	}
	return awaitDeviceReply(ctx, conn, udid, id, websocketWrite{messageType: websocket.BinaryMessage, firstIsText: true, payloads: frames}, responseFile)
}

func awaitDeviceReply(ctx context.Context, conn *SafeConn, udid, id string, write websocketWrite, responseFile *os.File) (internalHTTPBinResponse, error) {
	if err := ctx.Err(); err != nil {
		return internalHTTPBinResponse{}, err
	}
	mu.RLock()
	if conn == nil || deviceLinks[udid] != conn {
		mu.RUnlock()
		return internalHTTPBinResponse{}, errors.New("device disconnected")
	}
	req := registerInternalHTTPBinRequest(id, udid, conn, responseFile)
	mu.RUnlock()
	// 等待当前分片写入结束后调用方才能关闭并清理响应文件。
	defer finalizeInternalHTTPBinRequest(req, internalHTTPBinResponse{Error: "request canceled"})
	write.result = make(chan error, 1)
	write.beforeWrite = func() error {
		if e := ctx.Err(); e != nil {
			return e
		}
		mu.RLock()
		defer mu.RUnlock()
		if deviceLinks[udid] != conn {
			return errors.New("device disconnected")
		}
		return nil
	}
	if err := conn.enqueueWrite(write); err != nil {
		return internalHTTPBinResponse{}, err
	}
	select {
	case err := <-write.result:
		if err != nil {
			return internalHTTPBinResponse{}, err
		}
	case <-conn.writeClosed:
		return internalHTTPBinResponse{}, errors.New("device disconnected")
	case <-ctx.Done():
		return internalHTTPBinResponse{}, ctx.Err()
	}
	select {
	case <-req.Done:
		return req.Result, nil
	case <-ctx.Done():
		return internalHTTPBinResponse{}, ctx.Err()
	}
}

func generateInternalHTTPBinRequestID() (string, error) {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf[:]), nil
}

func registerInternalHTTPBinRequest(requestID, deviceUDID string, conn *SafeConn, responseFile *os.File) *internalHTTPBinRequestState {
	state := &internalHTTPBinRequestState{
		RequestID:    requestID,
		DeviceUDID:   deviceUDID,
		Conn:         conn,
		Done:         make(chan struct{}),
		ResponseFile: responseFile,
	}
	internalHTTPBinMu.Lock()
	previous := internalHTTPBinRequests[requestID]
	if previous != nil {
		removeInternalHTTPBinRequestLocked(previous)
	}
	if internalHTTPBinRequestsByConn[conn] == nil {
		internalHTTPBinRequestsByConn[conn] = make(map[string]*internalHTTPBinRequestState)
	}
	internalHTTPBinRequestsByConn[conn][requestID] = state
	internalHTTPBinRequests[requestID] = state
	internalHTTPBinMu.Unlock()
	if previous != nil {
		finalizeInternalHTTPBinRequest(previous, internalHTTPBinResponse{Error: "request replaced"})
	}
	return state
}

func abortInternalHTTPBinRequestsForDevice(conn *SafeConn, reason string) {
	internalHTTPBinMu.Lock()
	requests := internalHTTPBinRequestsByConn[conn]
	delete(internalHTTPBinRequestsByConn, conn)
	for id, state := range requests {
		if internalHTTPBinRequests[id] == state {
			delete(internalHTTPBinRequests, id)
		}
	}
	internalHTTPBinMu.Unlock()

	result := internalHTTPBinResponse{Error: strings.TrimSpace(reason)}
	for _, state := range requests {
		finalizeInternalHTTPBinRequest(state, result)
	}
}

func handleInternalHTTPResponseBinMeta(conn *SafeConn, data Message) bool {
	bodyMap, err := decodeBodyMap(data.Body)
	if err != nil {
		return false
	}
	requestID, ok := toString(bodyMap["requestId"])
	if !ok || strings.TrimSpace(requestID) == "" {
		return false
	}
	if strings.HasPrefix(requestID, mcpSnapshotPrefix) {
		return true
	}

	deviceUDID, known := getDeviceUDIDByConn(conn)
	if !known {
		return strings.HasPrefix(requestID, internalIDPrefix)
	}

	internalHTTPBinMu.Lock()
	state := internalHTTPBinRequests[requestID]
	internalHTTPBinMu.Unlock()
	if state == nil {
		return strings.HasPrefix(requestID, internalIDPrefix)
	}
	if state.Conn != conn || state.DeviceUDID != deviceUDID {
		return true
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.Completed {
		return true
	}

	if statusCode, ok := toInt(bodyMap["statusCode"]); ok {
		state.Result.StatusCode = statusCode
	}
	if errText, ok := toString(bodyMap["error"]); ok {
		state.Result.Error = strings.TrimSpace(errText)
	}
	if bodySize, ok := toInt(bodyMap["bodySize"]); ok {
		state.BodySize = bodySize
	}
	state.MetaReceived = true

	if state.BodySize < 0 {
		finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
			StatusCode: state.Result.StatusCode,
			Error:      "invalid response body size",
		})
		return true
	}
	if state.BodySize > internalHTTPBinMaxBodySize {
		finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
			StatusCode: state.Result.StatusCode,
			Error:      "response body too large",
		})
		return true
	}
	if state.BodySize <= 0 {
		finalizeInternalHTTPBinRequestLocked(state, state.Result)
		return true
	}
	if state.ExpectedChunks > maxInternalHTTPBinChunksForBody(state.BodySize) {
		finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
			StatusCode: state.Result.StatusCode,
			Error:      "response chunk count invalid",
		})
		return true
	}

	if state.ExpectedChunks > 0 && state.ReceivedChunks == int(state.ExpectedChunks) {
		completeInternalHTTPBinBodyLocked(state)
	}
	return true
}

func handleInternalHTTPResponseBinChunk(conn *SafeConn, requestID string, seq, total uint32, chunk []byte) bool {
	deviceUDID, ok := getDeviceUDIDByConn(conn)
	if !ok {
		return strings.HasPrefix(requestID, internalIDPrefix)
	}

	internalHTTPBinMu.Lock()
	state := internalHTTPBinRequests[requestID]
	internalHTTPBinMu.Unlock()
	if state == nil {
		return strings.HasPrefix(requestID, internalIDPrefix)
	}
	if state.Conn != conn || state.DeviceUDID != deviceUDID {
		return true
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.Completed {
		return true
	}

	if total == 0 {
		return true
	}
	if len(chunk) > internalHTTPBinChunkSize {
		finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
			StatusCode: state.Result.StatusCode,
			Error:      "response chunk too large",
		})
		return true
	}
	if total > maxInternalHTTPBinChunksForBody(internalHTTPBinMaxBodySize) {
		finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
			StatusCode: state.Result.StatusCode,
			Error:      "response chunk count invalid",
		})
		return true
	}
	if state.MetaReceived && state.BodySize > 0 && total > maxInternalHTTPBinChunksForBody(state.BodySize) {
		finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
			StatusCode: state.Result.StatusCode,
			Error:      "response chunk count invalid",
		})
		return true
	}

	if state.ExpectedChunks < total {
		state.Chunks = append(state.Chunks, make([]internalHTTPBinChunk, total-state.ExpectedChunks)...)
		state.ExpectedChunks = total
	}
	if seq >= uint32(len(state.Chunks)) {
		return true
	}
	if !state.Chunks[seq].seen {
		if len(chunk) > internalHTTPBinMaxBodySize-state.ReceivedBytes {
			finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
				StatusCode: state.Result.StatusCode,
				Error:      "response body too large",
			})
			return true
		}
		stored := internalHTTPBinChunk{size: len(chunk), seen: true}
		if state.ResponseFile == nil {
			stored.data = bytes.Clone(chunk)
		} else if _, err := state.ResponseFile.WriteAt(chunk, int64(seq)*internalHTTPBinChunkSize); err != nil {
			finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
				StatusCode: state.Result.StatusCode,
				Error:      err.Error(),
			})
			return true
		}
		state.Chunks[seq] = stored
		state.ReceivedChunks++
		state.ReceivedBytes += len(chunk)
	}

	if state.MetaReceived && state.ExpectedChunks > 0 && state.ReceivedChunks == int(state.ExpectedChunks) {
		completeInternalHTTPBinBodyLocked(state)
	}
	return true
}

func completeInternalHTTPBinBodyLocked(state *internalHTTPBinRequestState) {
	if state.ReceivedBytes != state.BodySize {
		finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{Error: "response body size mismatch"})
		return
	}
	if state.ResponseFile != nil {
		if err := compactInternalHTTPBinFile(state.ResponseFile, state.Chunks, state.BodySize); err != nil {
			finalizeInternalHTTPBinRequestLocked(state, internalHTTPBinResponse{
				StatusCode: state.Result.StatusCode,
				Error:      err.Error(),
			})
			return
		}
	} else {
		body := make([]byte, 0, state.BodySize)
		for _, chunk := range state.Chunks {
			body = append(body, chunk.data...)
		}
		state.Result.Body = body
	}
	state.Result.BodySize = state.BodySize
	finalizeInternalHTTPBinRequestLocked(state, state.Result)
}

func compactInternalHTTPBinFile(file *os.File, chunks []internalHTTPBinChunk, bodySize int) error {
	// 固定间距接收乱序分片。只有不同于常规分片大小的旧响应才需要移动数据。
	var buffer []byte
	var offset int64
	for seq, chunk := range chunks {
		slot := int64(seq) * internalHTTPBinChunkSize
		if chunk.size > 0 && offset != slot {
			if buffer == nil {
				buffer = make([]byte, internalHTTPBinChunkSize)
			}
			if _, err := file.ReadAt(buffer[:chunk.size], slot); err != nil {
				return err
			}
			if _, err := file.WriteAt(buffer[:chunk.size], offset); err != nil {
				return err
			}
		}
		offset += int64(chunk.size)
	}
	if buffer != nil {
		return file.Truncate(int64(bodySize))
	}
	return nil
}

func finalizeInternalHTTPBinRequest(state *internalHTTPBinRequestState, result internalHTTPBinResponse) {
	state.mu.Lock()
	defer state.mu.Unlock()
	finalizeInternalHTTPBinRequestLocked(state, result)
}

func finalizeInternalHTTPBinRequestLocked(state *internalHTTPBinRequestState, result internalHTTPBinResponse) {
	if state.Completed {
		return
	}
	state.Completed = true
	state.Result = result
	state.Chunks = nil
	state.ResponseFile = nil

	internalHTTPBinMu.Lock()
	removeInternalHTTPBinRequestLocked(state)
	internalHTTPBinMu.Unlock()

	close(state.Done)
}

func removeInternalHTTPBinRequestLocked(state *internalHTTPBinRequestState) {
	if internalHTTPBinRequests[state.RequestID] == state {
		delete(internalHTTPBinRequests, state.RequestID)
	}
	if requests := internalHTTPBinRequestsByConn[state.Conn]; requests[state.RequestID] == state {
		delete(requests, state.RequestID)
		if len(requests) == 0 {
			delete(internalHTTPBinRequestsByConn, state.Conn)
		}
	}
}

func maxInternalHTTPBinChunksForBody(bodySize int) uint32 {
	if bodySize <= 0 {
		return 0
	}
	chunks := (bodySize + internalHTTPBinChunkSize - 1) / internalHTTPBinChunkSize
	if chunks < 1 {
		chunks = 1
	}
	return uint32(chunks)
}

func extractSnapshotFailureReason(response internalHTTPBinResponse) string {
	if trimmed := strings.TrimSpace(response.Error); trimmed != "" {
		return trimmed
	}

	body := bytes.TrimSpace(response.Body)
	if len(body) > 0 {
		var payload map[string]interface{}
		if err := json.Unmarshal(body, &payload); err == nil {
			if value, ok := payload["error"].(string); ok && strings.TrimSpace(value) != "" {
				return strings.TrimSpace(value)
			}
			if value, ok := payload["message"].(string); ok && strings.TrimSpace(value) != "" {
				return strings.TrimSpace(value)
			}
		}
		if utf8.Valid(body) {
			if text := strings.TrimSpace(string(body)); text != "" {
				return text
			}
		}
	}

	if response.StatusCode > 0 {
		return fmt.Sprintf("HTTP %d", response.StatusCode)
	}
	return "request failed"
}
