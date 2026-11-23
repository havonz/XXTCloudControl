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
	if len(source.fileMD5) != 2 {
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
	if distribution == nil || len(distribution.files) != 3 || len(distribution.largeFiles) != 2 {
		t.Fatal("script preparation changed the staged file set")
	}
	for _, name := range []string{"large.bin", "empty.bin"} {
		want := md5.Sum(contents[name])
		result := distribution.largeFileMD5[filepath.Join(source.path, name)]
		if result.err != nil || result.hash != hex.EncodeToString(want[:]) {
			t.Fatalf("%s digest did not describe the snapshot: %+v", name, result)
		}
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
