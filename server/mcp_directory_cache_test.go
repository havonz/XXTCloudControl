package main

import (
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func TestMCPDirectoryPaginationInvalidation(t *testing.T) {
	dataDir := setupFileHandlersTestDataDir(t)
	rootPath := filepath.Join(dataDir, "files")
	if err := os.Mkdir(filepath.Join(rootPath, "dst"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootPath, "b"), []byte("b"), 0644); err != nil {
		t.Fatal(err)
	}
	invalidateManagedDirectorySnapshots()
	t.Cleanup(invalidateManagedDirectorySnapshots)
	ops := make(map[string]mcpOperation)
	for _, op := range managementMCPOperations() {
		ops[op.name] = op
	}
	call := func(op string, args toolArgs) any {
		t.Helper()
		args["root"] = "files"
		result, err := ops[op].run(t.Context(), args)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	assertPage := func(path string, offset, limit int, names []string, nextOffset int, hasMore bool) {
		t.Helper()
		page := call("backend_file_list", toolArgs{"path": path, "offset": float64(offset), "limit": float64(limit)}).(fields)
		entries := page["entries"].([]fields)
		got := make([]string, len(entries))
		for i, entry := range entries {
			got[i] = entry["name"].(string)
		}
		if !reflect.DeepEqual(got, names) || page["nextOffset"] != nextOffset || page["hasMore"] != hasMore {
			t.Fatalf("unexpected page %v", page)
		}
	}
	generation := func() uint64 {
		mcpDirectorySnapshots.Lock()
		defer mcpDirectorySnapshots.Unlock()
		return mcpDirectorySnapshots.generation
	}
	mutate := func(change func()) {
		t.Helper()
		previous := generation()
		change()
		if generation() == previous {
			t.Fatal("managed mutation did not advance the directory generation")
		}
	}

	assertPage("", 0, 1, []string{"b"}, 1, true)
	assertPage("", 1, 1, []string{"dst"}, 2, false)
	assertPage("", 15, 1, []string{}, 2, false)
	assertPage("dst", 0, 10, []string{}, 0, false)
	mutate(func() { call("backend_file_write", toolArgs{"path": "a", "content": "a"}) })
	assertPage("", 0, 3, []string{"a", "b", "dst"}, 3, false)
	mutate(func() { call("backend_file_rename", toolArgs{"path": "a", "destination": "c"}) })
	assertPage("", 1, 1, []string{"c"}, 2, true)
	mutate(func() { call("backend_file_delete", toolArgs{"path": "b"}) })
	assertPage("", 0, 3, []string{"c", "dst"}, 2, false)
	mutate(func() { call("backend_file_mkdir", toolArgs{"path": "src"}) })
	assertPage("", 0, 5, []string{"c", "dst", "src"}, 3, false)
	mutate(func() {
		if w := performJSONHandlerRequest(t, http.MethodPost, "/api/server-files/batch-copy", fields{
			"category": "files", "srcPath": "", "dstPath": "src", "items": []string{"c"},
		}, serverFilesBatchCopyHandler); w.Code != http.StatusOK {
			t.Fatalf("copy failed: %s", w.Body)
		}
	})
	assertPage("src", 0, 10, []string{"c"}, 1, false)
	mutate(func() {
		if w := performJSONHandlerRequest(t, http.MethodPost, "/api/server-files/batch-move", fields{
			"category": "files", "srcPath": "src", "dstPath": "dst", "items": []string{"c"},
		}, serverFilesBatchMoveHandler); w.Code != http.StatusOK {
			t.Fatalf("move failed: %s", w.Body)
		}
	})
	assertPage("src", 0, 10, []string{}, 0, false)
	assertPage("dst", 0, 10, []string{"c"}, 1, false)
	mutate(func() {
		token := TransferToken{Category: "files", FilePath: "dst/d", mcpLinks: t.Context()}
		if _, _, err := token.receiveUpload(t.Context(), strings.NewReader("new"), 3); err != nil {
			t.Fatal(err)
		}
	})
	assertPage("dst", 0, 10, []string{"c", "d"}, 2, false)
	if err := os.Rename(filepath.Join(rootPath, "dst"), filepath.Join(rootPath, "old")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(rootPath, "dst"), 0755); err != nil {
		t.Fatal(err)
	}
	assertPage("dst", 0, 10, []string{}, 0, false)
	if err := os.WriteFile(filepath.Join(rootPath, "dst", "external"), []byte("changed externally"), 0644); err != nil {
		t.Fatal(err)
	}
	assertPage("dst", 0, 10, []string{"external"}, 1, false)
}

func TestMCPDirectorySnapshotConcurrentMutation(t *testing.T) {
	rootPath := t.TempDir()
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	t.Cleanup(invalidateManagedDirectorySnapshots)
	if err := root.WriteFile("a", nil, 0644); err != nil {
		t.Fatal(err)
	}
	var readers sync.WaitGroup
	start := make(chan struct{})
	for range 4 {
		readers.Go(func() {
			<-start
			for range 50 {
				if _, err := readMCPDirectorySnapshot(root, "."); err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	close(start)
	for range 50 {
		for _, pair := range [][2]string{{"a", "b"}, {"b", "a"}} {
			if err := root.Rename(pair[0], pair[1]); err != nil {
				t.Error(err)
				break
			}
			invalidateManagedDirectorySnapshots()
		}
	}
	readers.Wait()
	entries, err := readMCPDirectorySnapshot(root, ".")
	if err != nil || len(entries) != 1 || entries[0].Name() != "a" {
		t.Fatalf("cached a stale snapshot: %v, %v", entries, err)
	}
}

func createListingBenchmarkDirectory(b *testing.B) string {
	b.Helper()
	dir := b.TempDir()
	for i := range 4000 {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("file-%05d.lua", i)), nil, 0644); err != nil {
			b.Fatal(err)
		}
	}
	return dir
}

func BenchmarkServerFileListingMetaDisabled(b *testing.B) {
	dir := createListingBenchmarkDirectory(b)
	for _, variant := range []struct {
		name     string
		classify func(string, os.DirEntry, bool) (string, int64, string, bool)
	}{
		{"PreviousStats", func(parent string, entry os.DirEntry, _ bool) (string, int64, string, bool) {
			// 基准目录均为普通文件，旧实现每个文件依次执行 Lstat 和 Stat。
			path := filepath.Join(parent, entry.Name())
			info, err := os.Lstat(path)
			isSymlink := err == nil && info.Mode()&os.ModeSymlink != 0
			kind := "file"
			if info, err := os.Stat(path); err == nil && info.IsDir() {
				kind = "dir"
			}
			return kind, 0, "", isSymlink
		}},
		{"DirEntryType", classifyEntry},
	} {
		b.Run(variant.name, func(b *testing.B) {
			for b.Loop() {
				entries, err := os.ReadDir(dir)
				if err != nil {
					b.Fatal(err)
				}
				files := make([]ServerFileItem, 0, len(entries))
				for _, entry := range entries {
					kind, size, modTime, isSymlink := variant.classify(dir, entry, false)
					files = append(files, ServerFileItem{Name: entry.Name(), Type: kind, Size: size, ModTime: modTime, IsSymlink: isSymlink})
				}
				if len(files) != 4000 {
					b.Fatal("unexpected file count")
				}
			}
		})
	}
}

func BenchmarkMCPDirectoryPagination(b *testing.B) {
	dir := createListingBenchmarkDirectory(b)
	root, err := os.OpenRoot(dir)
	if err != nil {
		b.Fatal(err)
	}
	defer root.Close()
	b.Cleanup(invalidateManagedDirectorySnapshots)
	const pageSize = 100
	for _, variant := range []struct {
		name string
		read func() ([]fs.DirEntry, error)
	}{
		{"ReadDirEachPage", func() ([]fs.DirEntry, error) { return fs.ReadDir(root.FS(), ".") }},
		{"DirectorySnapshot", func() ([]fs.DirEntry, error) { return readMCPDirectorySnapshot(root, ".") }},
	} {
		b.Run(variant.name, func(b *testing.B) {
			offset := 0
			for b.Loop() {
				entries, err := variant.read()
				if err != nil {
					b.Fatal(err)
				}
				page := mcpDirectoryPage(entries, offset, pageSize)
				offset = page["nextOffset"].(int) % 4000
			}
		})
	}
}
