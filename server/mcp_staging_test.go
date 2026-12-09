package main

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestMCPStagedScriptKeepsContentsAndReusesDigests(t *testing.T) {
	dataDir := setupFileHandlersTestDataDir(t)
	resetScriptPackageCacheForTest()
	t.Cleanup(resetScriptPackageCacheForTest)
	bundle := filepath.Join(dataDir, "scripts", "bundle")
	if err := os.MkdirAll(bundle, 0700); err != nil {
		t.Fatal(err)
	}
	contents := map[string][]byte{
		"small.lua": []byte("return 1"),
		"large.bin": bytes.Repeat([]byte("x"), scriptLargeFileThreshold),
		"empty.bin": {},
	}
	for name, data := range contents {
		if err := os.WriteFile(filepath.Join(bundle, name), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	root, err := managedRoot("scripts")
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	dir, source, err := stageMCPSource(t.Context(), root, "bundle")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	if len(source.fileMD5) != 1 {
		t.Fatalf("unexpected HTTP transfer files: %v", source.fileMD5)
	}
	for name, data := range contents {
		if err := os.WriteFile(filepath.Join(bundle, name), []byte("changed"), 0600); err != nil {
			t.Fatal(err)
		}
		staged, err := os.ReadFile(filepath.Join(source.path, name))
		if err != nil || !bytes.Equal(staged, data) {
			t.Fatalf("source changes affected the staged %s: %v", name, err)
		}
	}
	previousHashFile := md5Cache.hashFile
	md5Cache.hashFile = func(string) (string, error) { return "", errors.New("staged file was hashed again") }
	t.Cleanup(func() { md5Cache.hashFile = previousHashFile })
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest("POST", "/send", nil).WithContext(context.WithValue(t.Context(), mcpStageKey{}, source))
	distribution := prepareScriptDistribution(c, scriptSendRequest{Name: "bundle"})
	if distribution == nil || len(distribution.files) != 3 || len(distribution.largeFiles) != 1 {
		t.Fatal("script preparation changed the staged file set")
	}
	want := md5.Sum(contents["large.bin"])
	result := distribution.largeFileMD5[filepath.Join(source.path, "large.bin")]
	if result.err != nil || result.hash != hex.EncodeToString(want[:]) {
		t.Fatalf("large.bin digest did not describe the snapshot: %+v", result)
	}
}

func TestMCPStagedFilePushReusesDigest(t *testing.T) {
	dataDir := setupFileHandlersTestDataDir(t)
	content := bytes.Repeat([]byte("x"), scriptLargeFileThreshold)
	if err := os.WriteFile(filepath.Join(dataDir, "files", "large.bin"), content, 0600); err != nil {
		t.Fatal(err)
	}
	root, err := managedRoot("files")
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	dir, staged, err := stageMCPSource(t.Context(), root, "large.bin")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	previousHashFile := md5Cache.hashFile
	md5Cache.hashFile = func(string) (string, error) { return "", errors.New("staged file was hashed again") }
	t.Cleanup(func() { md5Cache.hashFile = previousHashFile })
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest("POST", "/push", nil).WithContext(context.WithValue(t.Context(), mcpStageKey{}, staged))
	source := prepareFilePushSource(c, filePushRequest{Category: "files", Path: "large.bin", TargetPath: "res/large.bin"})
	want := md5.Sum(content)
	if source == nil || source.path != staged.path || source.size != int64(len(content)) || source.md5 != hex.EncodeToString(want[:]) {
		t.Fatalf("file push did not preserve the staged contents and digest: %+v", source)
	}
}

func TestMCPAllOfflineDistributionSkipsStaging(t *testing.T) {
	dataDir := setupTempTransferCleanupTest(t)
	// 离线分发不依赖中转目录能否创建，测试用普通文件占据预期位置。
	stageDir := filepath.Join(dataDir, ".mcp-staging")
	if err := os.WriteFile(stageDir, nil, 0600); err != nil {
		t.Fatal(err)
	}
	bundle := filepath.Join(dataDir, "scripts", "bundle")
	if err := os.MkdirAll(filepath.Join(bundle, "lua", "scripts"), 0700); err != nil {
		t.Fatal(err)
	}
	largeFile := bytes.Repeat([]byte("x"), scriptLargeFileThreshold)
	for path, content := range map[string][]byte{
		filepath.Join(bundle, "large.lua"):                   largeFile,
		filepath.Join(bundle, "empty.lua"):                   nil,
		filepath.Join(dataDir, "files", "large.bin"):         largeFile,
		filepath.Join(bundle, "lua", "scripts", "main.json"): []byte(`{"Config":{}}`),
	} {
		if err := os.WriteFile(path, content, 0600); err != nil {
			t.Fatal(err)
		}
	}
	ops := make(map[string]mcpOperation)
	for _, op := range managementMCPOperations() {
		ops[op.name] = op
	}
	ctx := context.WithValue(t.Context(), mcpContextKey{}, mcpRequestInfo{deviceBaseURL: "http://example.test", language: "en"})
	ids := []any{"offline-mcp-first", "offline-mcp-second"}
	for _, tool := range []string{"device_upload_script", "device_send_script_and_run"} {
		result, err := ops[tool].run(ctx, toolArgs{"deviceIds": ids, "sourcePath": "bundle"})
		if err != nil {
			t.Fatal(err)
		}
		response := result.(fields)
		rows := response["results"].(fields)
		if response["success"] != true || response["files_sent"] != float64(3) || len(rows) != 2 || rows[ids[0].(string)] != "offline" || rows[ids[1].(string)] != "offline" {
			t.Fatalf("%s returned %+v", tool, result)
		}
	}
	const targetPath = "res/large.bin"
	const pendingID = "offline-mcp-reserved"
	if err := beginDeviceFileTransfer(ids[1].(string), targetPath, pendingID, "upload", time.Now().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { finishDeviceFileTransfer(pendingID) })
	result, err := ops["backend_push_file_to_devices"].run(ctx, toolArgs{
		"deviceIds": ids, "root": "files", "sourcePath": "large.bin", "targetPath": targetPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	response := result.(fields)
	rows := response["results"].([]any)
	if response["success"] != true || len(rows) != 2 {
		t.Fatalf("file distribution returned %+v", response)
	}
	for i, wantCode := range []string{"error.device.not_connected", "error.transfer.file_busy"} {
		row := rows[i].(fields)
		if row["deviceSN"] != ids[i] || row["errorCode"] != wantCode || row["error"] == "" || row["state"] != "failed" || row["success"] != false || row["token"] != nil {
			t.Fatalf("unexpected offline device result: %+v", row)
		}
	}
	transferTokensMu.Lock()
	tokenCount := len(transferTokens)
	transferTokensMu.Unlock()
	if tokenCount != 0 {
		t.Fatalf("offline dispatch created %d transfer tokens", tokenCount)
	}
	_, err = ops["device_upload_script"].run(ctx, toolArgs{"deviceIds": ids, "sourcePath": "missing.lua"})
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("offline dispatch did not validate the source: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bundle, "lua", "scripts", "main.json"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	result, err = ops["device_send_script_and_run"].run(ctx, toolArgs{"deviceIds": ids, "sourcePath": "bundle"})
	if err == nil || result.(fields)["errorCode"] == nil {
		t.Fatalf("offline dispatch did not validate main.json: %v, %v", result, err)
	}

	for _, blocked := range []string{"lua", "lua/scripts"} {
		t.Run(blocked+" is a file", func(t *testing.T) {
			name := "blocked-" + filepath.Base(blocked)
			path := filepath.Join(dataDir, "scripts", name, filepath.FromSlash(blocked))
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, nil, 0600); err != nil {
				t.Fatal(err)
			}
			// Windows 的文件 API 也可能把被普通文件阻断的配置路径报告为不存在。
			wantErr := validateScriptRequestConfig(os.ReadFile, filepath.Join(dataDir, "scripts", name), nil, nil)
			for _, tool := range []string{"device_upload_script", "device_send_script_and_run"} {
				result, err := ops[tool].run(ctx, toolArgs{"deviceIds": ids, "sourcePath": name})
				if (err == nil) != (wantErr == nil) {
					t.Fatalf("%s config validation differs from normal distribution: %v, %v (want error: %v)", tool, result, err, wantErr)
				}
			}
		})
	}
	t.Run("directory symlink is omitted from the bundle", func(t *testing.T) {
		linkedBundle := filepath.Join(dataDir, "scripts", "linked-bundle")
		if err := os.Mkdir(linkedBundle, 0700); err != nil {
			t.Fatal(err)
		}
		// 目标含无效 main.json，暂存脚本不会包含链接目录下的内容。
		if err := os.Symlink(filepath.Join("..", "bundle", "lua"), filepath.Join(linkedBundle, "lua")); err != nil {
			t.Skipf("directory symlink unavailable: %v", err)
		}
		result, err := ops["device_upload_script"].run(ctx, toolArgs{"deviceIds": ids, "sourcePath": "linked-bundle"})
		if err != nil || result.(fields)["files_sent"] != float64(0) {
			t.Fatalf("offline dispatch included a linked directory: %v, %v", result, err)
		}
	})
}

func TestMCPDistributionPreservesSnapshotAndLegacyCompletion(t *testing.T) {
	for _, tool := range []string{"device_upload_script", "device_send_script_and_run", "backend_push_file_to_devices"} {
		t.Run(tool, func(t *testing.T) {
			dataDir := setupTempTransferCleanupTest(t)
			resetScriptPackageCacheForTest()
			resetScriptStartSessionsForTest()
			previousTimeout := scriptStartWaitTimeout
			scriptStartWaitTimeout = 0
			t.Cleanup(func() {
				scriptStartWaitTimeout = previousTimeout
				resetScriptPackageCacheForTest()
				resetScriptStartSessionsForTest()
			})
			writes := make(chan recordedWebSocketWrite, 2)
			conn := &SafeConn{writeMessageHook: func(kind int, data []byte) error {
				writes <- recordedWebSocketWrite{messageType: kind, data: data}
				return nil
			}}
			setupHTTPBinProxyTestState(t, nil, conn)
			t.Cleanup(func() { _ = conn.Close() })
			const deviceID = "device-http-bin"
			mu.Lock()
			deviceLinksMap[conn] = deviceID
			mu.Unlock()

			category, target := "scripts", "lua/scripts/main.lua"
			args := toolArgs{"udid": deviceID, "sourcePath": "main.lua"}
			if tool == "backend_push_file_to_devices" {
				category, target = "files", "res/main.lua"
				args["root"], args["targetPath"] = category, target
			}
			original := bytes.Repeat([]byte("x"), scriptLargeFileThreshold)
			sourcePath := filepath.Join(dataDir, category, "main.lua")
			if err := os.WriteFile(sourcePath, original, 0600); err != nil {
				t.Fatal(err)
			}
			ctx := context.WithValue(t.Context(), mcpContextKey{}, mcpRequestInfo{deviceBaseURL: "http://example.test"})
			var operation mcpOperation
			for _, op := range managementMCPOperations() {
				if op.name == tool {
					operation = op
					break
				}
			}
			if operation.run == nil {
				t.Fatalf("missing operation %s", tool)
			}
			result, err := operation.run(ctx, args)
			if err != nil || result.(map[string]any)["success"] != true {
				t.Fatalf("distribution failed: %v, %v", result, err)
			}
			var fetch struct {
				Type string
				Body struct {
					URL, TargetPath, MD5, RequestID string
					TotalBytes                      int64
				}
			}
			if err := json.Unmarshal(receiveWebSocketWrite(t, writes).data, &fetch); err != nil {
				t.Fatal(err)
			}
			digest := md5.Sum(original)
			wantMD5 := hex.EncodeToString(digest[:])
			if fetch.Type != "transfer/fetch" || fetch.Body.TargetPath != target || fetch.Body.MD5 != wantMD5 || fetch.Body.TotalBytes != int64(len(original)) || fetch.Body.RequestID == "" {
				t.Fatalf("distribution changed the device transfer command: %+v", fetch)
			}
			transferURL, err := url.Parse(fetch.Body.URL)
			if err != nil || transferURL.Host != "example.test" {
				t.Fatalf("invalid download URL: %q, %v", fetch.Body.URL, err)
			}
			if err := os.WriteFile(sourcePath, []byte("changed after dispatch"), 0600); err != nil {
				t.Fatal(err)
			}
			download := httptest.NewRecorder()
			requestTransferDownload(filepath.Base(transferURL.Path), download)
			if download.Code != http.StatusOK || !bytes.Equal(download.Body.Bytes(), original) || download.Header().Get("X-File-MD5") != wantMD5 {
				t.Fatalf("download did not preserve the dispatched snapshot: HTTP %d", download.Code)
			}
			if err := beginDeviceFileTransfer(deviceID, target, "conflicting", "upload", time.Now().Add(time.Minute)); err != errDeviceFileTransferBusy {
				t.Fatalf("HTTP completion released the device file too early: %v", err)
			}
			select {
			case <-writes:
				t.Fatal("script started before the device completed its download")
			default:
			}
			if err := handleMessage(conn, Message{Type: "transfer/fetch/complete", Body: map[string]interface{}{
				"targetPath": target, "success": true,
			}}); err != nil {
				t.Fatal(err)
			}
			if err := beginDeviceFileTransfer(deviceID, target, "after-completion", "upload", time.Now().Add(time.Minute)); err != nil {
				t.Fatalf("legacy completion did not release the device file: %v", err)
			}
			finishDeviceFileTransfer("after-completion")
			if tool == "device_send_script_and_run" {
				var run Message
				if err := json.Unmarshal(receiveWebSocketWrite(t, writes).data, &run); err != nil || run.Type != "script/run" || run.Body.(map[string]interface{})["name"] != "main.lua" {
					t.Fatalf("legacy completion did not start the intended script: %+v, %v", run, err)
				}
				waitForWebSocketCondition(t, func() bool {
					return len(snapshotScriptStartStates([]string{deviceID})) == 0
				})
			}
		})
	}
}
