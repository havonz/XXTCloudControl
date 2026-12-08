package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

const scriptLargeFileThreshold = 128 * 1024

var scriptStartWaitTimeout = 6 * time.Minute

const (
	scriptStartPhasePreparing       = "preparing"
	scriptStartPhaseWaitingTransfer = "waiting_transfer"
	scriptStartPhaseStarting        = "starting"

	scriptStartCancelReasonNoActive          = "没有活动启动流程"
	scriptStartCancelReasonNotCancelable     = "已不再可取消"
	scriptStartCancelReasonCodeNoActive      = "script.start.cancel.no_active"
	scriptStartCancelReasonCodeNotCancelable = "script.start.cancel.not_cancelable"
)

type scriptFileData struct {
	Path           string
	NormalizedPath string
	SourcePath     string
	Data           string
	Size           int64
	IsMainJSON     bool
}

type pendingScriptFetchRequest struct {
	requestID  string
	targetPath string
}

type scriptStartState struct {
	Active     bool   `json:"active"`
	Cancelable bool   `json:"cancelable"`
	Phase      string `json:"phase,omitempty"`
}

type scriptStartSession struct {
	connection             *SafeConn
	runPayload             []byte
	runPayloadPrepared     bool
	runName                string
	remainingFetchRequests map[string]string // requestID -> targetPath
	fetchRequestsByPath    map[string][]string
	generation             uint64
	state                  scriptStartState
}

type readyScriptStart struct {
	runPayload         []byte
	runPayloadPrepared bool
	runName            string
	generation         uint64
}

type scriptStartCancelResult struct {
	Canceled   bool
	Reason     string
	ReasonCode string
}

var scriptStartSessions = struct {
	sync.Mutex
	seq     uint64
	entries map[string]*scriptStartSession
}{
	entries: make(map[string]*scriptStartSession),
}

func buildScriptStartFetchIndexes(fetchRequests []pendingScriptFetchRequest) (map[string]string, map[string][]string) {
	if len(fetchRequests) == 0 {
		return nil, nil
	}

	remainingFetchRequests := make(map[string]string, len(fetchRequests))
	for _, fetchRequest := range fetchRequests {
		requestID := strings.TrimSpace(fetchRequest.requestID)
		targetPath := strings.TrimSpace(fetchRequest.targetPath)
		if requestID == "" || targetPath == "" {
			continue
		}
		remainingFetchRequests[requestID] = targetPath
	}
	if len(remainingFetchRequests) == 0 {
		return nil, nil
	}
	byPath := make(map[string][]string, len(remainingFetchRequests))
	for requestID, targetPath := range remainingFetchRequests {
		byPath[targetPath] = append(byPath[targetPath], requestID)
	}
	return remainingFetchRequests, byPath
}

func broadcastScriptStartState(deviceID string, state scriptStartState) {
	controllerList := snapshotControllerConns()
	if len(controllerList) == 0 {
		return
	}

	msg := Message{
		Type: "script/start/state",
		Body: gin.H{
			"udid":       deviceID,
			"active":     state.Active,
			"cancelable": state.Cancelable,
			"phase":      state.Phase,
		},
	}

	data, err := json.Marshal(msg)
	if err != nil {
		return
	}

	for _, conn := range controllerList {
		writeTextMessageAsync(conn, data)
	}
}

func createScriptStartSession(
	deviceID string,
	runPayload []byte,
	runPayloadPrepared bool,
	runName string,
	phase string,
	fetchRequests []pendingScriptFetchRequest,
	bound ...*SafeConn,
) (uint64, bool) {
	if deviceID == "" {
		return 0, false
	}
	remainingFetchRequests, fetchRequestsByPath := buildScriptStartFetchIndexes(fetchRequests)
	if len(fetchRequests) > 0 && len(remainingFetchRequests) == 0 {
		return 0, false
	}

	session := &scriptStartSession{
		runPayload:             append([]byte(nil), runPayload...),
		runPayloadPrepared:     runPayloadPrepared,
		runName:                runName,
		remainingFetchRequests: remainingFetchRequests,
		fetchRequestsByPath:    fetchRequestsByPath,
		state: scriptStartState{
			Active:     true,
			Cancelable: true,
			Phase:      phase,
		},
	}

	if len(bound) > 0 {
		session.connection = bound[0]
	}
	scriptStartSessions.Lock()
	current := scriptStartSessions.entries[deviceID]
	if current != nil && current.state.Active {
		scriptStartSessions.Unlock()
		return 0, false
	}
	scriptStartSessions.seq++
	session.generation = scriptStartSessions.seq
	scriptStartSessions.entries[deviceID] = session
	generation := session.generation
	state := session.state
	scriptStartSessions.Unlock()

	broadcastScriptStartState(deviceID, state)

	if len(fetchRequests) > 0 && scriptStartWaitTimeout > 0 {
		go func(device string, gen uint64, wait time.Duration) {
			time.Sleep(wait)

			scriptStartSessions.Lock()
			current := scriptStartSessions.entries[device]
			if current == nil || current.generation != gen || len(current.remainingFetchRequests) == 0 {
				scriptStartSessions.Unlock()
				return
			}
			delete(scriptStartSessions.entries, device)
			scriptStartSessions.Unlock()

			broadcastScriptStartState(device, scriptStartState{})
			broadcastDeviceMessage(device, "device.script.start_transfer_timeout", nil)
		}(deviceID, generation, scriptStartWaitTimeout)
	}

	return generation, true
}

func updateScriptStartSessionPhase(deviceID string, generation uint64, phase string, cancelable bool) bool {
	if deviceID == "" {
		return false
	}
	scriptStartSessions.Lock()
	current := scriptStartSessions.entries[deviceID]
	if current == nil || current.generation != generation || !current.state.Active {
		scriptStartSessions.Unlock()
		return false
	}
	if current.state.Phase == phase && current.state.Cancelable == cancelable {
		scriptStartSessions.Unlock()
		return true
	}
	current.state.Phase = phase
	current.state.Cancelable = cancelable
	state := current.state
	scriptStartSessions.Unlock()

	broadcastScriptStartState(deviceID, state)
	return true
}

func snapshotScriptStartStates(deviceIDs []string) map[string]scriptStartState {
	scriptStartSessions.Lock()
	defer scriptStartSessions.Unlock()

	states := make(map[string]scriptStartState)
	if len(deviceIDs) == 0 {
		for deviceID, session := range scriptStartSessions.entries {
			if session == nil || !session.state.Active {
				continue
			}
			states[deviceID] = session.state
		}
		return states
	}

	for _, deviceID := range deviceIDs {
		session := scriptStartSessions.entries[deviceID]
		if session == nil || !session.state.Active {
			continue
		}
		states[deviceID] = session.state
	}
	return states
}

func clearScriptStartSession(deviceID string) bool {
	if deviceID == "" {
		return false
	}
	scriptStartSessions.Lock()
	if _, exists := scriptStartSessions.entries[deviceID]; !exists {
		scriptStartSessions.Unlock()
		return false
	}
	delete(scriptStartSessions.entries, deviceID)
	scriptStartSessions.Unlock()

	broadcastScriptStartState(deviceID, scriptStartState{})
	return true
}

func clearScriptStartSessionIfGeneration(deviceID string, generation uint64) bool {
	if deviceID == "" {
		return false
	}
	scriptStartSessions.Lock()
	current := scriptStartSessions.entries[deviceID]
	if current == nil || current.generation != generation {
		scriptStartSessions.Unlock()
		return false
	}
	delete(scriptStartSessions.entries, deviceID)
	scriptStartSessions.Unlock()

	broadcastScriptStartState(deviceID, scriptStartState{})
	return true
}

func cancelScriptStartSession(deviceID string) scriptStartCancelResult {
	if deviceID == "" {
		return scriptStartCancelFailure(scriptStartCancelReasonCodeNoActive)
	}
	scriptStartSessions.Lock()
	current := scriptStartSessions.entries[deviceID]
	if current == nil || !current.state.Active {
		scriptStartSessions.Unlock()
		return scriptStartCancelFailure(scriptStartCancelReasonCodeNoActive)
	}
	if !current.state.Cancelable {
		scriptStartSessions.Unlock()
		return scriptStartCancelFailure(scriptStartCancelReasonCodeNotCancelable)
	}
	delete(scriptStartSessions.entries, deviceID)
	scriptStartSessions.Unlock()

	broadcastScriptStartState(deviceID, scriptStartState{})
	return scriptStartCancelResult{Canceled: true}
}

func scriptStartCancelFailure(reasonCode string) scriptStartCancelResult {
	reason := scriptStartCancelReasonNoActive
	if reasonCode == scriptStartCancelReasonCodeNotCancelable {
		reason = scriptStartCancelReasonNotCancelable
	}
	return scriptStartCancelResult{Reason: reason, ReasonCode: reasonCode}
}

func failScriptStartSession(deviceID string, generation uint64, messageCode string) {
	if clearScriptStartSessionIfGeneration(deviceID, generation) {
		broadcastDeviceMessage(deviceID, messageCode, nil)
	}
}

func startScriptOnDevice(
	deviceID string,
	generation uint64,
	runPayload []byte,
	runPayloadPrepared bool,
	runName string,
	delay time.Duration,
) {
	go func() {
		if delay > 0 {
			time.Sleep(delay)
		}

		mu.RLock()
		conn, exists := deviceLinks[deviceID]
		mu.RUnlock()
		scriptStartSessions.Lock()
		entry := scriptStartSessions.entries[deviceID]
		current := entry != nil && entry.generation == generation && entry.state.Active
		sameConn := current && (entry.connection == nil || entry.connection == conn)
		scriptStartSessions.Unlock()
		if !current {
			return
		}
		if !exists || !sameConn {
			failScriptStartSession(deviceID, generation, "device.script.start_device_offline")
			return
		}

		if !runPayloadPrepared {
			var err error
			runPayload, err = json.Marshal(Message{
				Type: "script/run",
				Body: gin.H{
					"name": runName,
				},
			})
			if err != nil {
				failScriptStartSession(deviceID, generation, "device.script.start_send_failed")
				return
			}
		}
		err := conn.writeAndWait(websocketWrite{
			messageType: websocket.TextMessage,
			payloads:    [][]byte{runPayload},
			beforeWrite: func() error {
				// 排队等待文件发送期间仍允许取消；只有真正开始写启动命令时才锁定本次启动。
				if !updateScriptStartSessionPhase(deviceID, generation, scriptStartPhaseStarting, false) {
					return errors.New("script start canceled before send")
				}
				return nil
			},
		})
		if err != nil {
			failScriptStartSession(deviceID, generation, "device.script.start_send_failed")
			return
		}
		if !clearScriptStartSessionIfGeneration(deviceID, generation) {
			return
		}

		broadcastDeviceMessage(deviceID, "device.script.started", nil)
	}()
}

// resolveAndCompletePendingFetch locates a pending fetch request in the session
// (by requestID directly, or by targetPath reverse-lookup) and marks it complete.
func resolveAndCompletePendingFetch(
	deviceID string,
	requestID string,
	targetPath string,
	success bool,
	errMsg string,
) (ready *readyScriptStart, cancelMsg string, handled bool) {
	scriptStartSessions.Lock()
	entry := scriptStartSessions.entries[deviceID]
	if entry == nil {
		scriptStartSessions.Unlock()
		return nil, "", false
	}

	resolvedID := requestID
	resolvedPath := ""
	pathIndex := 0
	if resolvedID != "" {
		var exists bool
		resolvedPath, exists = entry.remainingFetchRequests[resolvedID]
		if !exists {
			scriptStartSessions.Unlock()
			return nil, "", false
		}
		pathIndex = slices.Index(entry.fetchRequestsByPath[resolvedPath], resolvedID)
	} else {
		requests := entry.fetchRequestsByPath[targetPath]
		if len(requests) == 0 {
			scriptStartSessions.Unlock()
			return nil, "", false
		}
		pathIndex = len(requests) - 1
		resolvedID, resolvedPath = requests[pathIndex], targetPath
	}

	if !success {
		delete(scriptStartSessions.entries, deviceID)
		scriptStartSessions.Unlock()

		broadcastScriptStartState(deviceID, scriptStartState{})

		errMsg = strings.TrimSpace(errMsg)
		if resolvedPath != "" {
			if errMsg == "" {
				return nil, resolvedPath, true
			}
			return nil, fmt.Sprintf("%s (%s)", errMsg, resolvedPath), true
		}
		return nil, errMsg, true
	}

	delete(entry.remainingFetchRequests, resolvedID)
	requests := entry.fetchRequestsByPath[resolvedPath]
	if len(requests) == 1 {
		delete(entry.fetchRequestsByPath, resolvedPath)
	} else {
		// ACKs with a request ID can complete out of order. A legacy ACK can match any request for this path.
		last := len(requests) - 1
		requests[pathIndex] = requests[last]
		requests[last] = ""
		entry.fetchRequestsByPath[resolvedPath] = requests[:last]
	}
	if len(entry.remainingFetchRequests) > 0 {
		scriptStartSessions.Unlock()
		return nil, "", true
	}

	entry.state.Phase = scriptStartPhaseStarting
	state := entry.state
	ready = &readyScriptStart{
		runPayload:         append([]byte(nil), entry.runPayload...),
		runPayloadPrepared: entry.runPayloadPrepared,
		runName:            entry.runName,
		generation:         entry.generation,
	}
	scriptStartSessions.Unlock()

	broadcastScriptStartState(deviceID, state)

	return ready, "", true
}

func completePendingScriptStart(
	deviceID string,
	requestID string,
	success bool,
	errMsg string,
) (ready *readyScriptStart, cancelMsg string, handled bool) {
	if deviceID == "" || requestID == "" {
		return nil, "", false
	}
	return resolveAndCompletePendingFetch(deviceID, requestID, "", success, errMsg)
}

func completePendingScriptStartByTargetPath(
	deviceID string,
	targetPath string,
	success bool,
	errMsg string,
) (ready *readyScriptStart, cancelMsg string, handled bool) {
	if deviceID == "" || targetPath == "" {
		return nil, "", false
	}
	return resolveAndCompletePendingFetch(deviceID, "", targetPath, success, errMsg)
}

func clearPendingScriptStart(deviceID string) {
	clearScriptStartSession(deviceID)
}

func hasPendingScriptStart(deviceID string) bool {
	if deviceID == "" {
		return false
	}
	scriptStartSessions.Lock()
	entry := scriptStartSessions.entries[deviceID]
	exists := entry != nil && entry.state.Active && len(entry.remainingFetchRequests) > 0
	scriptStartSessions.Unlock()
	return exists
}

func handleTransferFetchCompletionForScriptStart(deviceID string, body interface{}) {
	bodyMap, ok := body.(map[string]interface{})
	if !ok {
		return
	}

	requestID, _ := bodyMap["requestId"].(string)
	if strings.TrimSpace(requestID) == "" {
		requestID, _ = bodyMap["requestID"].(string)
	}
	requestID = strings.TrimSpace(requestID)

	targetPath, _ := bodyMap["targetPath"].(string)
	targetPath = strings.TrimSpace(targetPath)

	success := false
	switch value := bodyMap["success"].(type) {
	case bool:
		success = value
	case string:
		success = strings.EqualFold(value, "true")
	case float64:
		success = value != 0
	}

	errMsg := ""
	if value, ok := bodyMap["error"].(string); ok {
		errMsg = value
	}

	var (
		ready     *readyScriptStart
		cancelMsg string
		handled   bool
	)
	if requestID != "" {
		ready, cancelMsg, handled = completePendingScriptStart(deviceID, requestID, success, errMsg)
	} else if targetPath != "" {
		// Backward compatibility: legacy clients do not send requestId.
		ready, cancelMsg, handled = completePendingScriptStartByTargetPath(deviceID, targetPath, success, errMsg)
	}
	if !handled {
		return
	}

	if cancelMsg != "" {
		broadcastDeviceMessageWithDetail(deviceID, "device.script.start_transfer_failed", nil, cancelMsg)
		return
	}

	if ready == nil {
		return
	}

	broadcastDeviceMessage(deviceID, "device.script.large_transfer_complete", nil)
	startScriptOnDevice(deviceID, ready.generation, ready.runPayload, ready.runPayloadPrepared, ready.runName, ScriptStartDelay)
}

func normalizeScriptPath(path string) string {
	return strings.ReplaceAll(path, "\\", "/")
}

type resolvedScriptPath struct {
	absPath        string
	normalizedName string
}

func resolveScriptPath(rawName string) (resolvedScriptPath, error) {
	name := strings.TrimSpace(rawName)
	if name == "" {
		return resolvedScriptPath{}, fmt.Errorf("script name is required")
	}

	// Reuse shared relative path sanitizer to block traversal and absolute paths.
	safeName, err := sanitizeRelativeItemPath(name)
	if err != nil {
		return resolvedScriptPath{}, fmt.Errorf("invalid script name")
	}

	absPath, err := validatePath("scripts", safeName)
	if err != nil {
		return resolvedScriptPath{}, fmt.Errorf("invalid script name")
	}

	return resolvedScriptPath{
		absPath:        absPath,
		normalizedName: normalizeScriptPath(safeName),
	}, nil
}

func isMainJSONPath(path string) bool {
	normalized := normalizeScriptPath(path)
	return normalized == "lua/scripts/main.json" || strings.HasSuffix(normalized, "/main.json")
}

func cloneScriptFileDataSlice(src []scriptFileData) []scriptFileData {
	if len(src) == 0 {
		return nil
	}
	dst := make([]scriptFileData, len(src))
	copy(dst, src)
	return dst
}

func scriptPackageCacheKey(scriptRootPath string, scriptName string, isDir bool, isPiled bool) string {
	return fmt.Sprintf("%s\x00%s\x00%t\x00%t", scriptRootPath, scriptName, isDir, isPiled)
}

func appendScriptSourceFile(files []scriptFileData, targetPath string, sourcePath string, size int64) []scriptFileData {
	normalizedPath := normalizeScriptPath(targetPath)
	return append(files, scriptFileData{
		Path:           targetPath,
		NormalizedPath: normalizedPath,
		SourcePath:     sourcePath,
		Size:           size,
		IsMainJSON:     isMainJSONPath(normalizedPath),
	})
}

// walkScriptFiles visits files under scriptRootPath.
// Directory symlinks are skipped; file symlinks are treated as files (using resolved metadata).
func walkScriptFiles(scriptRootPath string, visit func(path string, info os.FileInfo) error) error {
	rootInfo, err := os.Stat(scriptRootPath)
	if err != nil {
		return err
	}
	if !rootInfo.IsDir() {
		return fmt.Errorf("script root is not a directory: %s", scriptRootPath)
	}

	var walkDir func(dirPath string) error
	walkDir = func(dirPath string) error {
		entries, readErr := os.ReadDir(dirPath)
		if readErr != nil {
			return readErr
		}

		for _, entry := range entries {
			entryPath := filepath.Join(dirPath, entry.Name())
			lstatInfo, lstatErr := os.Lstat(entryPath)
			if lstatErr != nil {
				return lstatErr
			}

			if lstatInfo.Mode()&os.ModeSymlink != 0 {
				resolvedInfo, statErr := os.Stat(entryPath)
				if statErr != nil {
					return statErr
				}
				if resolvedInfo.IsDir() {
					// Skip nested directory symlinks to avoid traversing outside trees.
					continue
				}
				if err := visit(entryPath, resolvedInfo); err != nil {
					return err
				}
				continue
			}

			if lstatInfo.IsDir() {
				if err := walkDir(entryPath); err != nil {
					return err
				}
				continue
			}

			if err := visit(entryPath, lstatInfo); err != nil {
				return err
			}
		}

		return nil
	}

	return walkDir(scriptRootPath)
}

func scanScriptFilesForPackage(scriptRootPath string, scriptName string, isDir bool, isPiled bool) (string, []scriptFileData, error) {
	signatureHash := sha256.New()
	writePart := func(value string) {
		_, _ = signatureHash.Write([]byte(value))
		_, _ = signatureHash.Write([]byte{0})
	}

	files := make([]scriptFileData, 0)
	if !isDir {
		info, err := os.Stat(scriptRootPath)
		if err != nil {
			return "", nil, err
		}
		writePart("file")
		writePart(strconv.FormatInt(info.Size(), 10))
		writePart(strconv.FormatInt(info.ModTime().UnixNano(), 10))
		files = appendScriptSourceFile(files, "lua/scripts/"+scriptName, scriptRootPath, info.Size())
		return hex.EncodeToString(signatureHash.Sum(nil)), files, nil
	}

	walkErr := walkScriptFiles(scriptRootPath, func(path string, info os.FileInfo) error {
		relPath, relErr := filepath.Rel(scriptRootPath, path)
		if relErr != nil {
			return relErr
		}
		normalizedRelPath := normalizeScriptPath(relPath)
		writePart(normalizedRelPath)
		writePart(strconv.FormatInt(info.Size(), 10))
		writePart(strconv.FormatInt(info.ModTime().UnixNano(), 10))

		targetPath := normalizedRelPath
		if !isPiled {
			targetPath = "lua/scripts/" + scriptName + "/" + normalizedRelPath
		}

		files = appendScriptSourceFile(files, targetPath, path, info.Size())
		return nil
	})
	if walkErr != nil {
		return "", nil, walkErr
	}

	return hex.EncodeToString(signatureHash.Sum(nil)), files, nil
}

func collectScannedScriptFiles(scannedFiles []scriptFileData) ([]scriptFileData, error) {
	filesToSend := make([]scriptFileData, len(scannedFiles))
	copy(filesToSend, scannedFiles)
	for i := range filesToSend {
		if filesToSend[i].Size >= scriptLargeFileThreshold {
			continue
		}

		content, err := os.ReadFile(filesToSend[i].SourcePath)
		if err != nil {
			return nil, err
		}
		filesToSend[i].Data = base64.StdEncoding.EncodeToString(content)
	}
	return filesToSend, nil
}

func collectScriptFilesCached(scriptRootPath string, scriptName string, isDir bool, isPiled bool) ([]scriptFileData, error) {
	cacheKey := scriptPackageCacheKey(scriptRootPath, scriptName, isDir, isPiled)
	return scriptPackageCache.collect(cacheKey, func() (string, []scriptFileData, error) {
		return scanScriptFilesForPackage(scriptRootPath, scriptName, isDir, isPiled)
	})
}

func getSelectableScriptPath(basePath string, name string, isDir bool) (string, bool) {
	fullPath := filepath.Join(basePath, name)

	if !isDir {
		ext := strings.ToLower(filepath.Ext(name))
		if ext == ".lua" || ext == ".xxt" {
			return name, true
		}
		return "", false
	}

	// Directory: check if it's a .xpp
	if strings.ToLower(filepath.Ext(name)) == ".xpp" {
		return name, true
	}

	// Directory: check if it's a piled script with lua/scripts/main.lua or main.xxt
	mainLua := filepath.Join(fullPath, "lua", "scripts", "main.lua")
	if _, err := os.Stat(mainLua); err == nil {
		return "main.lua", true
	}
	mainXxt := filepath.Join(fullPath, "lua", "scripts", "main.xxt")
	if _, err := os.Stat(mainXxt); err == nil {
		return "main.xxt", true
	}

	return "", false
}

func calculateLargeFileMD5(largeFiles []scriptFileData, knownHashes map[string]string) map[string]md5Result {
	largeFileMD5 := make(map[string]md5Result, len(largeFiles))
	var paths []string
	for _, f := range largeFiles {
		if _, exists := largeFileMD5[f.SourcePath]; exists {
			continue
		}
		if hash, ok := knownHashes[f.SourcePath]; ok {
			largeFileMD5[f.SourcePath] = md5Result{hash: hash}
			continue
		}
		largeFileMD5[f.SourcePath] = md5Result{}
		paths = append(paths, f.SourcePath)
	}
	for i, result := range md5Cache.getBatch(paths) {
		path := paths[i]
		if result.err != nil {
			fmt.Printf("❌ Failed to calculate MD5 for %s: %v\n", path, result.err)
		}
		largeFileMD5[path] = result
	}
	return largeFileMD5
}

func buildFilePutPayload(path string, data string) ([]byte, error) {
	return json.Marshal(Message{
		Type: "file/put",
		Body: gin.H{
			"path": path,
			"data": data,
		},
	})
}

func resolveEntryIsDir(basePath string, entry os.DirEntry) bool {
	if entry.IsDir() {
		return true
	}
	// Follow symlink targets so linked script directories can be selectable.
	info, err := os.Stat(filepath.Join(basePath, entry.Name()))
	if err != nil {
		return false
	}
	return info.IsDir()
}

// selectableScriptsHandler handles GET /api/scripts/selectable
// Returns a list of scripts with name (display name) and path (actual script to select)
// For piled scripts, path is "main.lua" or "main.xxt" depending on entry point
func selectableScriptsHandler(c *gin.Context) {
	scriptsDir := filepath.Join(serverConfig.DataDir, "scripts")

	if _, err := os.Stat(scriptsDir); os.IsNotExist(err) {
		c.JSON(http.StatusOK, gin.H{"scripts": []gin.H{}})
		return
	}

	entries, err := os.ReadDir(scriptsDir)
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to read scripts directory")
		return
	}

	type ScriptEntry struct {
		Name string `json:"name"` // Display name (file or folder name)
		Path string `json:"path"` // Actual script path to select
	}

	selectableScripts := make([]ScriptEntry, 0)
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}

		scriptPath, selectable := getSelectableScriptPath(scriptsDir, name, resolveEntryIsDir(scriptsDir, entry))
		if !selectable {
			continue
		}

		selectableScripts = append(selectableScripts, ScriptEntry{
			Name: name,
			Path: scriptPath,
		})
	}

	c.JSON(http.StatusOK, gin.H{"scripts": selectableScripts})
}

// resolveDeviceScriptConfig gets the script config for a device based on group membership
// Rules:
// 1. If selectedGroups contains "__all__" -> return nil (use global config)
// 2. Find the first group (by sortOrder) that contains the device and has config for this script
// 3. If no config found -> return nil (use global config)
func resolveDeviceScriptConfig(udid string, scriptName string, selectedGroups []string) map[string]interface{} {
	for _, gid := range selectedGroups {
		if gid == "__all__" {
			return nil
		}
	}

	if len(selectedGroups) == 0 {
		return nil
	}

	// Acquire locks in consistent order to prevent deadlock
	deviceGroupsMu.RLock()
	defer deviceGroupsMu.RUnlock()
	groupScriptConfigsMu.RLock()
	defer groupScriptConfigsMu.RUnlock()

	selectedSet := make(map[string]bool)
	for _, gid := range selectedGroups {
		selectedSet[gid] = true
	}

	for _, group := range deviceGroups {
		if !selectedSet[group.ID] {
			continue
		}

		deviceInGroup := false
		for _, dID := range group.DeviceIDs {
			if dID == udid {
				deviceInGroup = true
				break
			}
		}

		if !deviceInGroup {
			continue
		}

		if scripts, ok := groupScriptConfigs[group.ID]; ok {
			if config, ok := scripts[scriptName]; ok {
				return config
			}
		}
	}

	return nil
}

// buildDeviceScriptConfigIndex precomputes script config lookup for selected devices.
// It preserves resolveDeviceScriptConfig priority semantics:
// the first selected group (by current deviceGroups order) that contains a device and
// has config for the script wins.
func buildDeviceScriptConfigIndex(scriptName string, selectedGroups []string) map[string]map[string]interface{} {
	for _, gid := range selectedGroups {
		if gid == "__all__" {
			return nil
		}
	}
	if len(selectedGroups) == 0 {
		return nil
	}

	selectedSet := make(map[string]struct{}, len(selectedGroups))
	for _, gid := range selectedGroups {
		selectedSet[gid] = struct{}{}
	}

	deviceToConfig := make(map[string]map[string]interface{})

	// Acquire locks in consistent order to prevent deadlock.
	deviceGroupsMu.RLock()
	defer deviceGroupsMu.RUnlock()
	groupScriptConfigsMu.RLock()
	defer groupScriptConfigsMu.RUnlock()

	for _, group := range deviceGroups {
		if _, ok := selectedSet[group.ID]; !ok {
			continue
		}

		scripts, ok := groupScriptConfigs[group.ID]
		if !ok {
			continue
		}
		config, ok := scripts[scriptName]
		if !ok {
			continue
		}

		for _, deviceID := range group.DeviceIDs {
			// First matched group wins.
			if _, exists := deviceToConfig[deviceID]; !exists {
				deviceToConfig[deviceID] = config
			}
		}
	}

	return deviceToConfig
}

// snapshotDeviceConns copies currently connected device sockets for target devices.
// This avoids holding the global device mutex while doing heavy per-device work.
func snapshotDeviceConns(ctx context.Context, deviceIDs []string) map[string]*SafeConn {
	source, pinned := ctx.Value(mcpStageKey{}).(mcpDistributionSource)
	conns := make(map[string]*SafeConn, len(deviceIDs))
	mu.RLock()
	for _, udid := range deviceIDs {
		if conn, exists := deviceLinks[udid]; exists && (!pinned || source.targets[udid] == conn) {
			conns[udid] = conn
		}
	}
	mu.RUnlock()
	return conns
}

// scriptSendRequest is the shared request type for send and send-and-start handlers.
type scriptSendRequest struct {
	Devices        []string `json:"devices"`
	Name           string   `json:"name"`
	SelectedGroups []string `json:"selectedGroups"`
	ServerBaseUrl  string   `json:"serverBaseUrl"`
}

// buildMergedMainJSON merges a group config into a main.json template,
// returning the base64-encoded result. Pure function with no shared state.
func buildMergedMainJSON(template map[string]interface{}, groupConfig map[string]interface{}) (string, bool) {
	if template == nil || groupConfig == nil {
		return "", false
	}

	mergedObj := make(map[string]interface{}, len(template))
	for k, v := range template {
		mergedObj[k] = v
	}

	configObj := make(map[string]interface{}, len(groupConfig))
	if existingConfig, ok := template["Config"].(map[string]interface{}); ok {
		for k, v := range existingConfig {
			configObj[k] = v
		}
	}
	for k, v := range groupConfig {
		configObj[k] = v
	}
	mergedObj["Config"] = configObj

	newJSON, err := json.Marshal(mergedObj)
	if err != nil {
		return "", false
	}
	return base64.StdEncoding.EncodeToString(newJSON), true
}

func scriptConfigMapValue(value interface{}) map[string]interface{} {
	if value == nil {
		return nil
	}
	if typed, ok := value.(map[string]interface{}); ok {
		return typed
	}
	return nil
}

func mergeScriptConfig(base map[string]interface{}, override map[string]interface{}) map[string]interface{} {
	merged := make(map[string]interface{})
	for key, value := range base {
		merged[key] = value
	}
	for key, value := range override {
		merged[key] = value
	}
	return merged
}

func scriptConfigNumberIndex(value interface{}) (int, bool) {
	switch typed := value.(type) {
	case int:
		return typed, true
	case int64:
		return int(typed), true
	case float64:
		index := int(typed)
		return index, typed == float64(index)
	case json.Number:
		index, err := strconv.Atoi(typed.String())
		return index, err == nil
	default:
		return 0, false
	}
}

func scriptConfigComboOptions(item map[string]interface{}) []string {
	switch raw := item["item"].(type) {
	case []interface{}:
		options := make([]string, 0, len(raw))
		for _, entry := range raw {
			options = append(options, fmt.Sprint(entry))
		}
		return options
	case []string:
		return append([]string(nil), raw...)
	default:
		return nil
	}
}

func scriptConfigComboOptionText(item map[string]interface{}, index int) string {
	options := scriptConfigComboOptions(item)
	if index <= 0 || index > len(options) {
		return ""
	}
	return options[index-1]
}

func scriptConfigEffectiveEditText(item map[string]interface{}, config map[string]interface{}, caption string) string {
	if value, ok := config[caption]; ok {
		if value == nil {
			return ""
		}
		if text, ok := value.(string); ok {
			return text
		}
		return fmt.Sprint(value)
	}
	if text, ok := item["text"].(string); ok {
		return text
	}
	return ""
}

func scriptConfigEffectiveComboText(item map[string]interface{}, config map[string]interface{}, caption string) string {
	if value, ok := config[caption]; ok {
		if value == nil {
			return ""
		}
		if text, ok := value.(string); ok {
			return text
		}
		if index, ok := scriptConfigNumberIndex(value); ok {
			return scriptConfigComboOptionText(item, index)
		}
		if objectValue, ok := value.(map[string]interface{}); ok {
			if index, ok := scriptConfigNumberIndex(objectValue["select"]); ok && index > 0 {
				return scriptConfigComboOptionText(item, index)
			}
			if text, ok := objectValue["text"].(string); ok {
				return text
			}
			return ""
		}
		return fmt.Sprint(value)
	}
	if index, ok := scriptConfigNumberIndex(item["select"]); ok && index > 0 {
		return scriptConfigComboOptionText(item, index)
	}
	if item["canEdit"] == true {
		if text, ok := item["text"].(string); ok {
			return text
		}
	}
	return ""
}

func validateScriptTextConfigItem(item map[string]interface{}, config map[string]interface{}) error {
	itemType := strings.TrimSpace(fmt.Sprint(item["type"]))
	if itemType != "Edit" && itemType != "ComboBox" {
		return nil
	}
	if itemType == "ComboBox" && item["canEdit"] != true {
		return nil
	}

	// 前端以原始标题作为配置键，裁剪空白仅用于错误提示。
	captionKey := fmt.Sprint(item["caption"])
	caption := strings.TrimSpace(captionKey)
	if caption == "" {
		caption = itemType
	}

	value := ""
	if itemType == "ComboBox" {
		value = scriptConfigEffectiveComboText(item, config, captionKey)
	} else {
		value = scriptConfigEffectiveEditText(item, config, captionKey)
	}

	if item["nonEmpty"] == true && value == "" {
		return fmt.Errorf("script config field cannot be empty: %s", caption)
	}

	pattern, _ := item["validationRegex"].(string)
	if pattern == "" {
		return nil
	}
	regex, err := regexp.Compile("^(?:" + pattern + ")$")
	if err != nil {
		return fmt.Errorf("script config regex is invalid: %s", caption)
	}
	if !regex.MatchString(value) {
		if message, ok := item["patternMessage"].(string); ok && message != "" {
			return errors.New(message)
		}
		return fmt.Errorf("script config field format is invalid: %s", caption)
	}
	return nil
}

func validateScriptMainConfig(mainObj map[string]interface{}, config map[string]interface{}) error {
	uiItems, ok := mainObj["UI"].([]interface{})
	if !ok {
		return nil
	}
	for _, rawItem := range uiItems {
		item, ok := rawItem.(map[string]interface{})
		if !ok {
			continue
		}
		if err := validateScriptTextConfigItem(item, config); err != nil {
			return err
		}
	}
	return nil
}

func loadScriptMainJSONForValidation(readFile func(string) ([]byte, error), scriptPath string) (map[string]interface{}, bool, error) {
	mainJSONPath := filepath.Join(scriptPath, "lua", "scripts", "main.json")
	data, err := readFile(mainJSONPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, false, nil
		}
		return nil, false, err
	}

	var mainObj map[string]interface{}
	if err := json.Unmarshal(data, &mainObj); err != nil {
		return nil, true, err
	}
	return mainObj, true, nil
}

func validateScriptRequestConfig(readFile func(string) ([]byte, error), scriptPath string, devices []string, configIndex map[string]map[string]interface{}) error {
	mainObj, exists, err := loadScriptMainJSONForValidation(readFile, scriptPath)
	if err != nil {
		if exists {
			return fmt.Errorf("failed to parse main.json")
		}
		return err
	}
	if !exists {
		return nil
	}

	baseConfig := scriptConfigMapValue(mainObj["Config"])
	if len(devices) == 0 {
		return validateScriptMainConfig(mainObj, baseConfig)
	}

	validated := make(map[string]struct{})
	seenConfigs := make(map[uintptr]struct{})
	for _, udid := range devices {
		groupConfig := configIndex[udid]
		// 同组设备共享配置实例，先跳过重复引用，避免为去重反复合并和序列化。
		configID := reflect.ValueOf(groupConfig).Pointer()
		if _, ok := seenConfigs[configID]; ok {
			continue
		}
		seenConfigs[configID] = struct{}{}
		effectiveConfig := baseConfig
		if groupConfig != nil {
			effectiveConfig = mergeScriptConfig(baseConfig, groupConfig)
		}
		keyData, _ := json.Marshal(effectiveConfig)
		key := string(keyData)
		if _, ok := validated[key]; ok {
			continue
		}
		if err := validateScriptMainConfig(mainObj, effectiveConfig); err != nil {
			return err
		}
		validated[key] = struct{}{}
	}
	return nil
}

// scriptFileSender caches per-send payloads and handles main.json config merging.
type scriptFileSender struct {
	files             []scriptFileData
	deviceConfigIndex map[string]map[string]interface{}

	basePutPayloadCache   map[string][]byte
	mergedPutPayloadCache map[string][]byte
	groupConfigKeyCache   map[uintptr]string
	groupConfigKeySeq     int
	mainJSONTemplates     map[string]map[string]interface{}
	mainJSONParsed        map[string]bool
}

func newScriptFileSender(files []scriptFileData, configIndex map[string]map[string]interface{}) *scriptFileSender {
	return &scriptFileSender{
		files:                 files,
		deviceConfigIndex:     configIndex,
		basePutPayloadCache:   make(map[string][]byte, len(files)),
		mergedPutPayloadCache: make(map[string][]byte),
		groupConfigKeyCache:   make(map[uintptr]string),
		mainJSONTemplates:     make(map[string]map[string]interface{}),
		mainJSONParsed:        make(map[string]bool),
	}
}

func (s *scriptFileSender) groupConfigKey(groupConfig map[string]interface{}) string {
	if groupConfig == nil {
		return ""
	}
	ptr := reflect.ValueOf(groupConfig).Pointer()
	if key, ok := s.groupConfigKeyCache[ptr]; ok {
		return key
	}
	s.groupConfigKeySeq++
	key := strconv.Itoa(s.groupConfigKeySeq)
	s.groupConfigKeyCache[ptr] = key
	return key
}

func (s *scriptFileSender) parseMainJSONTemplate(pathKey string, encoded string) map[string]interface{} {
	if s.mainJSONParsed[pathKey] {
		return s.mainJSONTemplates[pathKey]
	}
	s.mainJSONParsed[pathKey] = true

	rawJSON, decodeErr := base64.StdEncoding.DecodeString(encoded)
	if decodeErr != nil {
		return nil
	}
	var mainObj map[string]interface{}
	if err := json.Unmarshal(rawJSON, &mainObj); err != nil {
		return nil
	}
	s.mainJSONTemplates[pathKey] = mainObj
	return mainObj
}

func (s *scriptFileSender) smallFilePayload(f scriptFileData, groupConfig map[string]interface{}, configKey string) []byte {
	if !f.IsMainJSON || groupConfig == nil {
		payload, ok := s.basePutPayloadCache[f.Path]
		if !ok {
			encoded, buildErr := buildFilePutPayload(f.Path, f.Data)
			if buildErr != nil {
				return nil
			}
			payload = encoded
			s.basePutPayloadCache[f.Path] = payload
		}
		return payload
	}

	cacheKey := ""
	if configKey != "" {
		cacheKey = f.NormalizedPath + "|" + configKey
		if cachedPayload, ok := s.mergedPutPayloadCache[cacheKey]; ok {
			return cachedPayload
		}
	}

	finalData := f.Data
	template := s.parseMainJSONTemplate(f.NormalizedPath, f.Data)
	if mergedData, ok := buildMergedMainJSON(template, groupConfig); ok {
		finalData = mergedData
	}

	payload, buildErr := buildFilePutPayload(f.Path, finalData)
	if buildErr != nil {
		return nil
	}
	if cacheKey != "" {
		s.mergedPutPayloadCache[cacheKey] = payload
	}
	return payload
}

// sendSmallFilesToConn sends all small files to a specific device connection.
func (s *scriptFileSender) sendSmallFilesToConn(conn *SafeConn, udid string) error {
	if conn == nil {
		return errors.New("device not connected")
	}
	groupConfig := s.deviceConfigIndex[udid]
	configKey := s.groupConfigKey(groupConfig)
	payloads := make([][]byte, 0, len(s.files))
	batchID := uuid.NewString()
	requestIDs := make([]string, 0, len(s.files))
	defer func() {
		for _, requestID := range requestIDs {
			finishDeviceFileTransfer(requestID)
		}
	}()
	for index, f := range s.files {
		if f.Size >= scriptLargeFileThreshold {
			continue
		}
		requestID := batchID + ":" + strconv.Itoa(index)
		if err := beginDeviceFileTransfer(udid, f.Path, requestID, "download", time.Now().Add(defaultTransferTokenTTL)); err != nil {
			return err
		}
		requestIDs = append(requestIDs, requestID)
		if payload := s.smallFilePayload(f, groupConfig, configKey); payload != nil {
			payloads = append(payloads, payload)
		}
	}
	// 大量小文件属于同一次分发，合并入队以免正常脚本包耗尽连接的队列额度。
	// 小文件由设备同步写入；本批入队后，后续回传命令会排在它们之后。
	return conn.WriteMessagesAsync(websocket.TextMessage, payloads)
}

// scriptsSendHandler handles POST /api/scripts/send
// Like scriptsSendAndStartHandler but only sends files, does not run the script
func scriptsSendHandler(c *gin.Context) {
	var req scriptSendRequest

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}

	if len(req.Devices) == 0 {
		jsonError(c, http.StatusBadRequest, "devices are required")
		return
	}

	if req.Name == "" {
		jsonError(c, http.StatusBadRequest, "script name is required")
		return
	}
	if respondOfflineMCPScript(c, req, false) {
		return
	}

	distribution := prepareScriptDistribution(c, req)
	if distribution == nil {
		return
	}
	transferBaseURL := resolveTransferBaseURL(c, req.ServerBaseUrl)

	deviceConns := snapshotDeviceConns(c.Request.Context(), req.Devices)
	results := map[string]string{}
	var sendErr error
	for _, udid := range req.Devices {
		if conn, exists := deviceConns[udid]; exists {
			broadcastDeviceMessage(udid, "device.script.upload_summary", map[string]any{
				"small": len(distribution.files) - len(distribution.largeFiles),
				"large": len(distribution.largeFiles),
			})

			if err := distribution.sender.sendSmallFilesToConn(conn, udid); err != nil {
				sendErr = err
				results[udid] = "failed"
				continue
			}

			deviceFailed := false
			for _, f := range distribution.largeFiles {
				broadcastDeviceMessage(udid, "device.script.upload_large_file", map[string]any{"name": filepath.Base(f.Path)})

				md5Info, ok := distribution.largeFileMD5[f.SourcePath]
				if !ok || md5Info.err != nil {
					broadcastDeviceMessage(udid, "device.script.verify_failed", map[string]any{"name": filepath.Base(f.Path)})
					sendErr = errors.New("failed to read file")
					deviceFailed = true
					continue
				}
				md5Hash := md5Info.hash

				requestID := uuid.NewString()
				fetchPayload, token, err := prepareScriptFileFetch(udid, transferBaseURL, f, md5Hash, requestID)
				if err != nil {
					sendErr = err
					deviceFailed = true
					continue
				}
				if err := conn.WriteMessagesAsync(websocket.TextMessage, [][]byte{fetchPayload}); err != nil {
					finishDeviceFileTransfer(requestID)
					transferTokensMu.Lock()
					delete(transferTokens, token)
					transferTokensMu.Unlock()
					sendErr = err
					deviceFailed = true
				}
			}

			if deviceFailed {
				results[udid] = "failed"
			} else {
				results[udid] = "queued"
				broadcastDeviceMessage(udid, "device.script.uploaded", nil)
			}
		} else {
			results[udid] = "offline"
		}
	}

	if sendErr != nil && c.Request.Context().Value(mcpStageKey{}) == nil {
		status := http.StatusInternalServerError
		if errors.Is(sendErr, errDeviceFileTransferBusy) {
			status = http.StatusConflict
		}
		jsonError(c, status, sendErr.Error())
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "files_sent": len(distribution.files), "results": results})
}

// scriptsSendAndStartHandler handles POST /api/scripts/send-and-start
func scriptsSendAndStartHandler(c *gin.Context) {
	var req scriptSendRequest

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}

	if len(req.Devices) == 0 {
		jsonError(c, http.StatusBadRequest, "devices are required")
		return
	}

	// Device-selected mode: empty name means run the script already selected on device
	if req.Name == "" {
		deviceConns := snapshotDeviceConns(c.Request.Context(), req.Devices)
		for _, udid := range req.Devices {
			if conn, exists := deviceConns[udid]; exists {
				generation, ok := createScriptStartSession(udid, nil, false, "", scriptStartPhaseStarting, nil, conn)
				if !ok {
					broadcastDeviceMessage(udid, "device.script.start_previous_pending", nil)
					continue
				}
				startScriptOnDevice(udid, generation, nil, false, "", 0)
			} else {
				broadcastDeviceMessage(udid, "device.script.start_not_connected", nil)
			}
		}

		c.JSON(http.StatusOK, gin.H{"success": true, "device_selected": true})
		return
	}
	if respondOfflineMCPScript(c, req, true) {
		return
	}

	distribution := prepareScriptDistribution(c, req)
	if distribution == nil {
		return
	}
	runName := distribution.runName

	runPayload, runPayloadErr := json.Marshal(Message{
		Type: "script/run",
		Body: gin.H{
			"name": runName,
		},
	})
	runPayloadPrepared := runPayloadErr == nil
	transferBaseURL := resolveTransferBaseURL(c, req.ServerBaseUrl)

	deviceConns := snapshotDeviceConns(c.Request.Context(), req.Devices)
	results := map[string]string{}
	type plannedLargeFetch struct {
		file      scriptFileData
		requestID string
	}
	for _, udid := range req.Devices {
		if conn, exists := deviceConns[udid]; exists {
			plannedLargeFetches := make([]plannedLargeFetch, len(distribution.largeFiles))
			for i, f := range distribution.largeFiles {
				plannedLargeFetches[i] = plannedLargeFetch{
					file:      f,
					requestID: uuid.New().String(),
				}
			}
			pendingFetchRequests := make([]pendingScriptFetchRequest, 0, len(plannedLargeFetches))
			for _, planned := range plannedLargeFetches {
				pendingFetchRequests = append(pendingFetchRequests, pendingScriptFetchRequest{
					requestID:  planned.requestID,
					targetPath: planned.file.Path,
				})
			}
			largeTransferPrepareFailed := false
			generation, ok := createScriptStartSession(udid, runPayload, runPayloadPrepared, runName, scriptStartPhasePreparing, pendingFetchRequests, conn)
			if !ok {
				results[udid] = "busy"
				broadcastDeviceMessage(udid, "device.script.start_previous_pending", nil)
				continue
			}

			broadcastDeviceMessage(udid, "device.script.send_summary", map[string]any{
				"small": len(distribution.files) - len(distribution.largeFiles),
				"large": len(distribution.largeFiles),
			})

			if err := distribution.sender.sendSmallFilesToConn(conn, udid); err != nil {
				results[udid] = "failed"
				clearScriptStartSessionIfGeneration(udid, generation)
				broadcastDeviceMessageWithDetail(udid, "device.script.start_transfer_prepare_failed", nil, err.Error())
				continue
			}

			for _, planned := range plannedLargeFetches {
				f := planned.file

				broadcastDeviceMessage(udid, "device.script.upload_large_file", map[string]any{"name": filepath.Base(f.Path)})

				md5Info, ok := distribution.largeFileMD5[f.SourcePath]
				if !ok || md5Info.err != nil {
					broadcastDeviceMessage(udid, "device.script.verify_failed", map[string]any{"name": filepath.Base(f.Path)})
					largeTransferPrepareFailed = true
					break
				}
				md5Hash := md5Info.hash

				fetchPayload, token, err := prepareScriptFileFetch(udid, transferBaseURL, f, md5Hash, planned.requestID)
				if err != nil {
					largeTransferPrepareFailed = true
					break
				}
				if err := conn.WriteMessagesAsync(websocket.TextMessage, [][]byte{fetchPayload}); err != nil {
					finishDeviceFileTransfer(planned.requestID)
					transferTokensMu.Lock()
					delete(transferTokens, token)
					transferTokensMu.Unlock()
					largeTransferPrepareFailed = true
					break
				}
			}

			if largeTransferPrepareFailed {
				results[udid] = "failed"
				clearScriptStartSessionIfGeneration(udid, generation)
				broadcastDeviceMessage(udid, "device.script.start_transfer_prepare_failed", nil)
				continue
			}

			results[udid] = "queued"
			if len(pendingFetchRequests) > 0 {
				if updateScriptStartSessionPhase(udid, generation, scriptStartPhaseWaitingTransfer, true) {
					broadcastDeviceMessage(udid, "device.script.waiting_for_transfers", map[string]any{"count": len(pendingFetchRequests)})
				}
				continue
			}

			broadcastDeviceMessage(udid, "device.script.starting", nil)
			updateScriptStartSessionPhase(udid, generation, scriptStartPhaseStarting, true)
			startScriptOnDevice(udid, generation, runPayload, runPayloadPrepared, runName, ScriptStartDelay)
		} else {
			results[udid] = "offline"
			broadcastDeviceMessage(udid, "device.script.start_not_connected", nil)
		}
	}

	c.JSON(http.StatusOK, gin.H{"success": true, "files_sent": len(distribution.files), "results": results})
}

// scriptsSendAndStartCancelHandler handles POST /api/scripts/send-and-start/cancel
func scriptsSendAndStartCancelHandler(c *gin.Context) {
	var req struct {
		Devices []string `json:"devices"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}
	if len(req.Devices) == 0 {
		jsonError(c, http.StatusBadRequest, "devices are required")
		return
	}

	canceled := make([]string, 0, len(req.Devices))
	ignored := make([]gin.H, 0)
	for _, udid := range req.Devices {
		result := cancelScriptStartSession(udid)
		if result.Canceled {
			canceled = append(canceled, udid)
			broadcastDeviceMessage(udid, "device.script.start_canceled", nil)
			continue
		}
		ignored = append(ignored, gin.H{
			"udid":       udid,
			"reason":     result.Reason,
			"reasonCode": result.ReasonCode,
		})
	}

	c.JSON(http.StatusOK, gin.H{
		"success":  true,
		"canceled": canceled,
		"ignored":  ignored,
	})
}

// scriptsStartStateHandler handles GET /api/scripts/start-state
func scriptsStartStateHandler(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"states": snapshotScriptStartStates(nil),
	})
}

// scriptConfigStatusHandler handles GET /api/scripts/config-status
func scriptConfigStatusHandler(c *gin.Context) {
	name := c.Query("name")
	if name == "" {
		jsonError(c, http.StatusBadRequest, "name is required")
		return
	}

	resolved, err := resolveScriptPath(name)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}
	scriptPath := resolved.absPath

	info, err := os.Stat(scriptPath)
	if err != nil || !info.IsDir() {
		c.JSON(http.StatusOK, gin.H{"configurable": false})
		return
	}

	mainJsonPath := filepath.Join(scriptPath, "lua", "scripts", "main.json")
	if _, err := os.Stat(mainJsonPath); err == nil {
		c.JSON(http.StatusOK, gin.H{"configurable": true})
	} else {
		c.JSON(http.StatusOK, gin.H{"configurable": false})
	}
}

// scriptConfigGetHandler handles GET /api/scripts/config
func scriptConfigGetHandler(c *gin.Context) {
	name := c.Query("name")
	if name == "" {
		jsonError(c, http.StatusBadRequest, "name is required")
		return
	}

	resolved, err := resolveScriptPath(name)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}
	mainJsonPath := filepath.Join(resolved.absPath, "lua", "scripts", "main.json")

	data, err := os.ReadFile(mainJsonPath)
	if err != nil {
		jsonError(c, http.StatusNotFound, "main.json not found")
		return
	}

	var config interface{}
	if err := json.Unmarshal(data, &config); err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to parse main.json")
		return
	}

	c.JSON(http.StatusOK, config)
}

// scriptConfigSaveHandler handles POST /api/scripts/config
func scriptConfigSaveHandler(c *gin.Context) {
	var req struct {
		Name   string                 `json:"name"`
		Config map[string]interface{} `json:"config"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}

	resolved, err := resolveScriptPath(req.Name)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}
	mainJsonPath := filepath.Join(resolved.absPath, "lua", "scripts", "main.json")

	data, err := os.ReadFile(mainJsonPath)
	if err != nil {
		jsonError(c, http.StatusNotFound, "main.json not found")
		return
	}

	var mainObj map[string]interface{}
	if err := json.Unmarshal(data, &mainObj); err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to parse main.json")
		return
	}

	mainObj["Config"] = req.Config

	newData, err := json.MarshalIndent(mainObj, "", "  ")
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to marshal json")
		return
	}

	err = os.WriteFile(mainJsonPath, newData, 0644)
	invalidateManagedDirectorySnapshots()
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to save file")
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}
