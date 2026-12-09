package main

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

type mcpStageKey struct{}
type mcpDistributionSource struct {
	path    string
	targets map[string]*SafeConn
	fileMD5 map[string]string
	offline *mcpOfflineSource
}

type mcpOfflineSource struct {
	root      *os.Root
	name      string
	isDir     bool
	fileCount int
	size      int64
}

func managedRoot(category string) (*os.Root, error) {
	if !isValidCategory(category) {
		return nil, errors.New("unknown managed root")
	}
	data, err := os.OpenRoot(serverConfig.DataDir)
	if err != nil {
		return nil, err
	}
	defer data.Close()
	info, err := data.Lstat(category)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("managed root must be a directory")
	}
	return data.OpenRoot(category)
}

func managedName(raw string, allowRoot bool) (string, error) {
	if allowRoot && (raw == "" || raw == ".") {
		return ".", nil
	}
	if raw == "." || strings.ContainsAny(raw, "\\:\x00") || !fs.ValidPath(raw) || !filepath.IsLocal(raw) {
		return "", errors.New("expected a relative managed path")
	}
	return filepath.FromSlash(raw), nil
}

// The snapshot also pins the contents of large files until the device redeems its transfer token.
func stageMCPSource(ctx context.Context, root *os.Root, name string) (dir string, source mcpDistributionSource, err error) {
	parent := filepath.Join(serverConfig.DataDir, ".mcp-staging")
	if err = os.MkdirAll(parent, 0700); err != nil {
		return
	}
	dir, err = os.MkdirTemp(parent, "source-")
	if err != nil {
		return
	}
	ok := false
	defer func() {
		if !ok {
			os.RemoveAll(dir)
		}
	}()
	source.path = filepath.Join(dir, "source")
	source.fileMD5 = make(map[string]string)
	err = walkMCPSource(ctx, root, name, func(rel string, in *os.File, info os.FileInfo) error {
		dest := filepath.Join(source.path, rel)
		if in == nil {
			return os.Mkdir(dest, 0700)
		}
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
		if err != nil {
			return err
		}
		digest, copyErr := copyMCPFileSnapshot(in, out, info.Size())
		if err := errors.Join(copyErr, out.Close()); err != nil {
			return err
		}
		if digest != "" {
			source.fileMD5[dest] = digest
		}
		return nil
	})
	ok = err == nil
	return
}

func walkMCPSource(ctx context.Context, root *os.Root, name string, visit func(rel string, file *os.File, info os.FileInfo) error) error {
	return fs.WalkDir(root.FS(), filepath.ToSlash(name), func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		rel, err := filepath.Rel(name, filepath.FromSlash(p))
		if err != nil {
			return err
		}
		if d.IsDir() {
			return visit(rel, nil, nil)
		}
		if d.Type()&fs.ModeSymlink != 0 {
			info, e := root.Stat(filepath.FromSlash(p))
			if e != nil {
				return e
			}
			if info.IsDir() {
				return nil
			} // 与脚本分发一致，忽略包内的目录链接。
			if !info.Mode().IsRegular() {
				return fmt.Errorf("not a regular file: %s", p)
			}
		} else if !d.Type().IsRegular() {
			return fmt.Errorf("not a regular file: %s", p)
		}
		in, err := root.Open(filepath.FromSlash(p))
		if err != nil {
			return err
		}
		defer in.Close()
		info, err := in.Stat()
		if err != nil {
			return err
		}
		return visit(rel, in, info)
	})
}

func inspectOfflineMCPSource(ctx context.Context, root *os.Root, name string) (*mcpOfflineSource, error) {
	source := &mcpOfflineSource{root: root, name: name}
	// 保留源文件验证和脚本文件数量，不必读取要分发的内容或创建中转副本。
	err := walkMCPSource(ctx, root, name, func(rel string, file *os.File, info os.FileInfo) error {
		if rel == "." {
			source.isDir = file == nil
			if !source.isDir {
				source.size = info.Size()
			}
		}
		if file != nil {
			source.fileCount++
		}
		return nil
	})
	return source, err
}

func (source *mcpOfflineSource) readScriptConfig(path string) ([]byte, error) {
	configDir := filepath.Dir(path)
	for _, entry := range []string{filepath.Dir(configDir), configDir, path} {
		info, err := source.root.Lstat(entry)
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			target, err := source.root.Stat(entry)
			if err != nil {
				return nil, err
			}
			// 暂存副本忽略目录链接，全离线校验也按缺少该路径处理。
			if target.IsDir() {
				return nil, fs.ErrNotExist
			}
		}
	}
	return source.root.ReadFile(path)
}

func respondOfflineMCPScript(c *gin.Context, req scriptSendRequest, run bool) bool {
	staged, _ := c.Request.Context().Value(mcpStageKey{}).(mcpDistributionSource)
	if staged.offline == nil {
		return false
	}
	resolved, err := resolveScriptPath(req.Name)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return true
	}
	if staged.offline.isDir {
		configIndex := buildDeviceScriptConfigIndex(resolved.normalizedName, req.SelectedGroups)
		if err := validateScriptRequestConfig(staged.offline.readScriptConfig, staged.offline.name, req.Devices, configIndex); err != nil {
			jsonError(c, http.StatusBadRequest, err.Error())
			return true
		}
	}
	results := make(map[string]string, len(req.Devices))
	for _, id := range req.Devices {
		results[id] = "offline"
		if run {
			broadcastDeviceMessage(id, "device.script.start_not_connected", nil)
		}
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "files_sent": staged.offline.fileCount, "results": results})
	return true
}

func copyMCPFileSnapshot(in, out *os.File, size int64) (string, error) {
	hash := md5.New()
	var reader io.Reader = in
	var writer io.Writer = out
	if size >= scriptLargeFileThreshold {
		cloned, err := tryCloneMCPFile(out, in)
		if err != nil {
			return "", err
		}
		if cloned {
			// 克隆后从独立副本取摘要，原文件此时仍可能被修改。
			reader, writer = out, hash
		} else {
			writer = io.MultiWriter(out, hash)
		}
	}
	n, err := io.Copy(writer, reader)
	if err != nil || n < scriptLargeFileThreshold {
		return "", err
	}
	if size < scriptLargeFileThreshold && n >= scriptLargeFileThreshold {
		// 原文件在复制中长大，只有这条路径需要回读刚写完的副本。
		if _, err = out.Seek(0, io.SeekStart); err != nil {
			return "", err
		}
		if _, err = io.Copy(hash, out); err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func writeManagedFile(ctx context.Context, root *os.Root, name string, source io.Reader, size int64) (int64, os.FileInfo, error) {
	parent, err := root.OpenRoot(filepath.Dir(name))
	if err != nil {
		return 0, nil, err
	}
	defer parent.Close()
	// 固定父目录，保证传输期间目录或链接变化也不会重定向最终的替换操作。
	tmp := ".mcp-" + uuid.NewString()
	f, err := parent.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return 0, nil, err
	}
	defer func() {
		f.Close()
		parent.Remove(tmp)
	}()
	written, err := receiveUploadContents(ctx, f, source, size)
	if err != nil {
		return written, nil, err
	}
	version, err := parent.Stat(tmp)
	if err != nil {
		return written, nil, err
	}
	if err = parent.Rename(tmp, filepath.Base(name)); err != nil {
		return written, nil, err
	}
	return written, version, nil
}

func managementMCPOperations() []mcpOperation {
	ops := []mcpOperation{}
	add := func(id, category, desc string, ro bool, schema fields, run func(context.Context, toolArgs) (any, error)) {
		ops = append(ops, mcpOperation{name: id, category: category, description: desc, readOnly: ro, schema: schema, run: run})
	}
	// This router has no listener. Only the fixed routes below can be invoked by a catalog entry.
	router := gin.New()
	router.GET("/groups", groupsListHandler)
	router.POST("/groups", groupsCreateHandler)
	router.GET("/groups/exclusive", groupsGetExclusiveHandler)
	router.PUT("/groups/exclusive", groupsSetExclusiveHandler)
	router.PUT("/groups/reorder", groupsReorderHandler)
	router.PUT("/groups/:id", groupsUpdateHandler)
	router.DELETE("/groups/:id", groupsDeleteHandler)
	router.POST("/groups/:id/devices", groupsAddDevicesHandler)
	router.DELETE("/groups/:id/devices", groupsRemoveDevicesHandler)
	router.PUT("/groups/:id/script", groupsBindScriptHandler)
	router.GET("/groups/:id/config", groupsGetScriptConfigHandler)
	router.POST("/groups/:id/config", groupsSetScriptConfigHandler)
	router.DELETE("/groups/:id/config", groupsDeleteScriptConfigHandler)
	router.POST("/send", scriptsSendHandler)
	router.POST("/run", scriptsSendAndStartHandler)
	router.POST("/push", pushFileToDevicesHandler)
	router.POST("/pull", pullFileFromDeviceHandler)
	call := func(ctx context.Context, method, path string, body any) (any, error) {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, method, path, bytes.NewReader(b))
		if err != nil {
			return nil, err
		}
		info, _ := ctx.Value(mcpContextKey{}).(mcpRequestInfo)
		req.Header.Set("Accept-Language", info.language)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		var result any
		if err = json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			return nil, fmt.Errorf("cloud operation failed (HTTP %d)", w.Code)
		}
		if w.Code >= 300 {
			return result, fmt.Errorf("cloud operation failed (HTTP %d): %s", w.Code, w.Body.String())
		}
		return result, nil
	}
	resolutions := fields{
		"type":  "array",
		"items": object(fields{"deviceId": freeText, "keepGroupId": freeText}, "deviceId", "keepGroupId"),
	}
	for _, g := range []struct {
		id, method, path string
		props            fields
		req              []string
	}{
		{"list", "GET", "/groups", nil, nil}, {"create", "POST", "/groups", fields{"name": word}, []string{"name"}},
		{"rename", "PUT", "/groups/:id", fields{"groupId": word, "name": word}, []string{"groupId", "name"}},
		{"delete", "DELETE", "/groups/:id", fields{"groupId": word}, []string{"groupId"}},
		{"reorder", "PUT", "/groups/reorder", fields{"order": names}, []string{"order"}},
		{"get_exclusive", "GET", "/groups/exclusive", nil, nil},
		{"set_exclusive", "PUT", "/groups/exclusive", fields{"enabled": boolean, "resolutions": resolutions}, []string{"enabled"}},
		{"add_devices", "POST", "/groups/:id/devices", fields{"groupId": word, "deviceIds": names, "moveFromOtherGroups": boolean}, []string{"groupId", "deviceIds"}},
		{"remove_devices", "DELETE", "/groups/:id/devices", fields{"groupId": word, "deviceIds": names}, []string{"groupId", "deviceIds"}},
		{"set_script", "PUT", "/groups/:id/script", fields{"groupId": word, "scriptPath": freeText}, []string{"groupId", "scriptPath"}},
		{"get_script_config", "GET", "/groups/:id/config", fields{"groupId": word, "scriptPath": word}, []string{"groupId", "scriptPath"}},
		{"set_script_config", "POST", "/groups/:id/config", fields{"groupId": word, "scriptPath": word, "config": dict}, []string{"groupId", "scriptPath", "config"}},
		{"delete_script_config", "DELETE", "/groups/:id/config", fields{"groupId": word, "scriptPath": word}, []string{"groupId", "scriptPath"}},
	} {
		add("backend_group_"+g.id, "groups", "Cloud group operation: "+strings.ReplaceAll(g.id, "_", " ")+".", g.method == "GET", object(g.props, g.req...), func(ctx context.Context, a toolArgs) (any, error) {
			id := a.str("groupId")
			if strings.ContainsAny(id, "/?#%") || id == "." || id == ".." {
				return nil, errors.New("invalid groupId")
			}
			path := strings.Replace(g.path, ":id", url.PathEscape(id), 1)
			if strings.HasSuffix(path, "/config") {
				path += "?script=" + url.QueryEscape(a.str("scriptPath"))
			}
			result, err := call(ctx, g.method, path, a)
			if err == nil && g.id == "add_devices" {
				payload, _ := result.(map[string]any)
				conflicts, _ := payload["conflicts"].([]any)
				added, _ := payload["addedDeviceIds"].([]any)
				already, _ := payload["alreadyInGroup"].([]any)
				if len(conflicts) > 0 && len(added) == 0 && len(already) == 0 {
					return result, errors.New("devices already belong to other groups")
				}
			}
			return result, err
		})
	}
	for _, spec := range []struct {
		name, desc string
		props      fields
		req        []string
		ro         bool
	}{
		{"list", "List a page of directory entries.", fields{"offset": integer(0, 100000000), "limit": integer(1, 500)}, nil, true},
		{"read", "Inspect a file page in UTF-8 or base64. For whole files use backend_file_download_url.", fields{"offset": integer(0, 1<<52), "limit": integer(1, 1<<20)}, []string{"path"}, true},
		{"write", "Create or replace a small file from text or base64. For local files use backend_file_upload_url.", fields{"content": freeText, "encoding": fields{"enum": []string{"utf8", "base64"}}}, []string{"path", "content"}, false},
		{"mkdir", "Create a directory and its parents.", fields{}, []string{"path"}, false},
		{"rename", "Move a file or directory within the same root.", fields{"destination": word}, []string{"path", "destination"}, false},
		{"delete", "Delete the specified file or directory tree.", fields{}, []string{"path"}, false},
	} {
		props := spec.props
		props["root"] = fields{"enum": AllowedCategories}
		props["path"] = word
		add("backend_file_"+spec.name, "files", spec.desc, spec.ro, object(props, append(spec.req, "root")...), func(ctx context.Context, a toolArgs) (any, error) {
			root, err := managedRoot(a.str("root"))
			if err != nil {
				return nil, err
			}
			defer root.Close()
			name, err := managedName(a.str("path"), spec.name == "list")
			if err != nil {
				return nil, err
			}
			switch spec.name {
			case "list":
				entries, e := readMCPDirectorySnapshot(root, name)
				if e != nil {
					return nil, e
				}
				return mcpDirectoryPage(entries, a.number("offset", 0), a.number("limit", 100)), nil
			case "read":
				f, e := root.Open(name)
				if e != nil {
					return nil, e
				}
				defer f.Close()
				offset, _ := a["offset"].(float64)
				off := int64(offset)
				if _, e = f.Seek(off, 0); e != nil {
					return nil, e
				}
				lim := a.number("limit", 65536)
				b, e := io.ReadAll(io.LimitReader(f, int64(lim+1)))
				if e != nil {
					return nil, e
				}
				more := len(b) > lim
				if more {
					b = b[:lim]
				}
				enc, content := "utf8", string(b)
				if !utf8.Valid(b) {
					enc, content = "base64", base64.StdEncoding.EncodeToString(b)
				}
				return fields{"content": content, "encoding": enc, "nextOffset": off + int64(len(b)), "hasMore": more}, nil
			case "write":
				b := []byte(a.str("content"))
				if a.str("encoding") == "base64" {
					b, err = base64.StdEncoding.DecodeString(a.str("content"))
					if err != nil {
						return nil, err
					}
				}
				defer invalidateManagedDirectorySnapshots()
				_, _, err = writeManagedFile(ctx, root, name, bytes.NewReader(b), int64(len(b)))
				return nil, err
			case "mkdir":
				defer invalidateManagedDirectorySnapshots()
				return nil, root.MkdirAll(name, 0755)
			case "rename":
				dest, e := managedName(a.str("destination"), false)
				if e != nil {
					return nil, e
				}
				defer invalidateManagedDirectorySnapshots()
				return nil, root.Rename(name, dest)
			case "delete":
				defer invalidateManagedDirectorySnapshots()
				return nil, root.RemoveAll(name)
			}
			panic("unknown file operation")
		})
	}
	for _, op := range []struct{ kind, desc string }{
		{"upload", "Get a one-use URL to PUT a local file's raw bytes into the cloud. Creates or replaces the named file."},
		{"download", "Get a one-use URL to GET the named cloud file directly into a local file."},
	} {
		add("backend_file_"+op.kind+"_url", "files", op.desc, op.kind == "download", object(fields{"root": fields{"enum": AllowedCategories}, "path": word}, "root", "path"), func(ctx context.Context, a toolArgs) (any, error) {
			info, _ := ctx.Value(mcpContextKey{}).(mcpRequestInfo)
			file, err := prepareMCPFileTransfer(info, op.kind, a.str("root"), a.str("path"))
			if err != nil {
				return nil, err
			}
			token := uuid.NewString()
			transferTokensMu.Lock()
			transferTokens[token] = file
			transferTokensMu.Unlock()
			return file.mcpLink(info.clientBaseURL, token), nil
		})
	}
	add("backend_pull_file_from_device", "files", "Queue one device file for upload into a cloud root. GET the returned URL to download it. HTTP 409 means the device is still uploading.", false,
		object(fields{"udid": word, "sourcePath": word, "root": fields{"enum": AllowedCategories}, "targetPath": word}, "udid", "sourcePath", "root", "targetPath"), func(ctx context.Context, a toolArgs) (any, error) {
			source := strings.TrimPrefix(a.str("sourcePath"), "/")
			if _, err := managedName(source, false); err != nil {
				return nil, err
			}
			info, _ := ctx.Value(mcpContextKey{}).(mcpRequestInfo)
			return call(ctx, http.MethodPost, "/pull", fields{"deviceSN": a.str("udid"), "sourcePath": source,
				"category": a.str("root"), "path": a.str("targetPath"), "serverBaseUrl": info.deviceBaseURL})
		})
	for _, kind := range []string{"get", "set"} {
		props := fields{"name": word}
		required := []string{"name"}
		if kind == "set" {
			props["config"] = dict
			required = append(required, "config")
		}
		add("backend_"+kind+"_script_config", "scripts", "Read or update the default Config in a cloud script's lua/scripts/main.json.", kind == "get", object(props, required...), func(ctx context.Context, a toolArgs) (any, error) {
			r, e := managedRoot("scripts")
			if e != nil {
				return nil, e
			}
			defer r.Close()
			name, e := managedName(a.str("name"), false)
			if e != nil {
				return nil, e
			}
			path := filepath.Join(name, "lua", "scripts", "main.json")
			b, e := r.ReadFile(path)
			if e != nil {
				return nil, e
			}
			var obj fields
			if e = json.Unmarshal(b, &obj); e != nil || obj == nil {
				return nil, errors.New("invalid main.json")
			}
			if kind == "get" {
				return obj, nil
			}
			if e = validateScriptMainConfig(obj, a["config"].(map[string]any)); e != nil {
				return nil, e
			}
			obj["Config"] = a["config"]
			b, e = json.MarshalIndent(obj, "", "  ")
			if e != nil {
				return nil, e
			}
			defer invalidateManagedDirectorySnapshots()
			_, _, e = writeManagedFile(ctx, r, path, bytes.NewReader(b), int64(len(b)))
			return nil, e
		})
	}
	add("backend_list_scripts", "scripts", "List runnable cloud scripts and projects.", true, object(nil), func(context.Context, toolArgs) (any, error) {
		root, err := managedRoot("scripts")
		if err != nil {
			return nil, err
		}
		defer root.Close()
		entries, err := fs.ReadDir(root.FS(), ".")
		if err != nil {
			return nil, err
		}
		list := []string{}
		for _, v := range entries {
			n := v.Name()
			if strings.HasPrefix(n, ".") {
				continue
			}
			isDir := v.IsDir()
			if v.Type()&fs.ModeSymlink != 0 {
				info, e := root.Stat(n)
				if e != nil {
					continue
				}
				isDir = info.IsDir()
			}
			ext := strings.ToLower(filepath.Ext(n))
			if (!isDir && (ext == ".lua" || ext == ".xxt")) || (isDir && ext == ".xpp") {
				list = append(list, n)
				continue
			}
			if isDir {
				for _, f := range []string{"main.lua", "main.xxt"} {
					if info, e := root.Stat(filepath.Join(n, "lua", "scripts", f)); e == nil && info.Mode().IsRegular() {
						list = append(list, n)
						break
					}
				}
			}
		}
		return fields{"scripts": list}, nil
	})
	for _, op := range []struct{ id, path string }{{"device_upload_script", "/send"}, {"device_send_script_and_run", "/run"}, {"backend_push_file_to_devices", "/push"}} {
		props := fields{"udid": word, "deviceIds": names, "sourcePath": word}
		required := []string{"sourcePath"}
		if op.path == "/push" {
			props["root"] = fields{"enum": AllowedCategories}
			props["targetPath"] = word
			required = append(required, "root", "targetPath")
		} else {
			props["selectedGroups"] = names
		}
		add(op.id, "scripts", "Distribute a managed source to udid or deviceIds. Results describe dispatch per device. For scripts, selectedGroups selects configuration overrides.", false, object(props, required...), func(ctx context.Context, a toolArgs) (any, error) {
			ids := []string{}
			if id := a.str("udid"); id != "" {
				ids = append(ids, id)
			}
			if _, ok := a["deviceIds"]; ok {
				ids = append(ids, a.strings("deviceIds")...)
			}
			ids = uniqueDeviceIDs(ids)
			if len(ids) == 0 {
				return nil, errors.New("udid or deviceIds is required")
			}
			category := "scripts"
			if op.path == "/push" {
				category = a.str("root")
				if _, e := managedName(a.str("targetPath"), false); e != nil {
					return nil, e
				}
			}
			name, err := managedName(a.str("sourcePath"), false)
			if err != nil {
				return nil, err
			}
			root, err := managedRoot(category)
			if err != nil {
				return nil, err
			}
			defer root.Close()
			targets := snapshotDeviceConns(ctx, ids)
			var source mcpDistributionSource
			if len(targets) == 0 {
				source.offline, err = inspectOfflineMCPSource(ctx, root, name)
				if err != nil {
					return nil, err
				}
			} else {
				var dir string
				dir, source, err = stageMCPSource(ctx, root, name)
				if err != nil {
					return nil, err
				}
				defer func() {
					if len(source.fileMD5) > 0 {
						time.AfterFunc(transferTokenTTLForTimeout(defaultTransferTimeoutSec)+time.Minute, func() { os.RemoveAll(dir) })
					} else {
						os.RemoveAll(dir)
					}
				}()
			}
			info, _ := ctx.Value(mcpContextKey{}).(mcpRequestInfo)
			if info.deviceBaseURL == "" {
				return nil, errors.New("missing device-reachable cloud URL")
			}
			body := fields{"serverBaseUrl": info.deviceBaseURL, "devices": ids, "name": a.str("sourcePath"), "selectedGroups": a["selectedGroups"]}
			if op.path == "/push" {
				body = fields{"serverBaseUrl": info.deviceBaseURL, "category": category, "path": a.str("sourcePath"), "targetPath": a.str("targetPath"), "deviceSNs": ids}
			}
			source.targets = targets
			result, err := call(context.WithValue(ctx, mcpStageKey{}, source), "POST", op.path, body)
			if err == nil && op.path == "/push" {
				response := result.(map[string]any)
				for _, v := range response["results"].([]any) {
					row := v.(map[string]any)
					delete(row, "token")
					if row["success"] == true {
						row["state"] = "queued"
					} else {
						row["state"] = "failed"
					}
				}
			}
			return result, err
		})
	}
	return ops
}
