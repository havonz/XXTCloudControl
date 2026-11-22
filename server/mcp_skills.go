package main

import (
	"archive/zip"
	"bytes"
	"context"
	"embed"
	"errors"
	"fmt"
	"hash/crc32"
	"io/fs"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"
)

//go:embed mcp_guide.md
var cloudMCPGuide string

//go:embed shared/xxtouch-script-skill/skills/xxtouch-script
//go:embed shared/xxtouch-script-skill/skills/xxtouch-script/assets/development-project-templates/*/.config shared/xxtouch-script-skill/skills/xxtouch-script/assets/development-project-templates/*/.vscode shared/xxtouch-script-skill/skills/xxtouch-script/assets/development-project-templates/*/res/.gitkeep
var scriptSkillFiles embed.FS

//go:embed shared/xxtouch-script-skill/skills/xxtouch-script/VERSION
var scriptSkillVersion string

const scriptSkillRoot = "shared/xxtouch-script-skill/skills/xxtouch-script"
const scriptSkillArchivePath = "/mcp/skills/xxtouch-script.zip"

// skill_read 和 ZIP 共用编译进服务端的文件；只有下载完整包时才需要压缩。
var scriptSkillArchive = sync.OnceValues(func() ([]byte, error) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	err := fs.WalkDir(scriptSkillFiles, scriptSkillRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := scriptSkillFiles.ReadFile(path)
		if err != nil {
			return err
		}
		h := &zip.FileHeader{Name: "xxtouch-script/" + strings.TrimPrefix(path, scriptSkillRoot+"/"), Method: zip.Deflate}
		h.SetMode(0644)
		if bytes.HasPrefix(data, []byte("#!")) {
			h.SetMode(0755)
		}
		w, err := z.CreateHeader(h)
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := z.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
})

func listCloudMCPSkills(ctx context.Context, _ toolArgs) (any, error) {
	info, _ := ctx.Value(mcpContextKey{}).(mcpRequestInfo)
	return fields{"skills": []fields{
		{"skill": "xxtcloudcontrol", "description": "Device control, Lua debugging and cloud distribution.", "readCall": fields{"name": "skill_read", "args": fields{"skill": "xxtcloudcontrol"}}},
		{"skill": "xxtouch-script", "version": strings.TrimSpace(scriptSkillVersion), "description": "XXTouch Lua APIs, projects, templates and scripting helpers.", "readCall": fields{"name": "skill_read", "args": fields{"skill": "xxtouch-script"}}, "downloadUrl": info.clientBaseURL + scriptSkillArchivePath},
	}}, nil
}

func readCloudMCPSkill(ctx context.Context, args toolArgs) (any, error) {
	skill, path := args.str("skill"), args.str("path")
	if path == "" {
		path = "SKILL.md"
	}
	result := fields{"skill": skill, "path": path}
	var data []byte
	switch {
	case skill == "xxtcloudcontrol" && path == "SKILL.md":
		data = []byte(strings.TrimSpace(cloudMCPGuide))
	case skill == "xxtouch-script" || (skill == "xxtcloudcontrol" && path == "references/api/vpnconf.create.md"):
		member := path
		if skill == "xxtcloudcontrol" {
			// 旧入口转到共享页，已有调用仍能收到相同的 skill 和 path。
			member = "references/api/vpnconf.md"
		}
		if !fs.ValidPath(member) || strings.ContainsAny(member, `\:`) {
			return nil, errors.New("invalid skill path")
		}
		var err error
		data, err = scriptSkillFiles.ReadFile(scriptSkillRoot + "/" + member)
		if err != nil {
			return nil, errors.New("unknown skill or path")
		}
		if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			return nil, errors.New("use the Skill downloadUrl for binary files")
		}
		info, _ := ctx.Value(mcpContextKey{}).(mcpRequestInfo)
		result["downloadUrl"] = info.clientBaseURL + scriptSkillArchivePath
		result["version"] = strings.TrimSpace(scriptSkillVersion)
	default:
		return nil, errors.New("unknown skill or path")
	}

	limit := args.number("maxBytes", 12*1024)
	offset := 0
	cursor := args.str("cursor")
	var prefix string
	if len(data) > limit || cursor != "" {
		// 游标绑定内容和路径，避免更新服务端后把两份文档拼在一起。
		prefix = fmt.Sprintf("%s/%s:%08x:", skill, path, crc32.ChecksumIEEE(data))
	}
	if cursor != "" {
		value, ok := strings.CutPrefix(cursor, prefix)
		n, err := strconv.Atoi(value)
		if !ok || err != nil || n < 0 || n >= len(data) || !utf8.RuneStart(data[n]) {
			return nil, errors.New("invalid cursor for this Skill file")
		}
		offset = n
	}
	end := min(offset+limit, len(data))
	if end < len(data) {
		for !utf8.RuneStart(data[end]) {
			end--
		}
		result["nextCursor"] = prefix + strconv.Itoa(end)
	}
	result["content"] = string(data[offset:end])
	result["offset"], result["bytes"], result["totalBytes"], result["truncated"] = offset, end-offset, len(data), end < len(data)
	return result, nil
}
