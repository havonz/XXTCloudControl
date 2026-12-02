# Repository Guidelines

## 项目结构与模块组织
- `server/` 是 Go 服务端，入口在 `server/main.go`，运行时会在启动目录生成 `xxtcloudserver.json`，默认数据目录为 `./data`。
- `frontend/` 为 SolidJS 管理面板，源码在 `frontend/src/`，构建产物在 `frontend/dist/`，样式以 `*.module.css` 管理。
- `site/` 是 Astro 发布站，`site/preview/` 为首页真实控制台提供浏览器内的示例设备和文件。Pages 按发布清单的提交构建控制台，旧清单使用发布标签。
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
- 发布站开发先在 `frontend/` 和 `site/` 各执行一次 `npm ci`。在 `site/` 执行 `npm run dev` 使用工作区前端，控制台源码变动后执行 `npm run build:console` 并刷新。执行 `npm run build` 构建并检查 11 种语言的首页、下载页和预览，`npm run preview` 查看产物。
- `bash build.sh` 生成多平台二进制与 zip 包，输出到 `build/`。
- `bash generate-icons.sh` 生成前端 favicon 与图标资源（依赖 `rsvg-convert`，可选 `iconutil`）。
- `cd server && go test ./...` 运行后端测试；涉及共享状态或并发传输时运行 `go test -race ./...`。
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
- 后端使用 Go 标准测试（`*_test.go`），覆盖协议兼容、传输完整性、并发隔离与保存失败回滚；未设覆盖率门槛。
- 若引入前端测试工具，请补充 `package.json` 脚本并同步更新本指南。

## 后端兼容与缓存

- 设备文件的占用保留到设备完成回执；旧客户端缺少 `requestId` 时按设备和路径关联。冲突检查只遍历目标设备，开始、完成和过期清理须同步维护路径与请求索引。
- MCP 的 UI 能力仅复用当前连接已确认支持的结果；失败或缺少能力声明不能阻止后续重新探测，实际操作失败后也须重新确认，不自动重放操作。
- MCP 分发通过托管根创建独立副本。Linux 上大文件优先使用写时复制，从快照计算摘要。普通复制在写入时计算摘要，供本次分发复用。普通脚本的目录扫描仍须发现服务外修改。
- 脚本配置只在单次请求内去重；同组设备共享配置可复用验证，不同覆盖配置和无分组设备的默认配置仍须分别检查。配置保存失败必须恢复内存，备份只覆盖受影响的分组。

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
