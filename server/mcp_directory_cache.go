package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	mcpDirectorySnapshotTTL        = 2 * time.Second
	mcpDirectorySnapshotMaxDirs    = 32
	mcpDirectorySnapshotMaxEntries = 64 * 1024
)

type mcpDirectoryKey struct {
	root string
	name string
}

type mcpDirectorySnapshot struct {
	entries   []fs.DirEntry
	version   os.FileInfo
	expiresAt time.Time
}

var mcpDirectorySnapshots = struct {
	sync.Mutex
	generation uint64
	entries    int
	dirs       map[mcpDirectoryKey]mcpDirectorySnapshot
}{dirs: make(map[mcpDirectoryKey]mcpDirectorySnapshot)}

func invalidateManagedDirectorySnapshots() {
	mcpDirectorySnapshots.Lock()
	mcpDirectorySnapshots.generation++
	mcpDirectorySnapshots.entries = 0
	clear(mcpDirectorySnapshots.dirs)
	mcpDirectorySnapshots.Unlock()
}

func readMCPDirectorySnapshot(root *os.Root, name string) ([]fs.DirEntry, error) {
	// 即使分页命中缓存，也从托管根重新打开目录，重新检查符号链接、访问权限和目录身份。
	dir, err := root.Open(filepath.ToSlash(name))
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	version, err := dir.Stat()
	if err != nil {
		return nil, err
	}
	key := mcpDirectoryKey{root: root.Name(), name: name}
	cache := &mcpDirectorySnapshots
	cache.Lock()
	generation := cache.generation
	now := time.Now()
	if snapshot, ok := cache.dirs[key]; ok && now.Before(snapshot.expiresAt) && sameMCPDirectoryVersion(snapshot.version, version) {
		cache.Unlock()
		return snapshot.entries, nil
	}
	cache.Unlock()

	entries, err := dir.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	slices.SortFunc(entries, func(a, b fs.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	if len(entries) > mcpDirectorySnapshotMaxEntries {
		return entries, nil
	}
	current, err := dir.Stat()
	if err != nil || !sameMCPDirectoryVersion(version, current) {
		return entries, nil
	}

	cache.Lock()
	defer cache.Unlock()
	// 旧扫描可能与托管写入并发，写入完成后禁止它重新填充缓存。
	if generation != cache.generation {
		return entries, nil
	}
	cache.entries -= len(cache.dirs[key].entries)
	delete(cache.dirs, key)
	for len(cache.dirs) >= mcpDirectorySnapshotMaxDirs || cache.entries+len(entries) > mcpDirectorySnapshotMaxEntries {
		var oldest mcpDirectoryKey
		var expires time.Time
		for k, previous := range cache.dirs {
			if expires.IsZero() || previous.expiresAt.Before(expires) {
				oldest, expires = k, previous.expiresAt
			}
		}
		cache.entries -= len(cache.dirs[oldest].entries)
		delete(cache.dirs, oldest)
	}
	cache.dirs[key] = mcpDirectorySnapshot{entries: entries, version: version, expiresAt: now.Add(mcpDirectorySnapshotTTL)}
	cache.entries += len(entries)
	return entries, nil
}

func sameMCPDirectoryVersion(a, b os.FileInfo) bool {
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

func mcpDirectoryPage(entries []fs.DirEntry, offset, limit int) fields {
	start := min(len(entries), offset)
	end := min(len(entries), start+limit)
	list := make([]fields, 0, end-start)
	for _, entry := range entries[start:end] {
		list = append(list, fields{"name": entry.Name(), "directory": entry.IsDir(), "symlink": entry.Type()&fs.ModeSymlink != 0})
	}
	return fields{"entries": list, "nextOffset": end, "hasMore": end < len(entries)}
}
