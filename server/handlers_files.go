package main

import (
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/gin-gonic/gin"
)

// isValidCategory checks if a category is valid
func isValidCategory(category string) bool {
	for _, c := range AllowedCategories {
		if c == category {
			return true
		}
	}
	return false
}

func classifyEntry(parentPath string, entry os.DirEntry, includeMeta bool) (fileType string, size int64, modTime string, isSymlink bool) {
	entryType := entry.Type()
	if !includeMeta {
		// os.ReadDir 已在文件系统未报告类型时查询元数据，零类型表示普通文件。
		switch entryType {
		case 0:
			return "file", 0, "", false
		case os.ModeDir:
			return "dir", 0, "", false
		}
	}

	fileType = "file"
	entryPath := filepath.Join(parentPath, entry.Name())
	isSymlink = entryType&os.ModeSymlink != 0
	if entryType == 0 {
		if info, err := os.Lstat(entryPath); err == nil {
			isSymlink = info.Mode()&os.ModeSymlink != 0
		}
	}

	// Follow symlink targets so linked directories can be browsed like normal folders.
	info, err := os.Stat(entryPath)
	if err != nil {
		if entry.IsDir() {
			fileType = "dir"
		}
		if includeMeta {
			if fallbackInfo, fallbackErr := os.Lstat(entryPath); fallbackErr == nil {
				size = fallbackInfo.Size()
				modTime = fallbackInfo.ModTime().Format("2006-01-02 15:04:05")
			} else if fallbackInfo, fallbackErr := entry.Info(); fallbackErr == nil {
				size = fallbackInfo.Size()
				modTime = fallbackInfo.ModTime().Format("2006-01-02 15:04:05")
			}
		}
		return
	}

	if info.IsDir() {
		fileType = "dir"
	}
	if includeMeta {
		size = info.Size()
		modTime = info.ModTime().Format("2006-01-02 15:04:05")
	}
	return
}

func isPathWithinAbsBase(absBaseDir, absTargetPath string) bool {
	base := filepath.Clean(absBaseDir)
	target := filepath.Clean(absTargetPath)

	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	if rel == ".." {
		return false
	}
	if filepath.IsAbs(rel) {
		return false
	}
	return !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// sanitizeRelativeItemPath validates a relative path used by batch operations.
// It rejects absolute paths and parent traversal segments.
func sanitizeRelativeItemPath(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("item path is required")
	}

	// Treat both slash styles as separators for user input.
	normalized := strings.ReplaceAll(trimmed, "\\", "/")
	if strings.HasPrefix(normalized, "/") {
		return "", fmt.Errorf("item path must be relative")
	}
	// Reject Windows drive-absolute paths (e.g. C:/...).
	if len(normalized) >= 2 && normalized[1] == ':' {
		return "", fmt.Errorf("item path must be relative")
	}

	cleaned := path.Clean(normalized)
	if cleaned == "." || cleaned == "/" {
		return "", fmt.Errorf("item path is invalid")
	}
	if cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return "", fmt.Errorf("item path traversal detected")
	}

	return filepath.FromSlash(cleaned), nil
}

// validatePath validates a path within a category and returns the absolute path
func validatePath(category, subPath string) (string, error) {
	if !isValidCategory(category) {
		return "", fmt.Errorf("invalid category: %s", category)
	}

	baseDir := filepath.Join(serverConfig.DataDir, category)
	absBaseDir, err := filepath.Abs(baseDir)
	if err != nil {
		return "", err
	}

	cleanSubPath := filepath.Clean("/" + subPath)
	if cleanSubPath == "/" {
		cleanSubPath = ""
	}

	targetPath := filepath.Join(absBaseDir, cleanSubPath)
	absTargetPath, err := filepath.Abs(targetPath)
	if err != nil {
		return "", err
	}

	if !isPathWithinAbsBase(absBaseDir, absTargetPath) {
		return "", fmt.Errorf("path traversal detected")
	}

	return absTargetPath, nil
}

// validateFileName ensures a name does not contain path separators or traversal.
func validateFileName(name string) error {
	if name == "" {
		return fmt.Errorf("name is required")
	}
	if name == "." || name == ".." {
		return fmt.Errorf("invalid name")
	}
	// Reject path separators to avoid traversal like ../
	if strings.Contains(name, "/") || strings.Contains(name, "\\") {
		return fmt.Errorf("name cannot contain path separators")
	}
	return nil
}

// serverFilesListHandler handles GET /api/server-files/list
func serverFilesListHandler(c *gin.Context) {
	category := c.DefaultQuery("category", "scripts")
	subPath := c.DefaultQuery("path", "")
	includeMeta := false
	if metaParam, ok := c.GetQuery("meta"); ok {
		switch strings.ToLower(metaParam) {
		case "0", "false", "no":
			includeMeta = false
		case "1", "true", "yes":
			includeMeta = true
		}
	}

	targetPath, err := validatePath(category, subPath)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	info, err := os.Stat(targetPath)
	if os.IsNotExist(err) {
		// 未初始化的分类仍显示为空，但扫描途中消失的子目录不能被当成空目录而漏发。
		if path.Clean("/"+subPath) == "/" {
			c.JSON(http.StatusOK, gin.H{"files": []ServerFileItem{}, "path": subPath, "category": category})
		} else {
			jsonError(c, http.StatusNotFound, "file not found")
		}
		return
	}
	if err != nil {
		jsonError(c, http.StatusInternalServerError, err.Error())
		return
	}

	if !info.IsDir() {
		jsonError(c, http.StatusBadRequest, "path is not a directory")
		return
	}

	entries, err := os.ReadDir(targetPath)
	if os.IsNotExist(err) {
		jsonError(c, http.StatusNotFound, "file not found")
		return
	}
	if err != nil {
		jsonError(c, http.StatusInternalServerError, err.Error())
		return
	}

	files := make([]ServerFileItem, 0, len(entries))
	for _, entry := range entries {
		fileType, size, modTime, isSymlink := classifyEntry(targetPath, entry, includeMeta)

		files = append(files, ServerFileItem{
			Name:      entry.Name(),
			Type:      fileType,
			Size:      size,
			ModTime:   modTime,
			IsSymlink: isSymlink,
		})
	}

	c.JSON(http.StatusOK, gin.H{"files": files, "path": subPath, "category": category})
}

// serverFilesUploadHandler handles POST /api/server-files/upload
func serverFilesUploadHandler(c *gin.Context) {
	// DefaultPostForm 会忽略首次解析错误；必须先解析，否则后续 FormFile 只能看到丢失上下文的二次错误。
	form, err := c.MultipartForm()
	if err != nil {
		status, code := http.StatusBadRequest, "error.file.upload_invalid"
		var pathErr *os.PathError
		var networkErr net.Error
		switch {
		case errors.As(err, &pathErr):
			status, code = http.StatusInternalServerError, "error.file.upload_storage_failed"
		case errors.As(err, &networkErr) && networkErr.Timeout():
			status, code = http.StatusRequestTimeout, "error.request.timeout"
		case errors.Is(err, io.ErrUnexpectedEOF):
			code = "error.file.upload_interrupted"
		}
		log.Printf("[upload] multipart parse failed: contentType=%q contentLength=%d transferEncoding=%v error=%v", c.GetHeader("Content-Type"), c.Request.ContentLength, c.Request.TransferEncoding, err)
		jsonErrorWithDetail(c, status, code, err.Error())
		return
	}
	defer form.RemoveAll()

	category := c.DefaultPostForm("category", "scripts")
	subPath := c.DefaultPostForm("path", "")

	targetDir, err := validatePath(category, subPath)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	err = os.MkdirAll(targetDir, 0755)
	invalidateManagedDirectorySnapshots()
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to create directory")
		return
	}

	file, header, err := c.Request.FormFile("file")
	if err != nil {
		if errors.Is(err, http.ErrMissingFile) {
			log.Printf("[upload] file field missing: contentType=%q contentLength=%d fileFields=%d", c.GetHeader("Content-Type"), c.Request.ContentLength, len(form.File))
			jsonError(c, http.StatusBadRequest, "no file uploaded")
		} else {
			log.Printf("[upload] failed to open uploaded file: %v", err)
			jsonErrorWithDetail(c, http.StatusInternalServerError, "error.file.open_failed", err.Error())
		}
		return
	}
	defer file.Close()

	fileName := filepath.Base(strings.ReplaceAll(header.Filename, "\\", "/"))
	if err := validateFileName(fileName); err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	if category == "scripts" && isLanControlArchiveFileName(fileName) {
		result, err := installLanControlArchiveFromReader(serverConfig.DataDir, fileName, file, "", false)
		if err != nil {
			status := http.StatusBadRequest
			if strings.Contains(err.Error(), "already exists") {
				status = http.StatusConflict
			}
			jsonError(c, status, err.Error())
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"success":     true,
			"filename":    fileName,
			"path":        result.ScriptPath,
			"category":    category,
			"installed":   true,
			"installName": result.InstallName,
			"scriptPath":  result.ScriptPath,
		})
		return
	}

	targetFilePath := filepath.Join(targetDir, fileName)

	baseDir := filepath.Join(serverConfig.DataDir, category)
	absBaseDir, err := filepath.Abs(baseDir)
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to resolve base path")
		return
	}
	absTargetFile, err := filepath.Abs(targetFilePath)
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to resolve file path")
		return
	}
	if !isPathWithinAbsBase(absBaseDir, absTargetFile) {
		jsonError(c, http.StatusBadRequest, "invalid file path")
		return
	}

	_, _, err = replaceUploadedFile(c.Request.Context(), absTargetFile, file, header.Size)
	invalidateManagedDirectorySnapshots()
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to save file")
		return
	}

	debugLogf("📤 File uploaded: %s/%s/%s", category, subPath, header.Filename)

	c.JSON(http.StatusOK, gin.H{
		"success":  true,
		"filename": fileName,
		"path":     filepath.Join(subPath, fileName),
		"category": category,
	})
}

// serverFilesDownloadHandler handles GET /api/server-files/download/*path
func serverFilesDownloadHandler(c *gin.Context) {
	fullPath := c.Param("path")
	if fullPath == "" || fullPath == "/" {
		jsonError(c, http.StatusBadRequest, "path is required")
		return
	}

	fullPath = strings.TrimPrefix(fullPath, "/")
	parts := strings.SplitN(fullPath, "/", 2)
	if len(parts) < 2 {
		jsonError(c, http.StatusBadRequest, "invalid path format")
		return
	}

	category := parts[0]
	filePath := parts[1]

	targetPath, err := validatePath(category, filePath)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	info, err := os.Stat(targetPath)
	if os.IsNotExist(err) {
		jsonError(c, http.StatusNotFound, "file not found")
		return
	}
	if err != nil {
		jsonError(c, http.StatusInternalServerError, err.Error())
		return
	}

	if info.IsDir() {
		jsonError(c, http.StatusBadRequest, "cannot download a directory")
		return
	}

	fileName := filepath.Base(targetPath)
	ext := filepath.Ext(fileName)
	mimeType := mime.TypeByExtension(ext)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}

	c.Header("Content-Type", mimeType)
	// 部分浏览器会再次解码普通 filename 中的百分号，扩展参数才能保留原始名称。
	c.Header("Content-Disposition", "attachment; filename*=UTF-8''"+strings.ReplaceAll(url.QueryEscape(fileName), "+", "%20"))
	// Large browser downloads can legitimately exceed the server global WriteTimeout.
	// Clear per-request deadlines for this response to avoid mid-transfer truncation.
	clearTransferRequestDeadlines(c)
	c.File(targetPath)
}

func deleteServerFile(category, subPath string) (int, error) {
	if category == "" || subPath == "" {
		return http.StatusBadRequest, fmt.Errorf("category and path are required")
	}

	targetPath, err := validatePath(category, subPath)
	if err != nil {
		return http.StatusBadRequest, err
	}

	baseDir := filepath.Join(serverConfig.DataDir, category)
	absBaseDir, err := filepath.Abs(baseDir)
	if err != nil {
		return http.StatusInternalServerError, err
	}
	if targetPath == absBaseDir {
		return http.StatusBadRequest, fmt.Errorf("cannot delete root category directory")
	}

	info, err := os.Lstat(targetPath)
	if os.IsNotExist(err) {
		return http.StatusNotFound, fmt.Errorf("file or directory not found")
	}
	if err != nil {
		return http.StatusInternalServerError, err
	}

	defer invalidateManagedDirectorySnapshots()
	// Never recurse into symlink targets; remove the symlink itself only.
	if info.Mode()&os.ModeSymlink != 0 {
		err = os.Remove(targetPath)
	} else if info.IsDir() {
		err = os.RemoveAll(targetPath)
	} else {
		err = os.Remove(targetPath)
	}

	if err != nil {
		return http.StatusInternalServerError, fmt.Errorf("failed to delete")
	}

	debugLogf("🗑️ Deleted: %s/%s", category, subPath)
	return http.StatusOK, nil
}

// serverFilesDeleteHandler handles DELETE /api/server-files/delete
func serverFilesDeleteHandler(c *gin.Context) {
	category := c.Query("category")
	subPath := c.Query("path")
	if status, err := deleteServerFile(category, subPath); err != nil {
		jsonError(c, status, err.Error())
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success":  true,
		"path":     subPath,
		"category": category,
	})
}

func serverFilesBatchDeleteHandler(c *gin.Context) {
	var req struct {
		Category string   `json:"category"`
		Path     string   `json:"path"`
		Items    []string `json:"items"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Items) == 0 {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}
	if _, err := validatePath(req.Category, req.Path); err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	clearTransferRequestDeadlines(c)
	successCount := 0
	var failures []serverFilesBatchFailure
	for _, item := range req.Items {
		if err := c.Request.Context().Err(); err != nil {
			failures = append(failures, buildServerFilesBatchFailure(item, err))
			continue
		}
		// 只接受当前目录的直接子项，不能通过单个选中项进入其他目录或删除分类根目录。
		if err := validateFileName(item); err != nil {
			failures = append(failures, buildServerFilesBatchFailure(item, err))
			continue
		}
		if _, err := deleteServerFile(req.Category, filepath.Join(req.Path, item)); err != nil {
			failures = append(failures, buildServerFilesBatchFailure(item, err))
			continue
		}
		successCount++
	}
	respondServerFilesBatch(c, len(req.Items), successCount, failures)
}

// serverFilesCreateHandler handles POST /api/server-files/create
func serverFilesCreateHandler(c *gin.Context) {
	var req struct {
		Category string `json:"category"`
		Path     string `json:"path"`
		Name     string `json:"name"`
		Type     string `json:"type"`
		Content  string `json:"content,omitempty"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}

	if req.Name == "" {
		jsonError(c, http.StatusBadRequest, "name is required")
		return
	}
	if err := validateFileName(req.Name); err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	if req.Type != "file" && req.Type != "dir" {
		jsonError(c, http.StatusBadRequest, "type must be 'file' or 'dir'")
		return
	}

	targetDir, err := validatePath(req.Category, req.Path)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	err = os.MkdirAll(targetDir, 0755)
	invalidateManagedDirectorySnapshots()
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to create parent directory")
		return
	}

	targetPath := filepath.Join(targetDir, req.Name)

	baseDir := filepath.Join(serverConfig.DataDir, req.Category)
	absBaseDir, err := filepath.Abs(baseDir)
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to resolve base path")
		return
	}
	absTargetPath, err := filepath.Abs(targetPath)
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to resolve target path")
		return
	}
	if !isPathWithinAbsBase(absBaseDir, absTargetPath) {
		jsonError(c, http.StatusBadRequest, "invalid path")
		return
	}

	if _, err := os.Stat(targetPath); !os.IsNotExist(err) {
		jsonError(c, http.StatusBadRequest, "file or directory already exists")
		return
	}

	if req.Type == "dir" {
		err := os.MkdirAll(targetPath, 0755)
		invalidateManagedDirectorySnapshots()
		if err != nil {
			jsonError(c, http.StatusInternalServerError, "failed to create directory")
			return
		}
		debugLogf("📁 Created directory: %s/%s/%s", req.Category, req.Path, req.Name)
	} else {
		file, err := os.Create(targetPath)
		invalidateManagedDirectorySnapshots()
		if err != nil {
			jsonError(c, http.StatusInternalServerError, "failed to create file")
			return
		}
		defer file.Close()

		if req.Content != "" {
			if _, err := file.WriteString(req.Content); err != nil {
				jsonError(c, http.StatusInternalServerError, "failed to write file content")
				return
			}
		}
		debugLogf("📄 Created file: %s/%s/%s", req.Category, req.Path, req.Name)
	}

	c.JSON(http.StatusOK, gin.H{
		"success":  true,
		"name":     req.Name,
		"type":     req.Type,
		"path":     req.Path,
		"category": req.Category,
	})
}

// serverFilesRenameHandler handles POST /api/server-files/rename
func serverFilesRenameHandler(c *gin.Context) {
	var req struct {
		Category string `json:"category"`
		Path     string `json:"path"`
		OldName  string `json:"oldName"`
		NewName  string `json:"newName"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}

	if req.OldName == "" || req.NewName == "" {
		jsonError(c, http.StatusBadRequest, "oldName and newName are required")
		return
	}
	if err := validateFileName(req.OldName); err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}
	if err := validateFileName(req.NewName); err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	targetDir, err := validatePath(req.Category, req.Path)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	oldPath := filepath.Join(targetDir, req.OldName)
	newPath := filepath.Join(targetDir, req.NewName)

	if err := os.Rename(oldPath, newPath); err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to rename")
		return
	}
	invalidateManagedDirectorySnapshots()

	debugLogf("📝 Renamed: %s/%s -> %s", req.Category, req.OldName, req.NewName)

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// serverFilesReadHandler handles GET /api/server-files/read
func serverFilesReadHandler(c *gin.Context) {
	category := c.Query("category")
	subPath := c.Query("path")

	if category == "" || subPath == "" {
		jsonError(c, http.StatusBadRequest, "category and path are required")
		return
	}

	targetPath, err := validatePath(category, subPath)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	info, err := os.Stat(targetPath)
	if os.IsNotExist(err) {
		jsonError(c, http.StatusNotFound, "file not found")
		return
	}
	if err != nil {
		jsonError(c, http.StatusInternalServerError, err.Error())
		return
	}

	if info.IsDir() {
		jsonError(c, http.StatusBadRequest, "cannot read a directory")
		return
	}

	if info.Size() > MaxFileSize {
		jsonError(c, http.StatusBadRequest, "file too large (max 5MB)")
		return
	}

	content, err := os.ReadFile(targetPath)
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to read file")
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"content": string(content),
		"size":    info.Size(),
	})
}

// serverFilesSaveHandler handles POST /api/server-files/save
func serverFilesSaveHandler(c *gin.Context) {
	var req struct {
		Category string `json:"category"`
		Path     string `json:"path"`
		Content  string `json:"content"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}

	if req.Category == "" || req.Path == "" {
		jsonError(c, http.StatusBadRequest, "category and path are required")
		return
	}

	targetPath, err := validatePath(req.Category, req.Path)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	info, err := os.Stat(targetPath)
	if os.IsNotExist(err) {
		jsonError(c, http.StatusNotFound, "file not found")
		return
	}
	if err != nil {
		jsonError(c, http.StatusInternalServerError, err.Error())
		return
	}

	if info.IsDir() {
		jsonError(c, http.StatusBadRequest, "cannot write to a directory")
		return
	}

	err = os.WriteFile(targetPath, []byte(req.Content), 0644)
	invalidateManagedDirectorySnapshots()
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to save file")
		return
	}

	debugLogf("💾 Saved file: %s/%s", req.Category, req.Path)

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"path":    req.Path,
	})
}

// serverFilesOpenLocalHandler handles POST /api/server-files/open-local
func serverFilesOpenLocalHandler(c *gin.Context) {
	if !isLocalRequest(c) {
		jsonError(c, http.StatusForbidden, "only allowed from local machine")
		return
	}

	var req struct {
		Category string `json:"category"`
		Path     string `json:"path"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	targetPath, err := validatePath(req.Category, req.Path)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return
	}

	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("explorer", targetPath)
	case "darwin":
		cmd = exec.Command("open", targetPath)
	default:
		cmd = exec.Command("xdg-open", targetPath)
	}

	if err := cmd.Start(); err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to open: "+err.Error())
		return
	}

	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

func copySymlink(src, dst string) error {
	target, err := os.Readlink(src)
	if err != nil {
		return err
	}
	return os.Symlink(target, dst)
}

func copyPathPreserveSymlink(src, dst string) error {
	srcInfo, err := os.Lstat(src)
	if err != nil {
		return err
	}

	if srcInfo.Mode()&os.ModeSymlink != 0 {
		return copySymlink(src, dst)
	}
	if srcInfo.IsDir() {
		return copyDirRecursive(src, dst)
	}
	return copyFile(src, dst)
}

// copyDirRecursive recursively copies a directory while preserving symlink entries.
func copyDirRecursive(src, dst string) error {
	srcInfo, err := os.Stat(src)
	if err != nil {
		return err
	}

	if err := os.MkdirAll(dst, srcInfo.Mode()); err != nil {
		return err
	}

	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}

	for _, entry := range entries {
		srcPath := filepath.Join(src, entry.Name())
		dstPath := filepath.Join(dst, entry.Name())

		entryInfo, err := os.Lstat(srcPath)
		if err != nil {
			return err
		}

		if entryInfo.Mode()&os.ModeSymlink != 0 {
			if err := copySymlink(srcPath, dstPath); err != nil {
				return err
			}
		} else if entry.IsDir() {
			if err := copyDirRecursive(srcPath, dstPath); err != nil {
				return err
			}
		} else {
			if err := copyFile(srcPath, dstPath); err != nil {
				return err
			}
		}
	}

	return nil
}

// copyFile copies a single file
func copyFile(src, dst string) error {
	srcFile, err := os.Open(src)
	if err != nil {
		return err
	}
	defer srcFile.Close()

	srcInfo, err := srcFile.Stat()
	if err != nil {
		return err
	}

	dstFile, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer dstFile.Close()

	if _, err := io.Copy(dstFile, srcFile); err != nil {
		return err
	}

	return os.Chmod(dst, srcInfo.Mode())
}

type serverFilesBatchRequest struct {
	Category    string   `json:"category"`
	SrcCategory string   `json:"srcCategory"`
	DstCategory string   `json:"dstCategory"`
	Items       []string `json:"items"`
	SrcPath     string   `json:"srcPath"`
	DstPath     string   `json:"dstPath"`
}

type serverFilesBatchContext struct {
	request       serverFilesBatchRequest
	srcCategory   string
	dstCategory   string
	srcDir        string
	dstDir        string
	absSrcBaseDir string
	absDstBaseDir string
}

type serverFilesBatchItem struct {
	sourcePath      string
	destinationPath string
}

type serverFilesBatchOperation func(serverFilesBatchItem) error

type serverFilesBatchFailure struct {
	item string
	raw  string
	spec messageSpec
}

type serverFilesBatchErrorItem struct {
	Item        string         `json:"item"`
	Error       string         `json:"error"`
	ErrorCode   string         `json:"errorCode"`
	ErrorParams map[string]any `json:"errorParams,omitempty"`
	Detail      string         `json:"detail,omitempty"`
}

func resolveServerFilesBatchContext(c *gin.Context, action string) (serverFilesBatchContext, bool) {
	var req serverFilesBatchRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return serverFilesBatchContext{}, false
	}

	if len(req.Items) == 0 {
		jsonError(c, http.StatusBadRequest, "no items to "+action)
		return serverFilesBatchContext{}, false
	}

	srcCategory := req.SrcCategory
	dstCategory := req.DstCategory
	if srcCategory == "" {
		srcCategory = req.Category
	}
	if dstCategory == "" {
		dstCategory = req.Category
	}

	srcDir, err := validatePath(srcCategory, req.SrcPath)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return serverFilesBatchContext{}, false
	}

	dstDir, err := validatePath(dstCategory, req.DstPath)
	if err != nil {
		jsonError(c, http.StatusBadRequest, err.Error())
		return serverFilesBatchContext{}, false
	}

	err = os.MkdirAll(dstDir, 0755)
	invalidateManagedDirectorySnapshots()
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to create destination directory")
		return serverFilesBatchContext{}, false
	}

	absSrcBaseDir, err := filepath.Abs(filepath.Join(serverConfig.DataDir, srcCategory))
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to resolve source base path")
		return serverFilesBatchContext{}, false
	}
	absDstBaseDir, err := filepath.Abs(filepath.Join(serverConfig.DataDir, dstCategory))
	if err != nil {
		jsonError(c, http.StatusInternalServerError, "failed to resolve destination base path")
		return serverFilesBatchContext{}, false
	}

	return serverFilesBatchContext{
		request:       req,
		srcCategory:   srcCategory,
		dstCategory:   dstCategory,
		srcDir:        srcDir,
		dstDir:        dstDir,
		absSrcBaseDir: absSrcBaseDir,
		absDstBaseDir: absDstBaseDir,
	}, true
}

func prepareServerFilesBatchItem(ctx serverFilesBatchContext, item string) (serverFilesBatchItem, error) {
	cleanItem, err := sanitizeRelativeItemPath(item)
	if err != nil {
		return serverFilesBatchItem{}, err
	}

	sourcePath := filepath.Join(ctx.srcDir, cleanItem)
	destinationPath := filepath.Join(ctx.dstDir, cleanItem)

	absSrcPath, err := filepath.Abs(sourcePath)
	if err != nil {
		return serverFilesBatchItem{}, fmt.Errorf("failed to resolve source path")
	}
	if !isPathWithinAbsBase(ctx.absSrcBaseDir, absSrcPath) {
		return serverFilesBatchItem{}, fmt.Errorf("source path traversal detected")
	}

	absDstPath, err := filepath.Abs(destinationPath)
	if err != nil {
		return serverFilesBatchItem{}, fmt.Errorf("failed to resolve destination path")
	}
	if !isPathWithinAbsBase(ctx.absDstBaseDir, absDstPath) {
		return serverFilesBatchItem{}, fmt.Errorf("destination path traversal detected")
	}

	if _, err := os.Lstat(sourcePath); os.IsNotExist(err) {
		return serverFilesBatchItem{}, fmt.Errorf("not found")
	} else if err != nil {
		return serverFilesBatchItem{}, err
	}

	if _, err := os.Lstat(destinationPath); !os.IsNotExist(err) {
		return serverFilesBatchItem{}, fmt.Errorf("already exists at destination")
	}

	return serverFilesBatchItem{sourcePath: sourcePath, destinationPath: destinationPath}, nil
}

func runServerFilesBatch(ctx serverFilesBatchContext, operate serverFilesBatchOperation) (int, []serverFilesBatchFailure) {
	successCount := 0
	var failures []serverFilesBatchFailure

	for _, item := range ctx.request.Items {
		batchItem, err := prepareServerFilesBatchItem(ctx, item)
		if err != nil {
			failures = append(failures, buildServerFilesBatchFailure(item, err))
			continue
		}

		if err := operate(batchItem); err != nil {
			failures = append(failures, buildServerFilesBatchFailure(item, err))
			continue
		}

		successCount++
	}

	return successCount, failures
}

func buildServerFilesBatchFailure(item string, err error) serverFilesBatchFailure {
	raw := err.Error()
	spec := resolveMessageSpec(raw)
	if _, known := translationCatalog[spec.Code]; !known {
		spec = messageSpec{Code: "error.request.failed", Detail: raw}
	}
	return serverFilesBatchFailure{item: item, raw: raw, spec: spec}
}

func respondServerFilesBatch(c *gin.Context, totalCount, successCount int, failures []serverFilesBatchFailure) {
	translator := requestTranslator(c)
	var errors []string
	errorItems := make([]serverFilesBatchErrorItem, 0, len(failures))
	for _, failure := range failures {
		errors = append(errors, fmt.Sprintf("%s: %s", failure.item, failure.raw))
		errorItems = append(errorItems, serverFilesBatchErrorItem{
			Item:        failure.item,
			Error:       translator.translateSpec(failure.spec),
			ErrorCode:   failure.spec.Code,
			ErrorParams: failure.spec.Params,
			Detail:      failure.spec.Detail,
		})
	}
	c.Header("Content-Language", translator.Locale())
	c.JSON(http.StatusOK, gin.H{
		"success":      successCount == totalCount,
		"successCount": successCount,
		"totalCount":   totalCount,
		"errors":       errors,
		"errorItems":   errorItems,
	})
}

func copyServerFilesBatchItem(item serverFilesBatchItem) error {
	return copyPathPreserveSymlink(item.sourcePath, item.destinationPath)
}

func moveServerFilesBatchItem(item serverFilesBatchItem) error {
	if err := os.Rename(item.sourcePath, item.destinationPath); err != nil {
		return movePathPreserveSymlink(item.sourcePath, item.destinationPath, err)
	}
	return nil
}

func movePathPreserveSymlink(srcPath, dstPath string, renameErr error) error {
	srcInfo, statErr := os.Lstat(srcPath)
	if os.IsNotExist(statErr) {
		return fmt.Errorf("not found")
	}
	if statErr != nil {
		return renameErr
	}
	if copyErr := copyPathPreserveSymlink(srcPath, dstPath); copyErr != nil {
		return copyErr
	}

	return removeMovedSource(srcPath, srcInfo)
}

func removeMovedSource(srcPath string, srcInfo os.FileInfo) error {
	switch {
	case srcInfo.Mode()&os.ModeSymlink != 0:
		if removeErr := os.Remove(srcPath); removeErr != nil {
			return fmt.Errorf("failed to remove source symlink: %v", removeErr)
		}
	case srcInfo.IsDir():
		if removeErr := os.RemoveAll(srcPath); removeErr != nil {
			return fmt.Errorf("failed to remove source directory: %v", removeErr)
		}
	default:
		if removeErr := os.Remove(srcPath); removeErr != nil {
			return fmt.Errorf("failed to remove source file: %v", removeErr)
		}
	}

	return nil
}

// serverFilesBatchCopyHandler handles POST /api/server-files/batch-copy
func serverFilesBatchCopyHandler(c *gin.Context) {
	ctx, ok := resolveServerFilesBatchContext(c, "copy")
	if !ok {
		return
	}

	successCount, failures := runServerFilesBatch(ctx, copyServerFilesBatchItem)
	invalidateManagedDirectorySnapshots()

	debugLogf("📋 Batch copy: %d/%d items copied from %s/%s to %s/%s", successCount, len(ctx.request.Items), ctx.srcCategory, ctx.request.SrcPath, ctx.dstCategory, ctx.request.DstPath)

	respondServerFilesBatch(c, len(ctx.request.Items), successCount, failures)
}

// serverFilesBatchMoveHandler handles POST /api/server-files/batch-move
func serverFilesBatchMoveHandler(c *gin.Context) {
	ctx, ok := resolveServerFilesBatchContext(c, "move")
	if !ok {
		return
	}

	successCount, failures := runServerFilesBatch(ctx, moveServerFilesBatchItem)
	invalidateManagedDirectorySnapshots()

	debugLogf("✂️ Batch move: %d/%d items moved from %s/%s to %s/%s", successCount, len(ctx.request.Items), ctx.srcCategory, ctx.request.SrcPath, ctx.dstCategory, ctx.request.DstPath)

	respondServerFilesBatch(c, len(ctx.request.Items), successCount, failures)
}
