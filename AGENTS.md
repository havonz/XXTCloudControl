# Repository Guidelines

## 项目结构与模块组织
- `server/` 是 Go 服务端，入口在 `server/main.go`，运行时会在启动目录生成 `xxtcloudserver.json`，默认数据目录为 `./data`。
- `frontend/` 为 SolidJS 管理面板，源码在 `frontend/src/`，构建产物在 `frontend/dist/`，样式以 `*.module.css` 管理。
- `device-client/` 提供 Lua WebSocket 客户端库。
- `assets/` 存放图标源文件，`generate-icons.sh` 生成前端 favicon 与图标资源。
- `XXT 云控设置.lua` 是设备侧配置脚本（配置已集成至管理面板扫码下载）。
- `build.sh` 负责多平台打包，产物输出到 `build/`。
- 云控 MCP 返回的 Skill 供最终客户的 AI 使用，用简明英文写工具、参数和结果判定，避免重复工具 schema。示例只引用客户可用的工具、托管文件或设备接口。私有实现文件名、开发机路径和维护命令只写在维护文档中。
- 设备 Lua 文档和模板统一维护在公开仓库 `havonz/xxtouch-script-skill`，本地构建使用固定的 Git 子模块，发布 CI 在启动时选定最新 Skill Release 后供所有平台共用。

## 构建、测试与开发命令
- `cd server && go run .` 启动后端（首次启动会生成配置并输出随机密码）。
- `cd frontend && npm install && npm run dev` 启动前端开发服务器（默认端口 `3000`）。
- `cd frontend && npm run build` 构建前端；`npm run serve` 预览构建产物（默认端口 `4173`）。
- `bash build.sh` 生成多平台二进制与 zip 包，输出到 `build/`。
- `bash generate-icons.sh` 生成前端 favicon 与图标资源（依赖 `rsvg-convert`，可选 `iconutil`）。
- `go test ./...` 运行 Go 测试（目前暂无专用测试用例）。
- `./xxtcloudserver-<os>-<arch> -set-password <pwd>` 修改服务端密码。

## 编码风格与命名约定
- Go 代码使用 `gofmt`，保持显式错误处理与清晰的函数边界。
- 前端使用 TypeScript/TSX，2 空格缩进，单引号与分号一致；组件文件名使用 PascalCase（如 `DeviceList.tsx`）。
- 所有下拉框（Dropdown/Select）应使用 `@ark-ui/solid` 的 `Select` 组件，并配合 `index.css` 中的 `cbx-item`、`cbx-select` 等类名，以确保样式跟随项目主题。
- Solid JSX 中避免用 IIFE/内联函数读取 signal 或 store 后返回整棵可编辑控件子树；输入值、校验错误等响应式读取应留在稳定组件的属性或文本节点里更新。否则输入时会重建 DOM 节点，导致失焦、光标跳动或 IME 中断。
- **禁止硬编码配色**：严禁在 CSS 中使用十六进制（如 `#ffffff`）或原生颜色名称。必须使用 `index.css` 中定义的 CSS 变量（如 `var(--panel)`, `var(--text)`, `var(--primary)` 等）以支持主题切换。
- **动效一致性**：交互元素应包含平滑过渡（如 `transition: all 0.15s ease`），点击操作建议增加微弱的位移或缩放反馈（如 `transform: scale(0.98)`）。
- CSS Modules 类名使用 camelCase（如 `headerTop`），全局样式仅放在 `frontend/src/index.css`。

## 测试指南
- 当前未配置独立测试框架或覆盖率门槛；新增测试时优先使用 Go 标准测试（`*_test.go`）并确保 `go test ./...` 通过。
- 若引入前端测试工具，请补充 `package.json` 脚本并同步更新本指南。

## 提交与 PR 规范
- 提交信息遵循约定式前缀：`feat:`, `fix:`, `style:`, `chore:`，后接简短动词短语。
- PR 需说明改动动机与影响范围；涉及 UI 变更请附截图；关联的 issue 请在描述中链接。

## 安全与配置提示
- `xxtcloudserver.json` 与 `server/xxtcloudserver.json` 不应提交版本库（已在 `.gitignore`）。
- `server/data/`、`server/certs/`、`frontend/dist/`、`frontend/public/`、`assets/icons/` 为运行时或构建产物，避免提交。
- 密码以 HMAC-SHA256 结果存储，避免在日志、截图或文档中暴露明文。

## 什么是**平铺脚本**
「平铺脚本」是一种按文件夹组织的脚本单元，通常包含资源与脚本文件，例如：

 ```
 脚本路径/
 ├── res/
 │   ├── 1.png
 │   └── 2.png
 └── lua/
     ├── a.lua
     ├── b.lua
     └── scripts/
         ├── c.lua
         └── main.lua
 ```
