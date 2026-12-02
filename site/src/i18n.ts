export const siteLocaleOrder = [
  'zh-CN',
  'zh-TW',
  'en-US',
  'ja-JP',
  'ko-KR',
  'vi-VN',
  'es-ES',
  'pt-BR',
  'ru-RU',
  'fr-FR',
  'de-DE'
] as const;

export type SiteLocale = (typeof siteLocaleOrder)[number];

export const siteLocaleMeta: Record<SiteLocale, { nativeLabel: string; slug: string }> = {
  'zh-CN': { nativeLabel: '简体中文', slug: '' },
  'zh-TW': { nativeLabel: '繁體中文', slug: 'zh-tw' },
  'en-US': { nativeLabel: 'English', slug: 'en' },
  'ja-JP': { nativeLabel: '日本語', slug: 'ja' },
  'ko-KR': { nativeLabel: '한국어', slug: 'ko' },
  'vi-VN': { nativeLabel: 'Tiếng Việt', slug: 'vi' },
  'es-ES': { nativeLabel: 'Español', slug: 'es' },
  'pt-BR': { nativeLabel: 'Português (Brasil)', slug: 'pt-br' },
  'ru-RU': { nativeLabel: 'Русский', slug: 'ru' },
  'fr-FR': { nativeLabel: 'Français', slug: 'fr' },
  'de-DE': { nativeLabel: 'Deutsch', slug: 'de' }
};

export const siteLocaleBySlug = Object.fromEntries(
  siteLocaleOrder
    .filter((locale) => siteLocaleMeta[locale].slug)
    .map((locale) => [siteLocaleMeta[locale].slug, locale])
) as Record<string, SiteLocale>;

export interface FeatureBentoItem {
  eyebrow: string;
  title: string;
  desc: string;
  actionLabel: string;
  linkType: 'docs' | 'download';
  zhAnchor?: string;
}

export interface QuickDeployItem {
  platform: string;
  summary: string;
}

export interface ReleaseCopy {
  homeTitle: string;
  homeDescription: string;
  downloadPageTitle: string;
  downloadPageDescription: string;
  navOverview: string;
  navFeatures: string;
  navDocs: string;
  navChangelog: string;
  navDownloadBtn: string;
  themeToggleLabel: string;
  languageNavLabel: string;

  // Hero
  heroHeadingLine1: string;
  heroHeadingLine2: string;
  heroSubtitle: string;
  heroDownloadNow: string;
  heroDownloadDetected: string;
  heroAllDownloads: string;
  screenshotAlt: string;
  tryHintPrefix: string;
  tryHints: string[];

  // Home features Bento
  featuresEyebrow: string;
  featuresTitle: string;
  featuresSubtitle: string;
  features: FeatureBentoItem[];

  // Home bottom CTA
  bottomCtaTitle: string;
  bottomCtaSubtitle: string;

  // Download page (/download)
  dlHeroTitle: string;
  dlHeroSubtitle: string;
  dlSectionDesktop: string;
  dlCardTitle: string;
  dlCardDesc: string;
  dlLearnMore: string;
  dlReleaseNotes: string;
  dlCurrentSystemBadge: string;
  dlMacLabel: string;
  dlMacSub: string;
  dlMacArm64: string;
  dlMacAmd64: string;
  dlWinLabel: string;
  dlWinSub: string;
  dlWinAmd64: string;
  dlWinArm64: string;
  dlLinuxLabel: string;
  dlLinuxSub: string;
  dlLinuxAmd64: string;
  dlLinuxArm64: string;
  dlSectionDocker: string;
  dlDockerDesc: string;
  dlDockerComposeTab: string;
  dlDockerGhcrTab: string;
  dlDockerHubTab: string;
  copyBtn: string;
  copiedBtn: string;
  copyManuallyPrompt: string;
  shaLabel: string;
  dlSectionQuickStart: string;
  quickDeployItems: QuickDeployItem[];
  dlHistoryLink: string;
  dlChecksumsLink: string;
  dlGithubMirrorNote: string;
  noAssets: string;

  // Footer
  footerTagline: string;
  footerDocs: string;
  footerDownload: string;
  footerReleases: string;
  footerIssues: string;
}

export const releaseCopy: Record<SiteLocale, ReleaseCopy> = {
  'zh-CN': {
    homeTitle: 'XXTCloudControl — XXTouch 云端集中控制器',
    homeDescription: 'XXTCloudControl 是 XXTouch 跨网云控服务端与 Web 管理面板，支持 WebSocket 集群管理、WebRTC 批量控屏、MCP AI 接入、云端文件仓库与多架构 Docker 部署。',
    downloadPageTitle: '下载 XXTCloudControl',
    downloadPageDescription: '获取适用于 macOS、Windows、Linux 与 Docker 的最新版 XXTCloudControl 云控服务端。',
    navOverview: '控制台预览',
    navFeatures: '核心能力',
    navDocs: '文档',
    navChangelog: '更新日志',
    navDownloadBtn: '下载',
    themeToggleLabel: '切换浅色或深色主题',
    languageNavLabel: '选择语言',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: '云端集中控制器',
    heroSubtitle: '打开浏览器即可跨网管理 iPhone 与 iPad 集群，一站完成分组脚本编排、WebRTC 批量控屏、云端文件分发与 MCP AI 驱动。',
    heroDownloadNow: '立即下载',
    heroDownloadDetected: '下载 {platform} 版',
    heroAllDownloads: '所有下载',
    screenshotAlt: 'XXTCloudControl 界面截图',
    tryHintPrefix: '真实交互体验：',
    tryHints: ['按分组筛选设备', '下发并启动脚本看日志', '编辑动态表单配置', '打开批量实时控屏', '浏览云端与设备文件'],

    featuresEyebrow: '为跨网集群协作而设计',
    featuresTitle: '从公网接入到 AI 编排，一屏掌控',
    featuresSubtitle: '单文件轻量化部署，把跨网多机控制的高频操作浓缩进清爽直观的浏览器控制台。',
    features: [
      {
        eyebrow: '跨网控制与分组编排',
        title: '扫码即连，分组脚本与配置自动生效',
        desc: '基于 WebSocket 与可选 TLS/WSS 建立稳定长连接，面板扫码一键绑定设备；按分组绑定脚本并覆盖动态表单配置，实时查看每台设备状态与日志流。',
        actionLabel: '查看功能说明',
        linkType: 'docs',
        zhAnchor: '#功能特点'
      },
      {
        eyebrow: 'WebRTC 实时控屏',
        title: '单台与批量同屏操控，内置 TURN 穿透',
        desc: '浏览器内直连实时画面，支持同步触控、滑动、硬件键盘与剪贴板互传；服务端原生集成 UDP/TCP TURN 中继与自定义 ICE，外网环境同样流畅。',
        actionLabel: '查看 TURN 配置',
        linkType: 'docs',
        zhAnchor: '#webrtc-穿透-turn-配置'
      },
      {
        eyebrow: '原生 MCP 接入',
        title: '一键生成令牌，让 AI Agent 直接控机',
        desc: '内置 Streamable HTTP MCP 服务与内置 xxtouch-script 技能文档，复制配置即可接入主流 AI 客户端，自动列举设备、运行脚本并收发托管文件。',
        actionLabel: '查看 MCP 指南',
        linkType: 'docs',
        zhAnchor: '#mcp-接入'
      },
      {
        eyebrow: '文件仓库与一体化部署',
        title: '云端双向传文件，零依赖单文件启动',
        desc: '内置 scripts/files/reports 托管仓库与设备双向传输；Go 单文件服务端自带静态前端，覆盖 macOS、Windows、Linux 与多架构 Docker 镜像。',
        actionLabel: '获取对应版本',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: '准备好搭建云控服务了吗？',
    bottomCtaSubtitle: '选择你的服务器架构或使用 Docker，几分钟内即可拥有专属跨网控制中心。',

    dlHeroTitle: '下载 XXTCloudControl',
    dlHeroSubtitle: '按服务器操作系统与处理器架构选择版本，自动与最新官方 Release 同步。',
    dlSectionDesktop: '服务端二进制包',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Go 单文件服务端内置完整 Web 控制台，零依赖启动，支持公网 WebSocket、WebRTC TURN 与 MCP。',
    dlLearnMore: '完整文档',
    dlReleaseNotes: '最近更新',
    dlCurrentSystemBadge: '当前系统',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Docker 容器部署',
    dlDockerDesc: '同步发布至 GHCR 与 Docker Hub，原生支持 linux/amd64 与 linux/arm64 多架构。',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: '复制',
    copiedBtn: '已复制',
    copyManuallyPrompt: '请手动复制：',
    shaLabel: 'SHA256',
    dlSectionQuickStart: '启动说明',
    quickDeployItems: [
      { platform: 'macOS', summary: '解压后运行 ./xxtcloudserver-darwin-arm64 或 amd64，首次启动生成随机密码，访问 http://<地址>:46980。' },
      { platform: 'Windows', summary: '解压后运行 xxtcloudserver-windows-amd64.exe 或 arm64 版，按需用 -set-password 设置登录密码。' },
      { platform: 'Linux', summary: '解压后执行 ./xxtcloudserver-linux-amd64 或 arm64，建议配合 systemd 或 supervisor 守护常驻。' },
      { platform: 'Docker', summary: '映射 46980/tcp 主端口与 43478/tcp+udp TURN 端口，并持久化挂载 /app/data 数据目录。' }
    ],
    dlHistoryLink: '全部历史版本',
    dlChecksumsLink: '校验文件 checksums.txt',
    dlGithubMirrorNote: '如需 GitHub 备用源，可前往',
    noAssets: '暂未获取到可下载资产，请稍后重试。',

    footerTagline: 'XXTouch 云端集中控制器',
    footerDocs: '在线文档',
    footerDownload: '下载',
    footerReleases: 'GitHub Releases',
    footerIssues: '问题反馈'
  },
  'zh-TW': {
    homeTitle: 'XXTCloudControl — XXTouch 雲端集中控制器',
    homeDescription: 'XXTCloudControl 是 XXTouch 跨網雲控伺服器與 Web 管理面板，支援 WebSocket 叢集管理、WebRTC 批次控屏、MCP AI 接入與多架構 Docker 部署。',
    downloadPageTitle: '下載 XXTCloudControl',
    downloadPageDescription: '取得適用於 macOS、Windows、Linux 與 Docker 的最新版 XXTCloudControl 雲控伺服器。',
    navOverview: '控制台預覽',
    navFeatures: '核心能力',
    navDocs: '說明文件',
    navChangelog: '更新日誌',
    navDownloadBtn: '下載',
    themeToggleLabel: '切換淺色或深色主題',
    languageNavLabel: '選擇語言',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: '雲端集中控制器',
    heroSubtitle: '開啟瀏覽器即可跨網管理 iPhone 與 iPad 叢集，一站完成群組腳本編排、WebRTC 批次控屏、雲端檔案分發與 MCP AI 驅動。',
    heroDownloadNow: '立即下載',
    heroDownloadDetected: '下載 {platform} 版',
    heroAllDownloads: '所有下載',
    screenshotAlt: 'XXTCloudControl 介面截圖',
    tryHintPrefix: '真實互動體驗：',
    tryHints: ['依群組篩選裝置', '下發並啟動腳本看日誌', '編輯動態表單設定', '開啟批次即時控屏', '瀏覽雲端與裝置檔案'],

    featuresEyebrow: '為跨網叢集協作而生',
    featuresTitle: '從公網接入到 AI 編排，一屏掌控',
    featuresSubtitle: '單檔輕量化部署，將跨網多機控制的高頻操作濃縮進俐落直覺的瀏覽器控制台。',
    features: [
      {
        eyebrow: '跨網控制與群組編排',
        title: '掃碼即連，群組腳本與設定自動生效',
        desc: '透過 WebSocket 與可選 TLS/WSS 建立穩定長連線，面板掃碼一鍵綁定裝置；依群組綁定腳本並覆寫動態表單設定，即時檢視各裝置狀態與日誌。',
        actionLabel: '查看功能說明',
        linkType: 'docs'
      },
      {
        eyebrow: 'WebRTC 即時控屏',
        title: '單台與批次同屏操控，內建 TURN 穿透',
        desc: '瀏覽器直連即時畫面，支援同步觸控、滑動、硬體鍵盤與剪貼簿同步；內建 UDP/TCP TURN 中繼與自訂 ICE，跨網環境依然流暢。',
        actionLabel: '檢視 TURN 設定',
        linkType: 'docs'
      },
      {
        eyebrow: '原生 MCP 接入',
        title: '一鍵產生權杖，讓 AI Agent 直接控機',
        desc: '內建 Streamable HTTP MCP 服務與隨附 xxtouch-script 技能文件，複製設定即可連接主流 AI 用戶端，自動列舉裝置、執行腳本並收發檔案。',
        actionLabel: '檢視 MCP 指南',
        linkType: 'docs'
      },
      {
        eyebrow: '檔案倉庫與一體化部署',
        title: '雲端雙向傳檔，零相依單檔啟動',
        desc: '內建 scripts/files/reports 託管倉庫與裝置雙向傳輸；Go 單檔伺服器內嵌靜態前端，支援 macOS、Windows、Linux 與多架構 Docker 映像。',
        actionLabel: '取得對應版本',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: '準備好搭建雲控服務了嗎？',
    bottomCtaSubtitle: '選擇您的伺服器架構或使用 Docker，數分鐘內即可啟動專屬跨網控制中心。',

    dlHeroTitle: '下載 XXTCloudControl',
    dlHeroSubtitle: '依伺服器作業系統與處理器架構選擇版本，自動與最新官方 Release 同步。',
    dlSectionDesktop: '伺服器二進位套件',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Go 單檔伺服器內建完整 Web 控制台，零相依啟動，支援公網 WebSocket、WebRTC TURN 與 MCP。',
    dlLearnMore: '完整文件',
    dlReleaseNotes: '最近更新',
    dlCurrentSystemBadge: '目前系統',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Docker 容器部署',
    dlDockerDesc: '同步發布至 GHCR 與 Docker Hub，原生支援 linux/amd64 與 linux/arm64 多架構。',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: '複製',
    copiedBtn: '已複製',
    copyManuallyPrompt: '請手動複製：',
    shaLabel: 'SHA256',
    dlSectionQuickStart: '啟動說明',
    quickDeployItems: [
      { platform: 'macOS', summary: '解壓縮後執行 ./xxtcloudserver-darwin-arm64 或 amd64，首次啟動會產生隨機密碼，造訪 http://<位址>:46980。' },
      { platform: 'Windows', summary: '解壓縮後執行 xxtcloudserver-windows-amd64.exe 或 arm64 版，必要時以 -set-password 重設密碼。' },
      { platform: 'Linux', summary: '解壓縮後執行 ./xxtcloudserver-linux-amd64 或 arm64，建議搭配 systemd 或 supervisor 持續運行。' },
      { platform: 'Docker', summary: '對應 46980/tcp 主埠與 43478/tcp+udp TURN 埠，並持久化掛載 /app/data 目錄即可運行。' }
    ],
    dlHistoryLink: '全部歷史版本',
    dlChecksumsLink: '校驗檔案 checksums.txt',
    dlGithubMirrorNote: '如需 GitHub 備用來源，可前往',
    noAssets: '目前沒有可下載的檔案，請稍後再試。',

    footerTagline: 'XXTouch 雲端集中控制器',
    footerDocs: '線上文件',
    footerDownload: '下載',
    footerReleases: 'GitHub Releases',
    footerIssues: '問題回報'
  },
  'en-US': {
    homeTitle: 'XXTCloudControl — XXTouch Cloud Control Server',
    homeDescription: 'Self-hosted XXTouch cloud control server and web console. Manage iPhone & iPad fleets over WebSocket, control screens in batches with WebRTC + built-in TURN, and connect AI agents via MCP.',
    downloadPageTitle: 'Download XXTCloudControl',
    downloadPageDescription: 'Get the latest XXTCloudControl server binary for macOS, Windows, Linux, and multi-arch Docker.',
    navOverview: 'Preview',
    navFeatures: 'Features',
    navDocs: 'Docs',
    navChangelog: 'Changelog',
    navDownloadBtn: 'Download',
    themeToggleLabel: 'Toggle light or dark theme',
    languageNavLabel: 'Choose language',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: 'Your XXTouch Cloud Console',
    heroSubtitle: 'Manage iPhone and iPad fleets from any browser over WebSocket—orchestrate group scripts, control screens in batches via WebRTC, sync files, and drive devices with MCP AI agents.',
    heroDownloadNow: 'Download Now',
    heroDownloadDetected: 'Download for {platform}',
    heroAllDownloads: 'All Downloads',
    screenshotAlt: 'XXTCloudControl interface screenshot',
    tryHintPrefix: 'Try live interactions:',
    tryHints: ['Filter devices by group', 'Deploy & run scripts with live logs', 'Edit dynamic form configs', 'Open Batch Remote', 'Browse server & device files'],

    featuresEyebrow: 'Built for Cloud Fleet Operations',
    featuresTitle: 'From WAN connectivity to AI orchestration',
    featuresSubtitle: 'A single lightweight binary that puts every high-frequency fleet workflow right in your browser.',
    features: [
      {
        eyebrow: 'Cross-Network & Groups',
        title: 'Scan to bind, run scripts with group overrides',
        desc: 'Keep fleets connected over WebSocket with optional TLS/WSS and QR code onboarding. Bind scripts per group, override FormRunner dynamic configs, and stream live device logs.',
        actionLabel: 'Explore features',
        linkType: 'docs'
      },
      {
        eyebrow: 'WebRTC Live Control',
        title: 'Single & batch live screens with built-in TURN',
        desc: 'Control screens smoothly in the browser with synchronized touch, hardware keyboard, and clipboard sharing—backed by a built-in UDP/TCP TURN relay for effortless WAN traversal.',
        actionLabel: 'WebRTC & TURN docs',
        linkType: 'docs'
      },
      {
        eyebrow: 'Native MCP Server',
        title: 'One-click tokens to control fleets with AI',
        desc: 'Exposes a Streamable HTTP MCP endpoint with Bearer tokens and bundled xxtouch-script skills, letting AI agents inspect devices, launch scripts, and transfer managed files.',
        actionLabel: 'Read MCP guide',
        linkType: 'docs'
      },
      {
        eyebrow: 'File Hub & Deployment',
        title: 'Two-way file sync & zero-dependency binary',
        desc: 'Manage scripts, files, and reports in the built-in server repository with fast WS/HTTP transfers. Deploy one Go binary with the embedded console or run multi-arch Docker images.',
        actionLabel: 'Get packages',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: 'Ready to launch your cloud console?',
    bottomCtaSubtitle: 'Pick your server architecture or deploy with Docker to start managing devices in minutes.',

    dlHeroTitle: 'Download XXTCloudControl',
    dlHeroSubtitle: 'Choose the build matching your server OS and CPU architecture. Always synced with the latest release.',
    dlSectionDesktop: 'Server Binaries',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Self-contained Go server with the embedded web console, WebSocket hub, built-in TURN relay, and MCP endpoint.',
    dlLearnMore: 'Documentation',
    dlReleaseNotes: 'Release notes',
    dlCurrentSystemBadge: 'Current OS',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Docker Container',
    dlDockerDesc: 'Published to GHCR and Docker Hub with native linux/amd64 and linux/arm64 images.',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: 'Copy',
    copiedBtn: 'Copied',
    copyManuallyPrompt: 'Copy manually:',
    shaLabel: 'SHA256',
    dlSectionQuickStart: 'Quick Start',
    quickDeployItems: [
      { platform: 'macOS', summary: 'Extract and run ./xxtcloudserver-darwin-arm64 or amd64. First run prints a random password; open http://<host>:46980.' },
      { platform: 'Windows', summary: 'Extract and launch xxtcloudserver-windows-amd64.exe or arm64. Use -set-password to change the password anytime.' },
      { platform: 'Linux', summary: 'Extract and run ./xxtcloudserver-linux-amd64 or arm64. Pair with systemd or supervisor for background uptime.' },
      { platform: 'Docker', summary: 'Expose 46980/tcp plus 43478/tcp & udp for TURN, and mount /app/data to persist configs and files.' }
    ],
    dlHistoryLink: 'All releases',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: 'Need the GitHub mirror? Visit',
    noAssets: 'No release assets are available yet. Please try again later.',

    footerTagline: 'XXTouch Cloud Control Server',
    footerDocs: 'Documentation',
    footerDownload: 'Download',
    footerReleases: 'GitHub Releases',
    footerIssues: 'Issues'
  },
  'ja-JP': {
    homeTitle: 'XXTCloudControl — XXTouch クラウド管理サーバー',
    homeDescription: 'ブラウザから iPhone・iPad をネットワーク越しに集中管理。WebSocket 制御、WebRTC 一括遠隔操作、MCP AI 連携、Docker デプロイに対応。',
    downloadPageTitle: 'XXTCloudControl をダウンロード',
    downloadPageDescription: 'macOS、Windows、Linux、Docker 向けの最新版 XXTCloudControl サーバーを取得します。',
    navOverview: 'プレビュー',
    navFeatures: '機能',
    navDocs: 'ドキュメント',
    navChangelog: '更新履歴',
    navDownloadBtn: 'ダウンロード',
    themeToggleLabel: 'ライト／ダークテーマを切替',
    languageNavLabel: '言語を選択',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: 'クラウド集中コントローラー',
    heroSubtitle: 'ブラウザだけで iPhone・iPad をネットワーク越しに一元管理。グループ別スクリプト実行、WebRTC 一括操作、ファイル配布、MCP AI 連携まで完結。',
    heroDownloadNow: '今すぐダウンロード',
    heroDownloadDetected: '{platform} 版をダウンロード',
    heroAllDownloads: 'すべてのダウンロード',
    screenshotAlt: 'XXTCloudControl の画面',
    tryHintPrefix: '操作を試す：',
    tryHints: ['グループで端末を絞り込み', 'スクリプト配布・実行とログ確認', '動的フォーム設定を編集', '一括リアルタイム制御を開く', 'サーバー／端末ファイルを表示'],

    featuresEyebrow: 'クラウド複数端末運用のために',
    featuresTitle: '遠隔接続から AI 自動操作まで、ひとつの画面で',
    featuresSubtitle: '単一バイナリの軽快な構成で、日々の遠隔運用に必要な操作をブラウザに集約しました。',
    features: [
      {
        eyebrow: 'クロスネットワーク & グループ',
        title: 'QR コードで即接続、グループ設定を自動適用',
        desc: 'WebSocket（TLS/WSS 対応）で安定接続し、QR コードから端末を簡単登録。グループ専用スクリプトと動的フォーム設定の上書き、リアルタイムログ監視に対応します。',
        actionLabel: '機能を見る',
        linkType: 'docs'
      },
      {
        eyebrow: 'WebRTC リアルタイム操作',
        title: '単体・一括画面制御と内蔵 TURN リレー',
        desc: 'ブラウザ上で複数端末を同時操作でき、タッチ・ハードウェアキーボード・クリップボード同期に対応。UDP/TCP TURN サーバー内蔵で外部ネットワークでも快適です。',
        actionLabel: 'TURN 設定を見る',
        linkType: 'docs'
      },
      {
        eyebrow: 'ネイティブ MCP 対応',
        title: 'トークン発行だけで AI エージェントから制御',
        desc: 'Streamable HTTP MCP サーバーと xxtouch-script スキルを同梱。設定をコピーするだけで AI クライアントから端末操作・スクリプト実行・ファイル送受信が行えます。',
        actionLabel: 'MCP ガイドを見る',
        linkType: 'docs'
      },
      {
        eyebrow: 'ファイル倉庫 & 軽量デプロイ',
        title: '双方向ファイル転送と依存なしの単一バイナリ',
        desc: 'scripts/files/reports 倉庫と端末間の高速転送を標準搭載。管理画面同梱の Go バイナリとマルチアーキテクチャ Docker イメージを提供します。',
        actionLabel: 'ダウンロードを見る',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: 'クラウド管理を今すぐ始めましょう',
    bottomCtaSubtitle: 'サーバー環境に合わせたバイナリまたは Docker で、数分で構築できます。',

    dlHeroTitle: 'XXTCloudControl をダウンロード',
    dlHeroSubtitle: 'サーバーの OS と CPU アーキテクチャに合う版をお選びください。最新リリースと自動同期します。',
    dlSectionDesktop: 'サーバーバイナリ',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Web 管理画面を内蔵した依存なしの Go サーバー。WebSocket・内蔵 TURN・MCP を標準搭載。',
    dlLearnMore: 'ドキュメント',
    dlReleaseNotes: 'リリースノート',
    dlCurrentSystemBadge: '現在の OS',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Docker コンテナ',
    dlDockerDesc: 'GHCR と Docker Hub に公開。linux/amd64 と linux/arm64 に対応します。',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: 'コピー',
    copiedBtn: 'コピー済み',
    copyManuallyPrompt: '手動でコピーしてください：',
    shaLabel: 'SHA256',
    dlSectionQuickStart: '起動手順',
    quickDeployItems: [
      { platform: 'macOS', summary: '展開後に ./xxtcloudserver-darwin-arm64 または amd64 を実行し、http://<アドレス>:46980 を開きます。' },
      { platform: 'Windows', summary: '展開後に xxtcloudserver-windows-amd64.exe または arm64 を起動。-set-password でパスワード変更可能です。' },
      { platform: 'Linux', summary: '展開後に ./xxtcloudserver-linux-amd64 または arm64 を実行。常時稼働には systemd/supervisor を推奨します。' },
      { platform: 'Docker', summary: '46980/tcp と TURN 用 43478/tcp+udp を公開し、/app/data を永続マウントしてください。' }
    ],
    dlHistoryLink: 'リリース履歴',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: 'GitHub ミラーが必要な場合はこちら：',
    noAssets: 'ダウンロード可能なファイルがまだありません。',

    footerTagline: 'XXTouch クラウド集中コントローラー',
    footerDocs: 'ドキュメント',
    footerDownload: 'ダウンロード',
    footerReleases: 'GitHub Releases',
    footerIssues: 'フィードバック'
  },
  'ko-KR': {
    homeTitle: 'XXTCloudControl — XXTouch 클라우드 원격 제어 서버',
    homeDescription: '브라우저에서 네트워크를 넘어 iPhone·iPad를 통합 관리하세요. WebSocket 제어, WebRTC 일괄 화면 제어, MCP AI 연동, Docker 배포 지원.',
    downloadPageTitle: 'XXTCloudControl 다운로드',
    downloadPageDescription: 'macOS, Windows, Linux 및 Docker용 최신 XXTCloudControl 서버를 내려받으세요.',
    navOverview: '미리보기',
    navFeatures: '핵심 기능',
    navDocs: '문서',
    navChangelog: '변경 기록',
    navDownloadBtn: '다운로드',
    themeToggleLabel: '라이트/다크 테마 전환',
    languageNavLabel: '언어 선택',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: '클라우드 중앙 제어기',
    heroSubtitle: '브라우저에서 네트워크 너머의 iPhone과 iPad를 한 번에 관리하세요. 그룹 스크립트 실행, WebRTC 일괄 제어, 파일 배포, MCP AI 연동까지 지원합니다.',
    heroDownloadNow: '지금 다운로드',
    heroDownloadDetected: '{platform}용 다운로드',
    heroAllDownloads: '모든 다운로드',
    screenshotAlt: 'XXTCloudControl 인터페이스 화면',
    tryHintPrefix: '직접 체험:',
    tryHints: ['그룹별 기기 필터링', '스크립트 배포 및 실시간 로그', '동적 폼 설정 편집', '일괄 실시간 화면 제어', '서버 및 기기 파일 탐색'],

    featuresEyebrow: '클라우드 다중 기기 운영',
    featuresTitle: '원격 연결부터 AI 자동 제어까지 한 화면에서',
    featuresSubtitle: '의존성 없는 단일 바이너리로 빈번한 원격 제어 작업을 깔끔한 웹 콘솔에 담았습니다.',
    features: [
      {
        eyebrow: '원격 연결 및 그룹 편성',
        title: 'QR 스캔 바인딩과 그룹별 스크립트 설정',
        desc: 'WebSocket과 선택적 TLS/WSS로 안정적인 연결을 유지하고 QR 코드로 기기를 등록합니다. 그룹별 스크립트와 동적 폼 설정 덮어쓰기, 실시간 로그를 제공합니다.',
        actionLabel: '기능 자세히 보기',
        linkType: 'docs'
      },
      {
        eyebrow: 'WebRTC 실시간 화면 제어',
        title: '단일·일괄 화면 제어와 내장 TURN 릴레이',
        desc: '브라우저에서 다수 기기 화면을 동시에 조작하고 하드웨어 키보드·클립보드를 동기화합니다. 내장 UDP/TCP TURN으로 외부망에서도 매끄럽게 연결됩니다.',
        actionLabel: 'TURN 설정 보기',
        linkType: 'docs'
      },
      {
        eyebrow: '네이티브 MCP 지원',
        title: '토큰 발급 한 번으로 AI 에이전트 연동',
        desc: 'Streamable HTTP MCP 엔드포인트와 xxtouch-script 스킬 문서를 내장해, 주요 AI 클라이언트에서 기기 조회·스크립트 실행·파일 전송을 자동화할 수 있습니다.',
        actionLabel: 'MCP 안내 보기',
        linkType: 'docs'
      },
      {
        eyebrow: '파일 저장소 및 간편 배포',
        title: '양방향 파일 전송과 단일 바이너리 실행',
        desc: '내장 파일 저장소(scripts/files/reports)와 고속 양방향 전송을 지원합니다. 웹 콘솔이 포함된 Go 단일 바이너리와 멀티 아키텍처 Docker 이미지를 제공합니다.',
        actionLabel: '패키지 받기',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: '클라우드 제어 서버를 시작해 보세요',
    bottomCtaSubtitle: '서버 아키텍처에 맞는 패키지를 선택하거나 Docker로 몇 분 만에 배포할 수 있습니다.',

    dlHeroTitle: 'XXTCloudControl 다운로드',
    dlHeroSubtitle: '서버의 운영체제와 아키텍처에 맞는 버전을 선택하세요. 최신 릴리스와 자동 동기화됩니다.',
    dlSectionDesktop: '서버 바이너리',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: '웹 콘솔이 내장된 단일 Go 서버. WebSocket, 내장 TURN 릴레이, MCP 엔드포인트를 기본 제공합니다.',
    dlLearnMore: '전체 문서',
    dlReleaseNotes: '최근 업데이트',
    dlCurrentSystemBadge: '현재 OS',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Docker 컨테이너',
    dlDockerDesc: 'GHCR 및 Docker Hub에 동시 게시되며 linux/amd64, linux/arm64를 지원합니다.',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: '복사',
    copiedBtn: '복사됨',
    copyManuallyPrompt: '직접 복사하세요:',
    shaLabel: 'SHA256',
    dlSectionQuickStart: '빠른 시작',
    quickDeployItems: [
      { platform: 'macOS', summary: '압축 해제 후 ./xxtcloudserver-darwin-arm64 또는 amd64를 실행하고 http://<주소>:46980에 접속하세요.' },
      { platform: 'Windows', summary: '압축 해제 후 xxtcloudserver-windows-amd64.exe 또는 arm64를 실행하세요. -set-password로 암호를 변경할 수 있습니다.' },
      { platform: 'Linux', summary: '압축 해제 후 ./xxtcloudserver-linux-amd64 또는 arm64를 실행하고 systemd/supervisor로 상시 실행하세요.' },
      { platform: 'Docker', summary: '46980/tcp와 TURN용 43478/tcp+udp 포트를 열고 /app/data 볼륨을 마운트하세요.' }
    ],
    dlHistoryLink: '전체 릴리스',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: 'GitHub 미러가 필요하면 여기를 확인하세요:',
    noAssets: '아직 다운로드할 수 있는 파일이 없습니다.',

    footerTagline: 'XXTouch 클라우드 중앙 제어기',
    footerDocs: '온라인 문서',
    footerDownload: '다운로드',
    footerReleases: 'GitHub Releases',
    footerIssues: '문의 및 제보'
  },
  'vi-VN': {
    homeTitle: 'XXTCloudControl — Máy chủ điều khiển đám mây XXTouch',
    homeDescription: 'Máy chủ điều khiển đám mây tự lưu trữ cho XXTouch. Quản lý iPhone & iPad qua WebSocket, điều khiển màn hình WebRTC kèm TURN tích hợp và kết nối AI qua MCP.',
    downloadPageTitle: 'Tải xuống XXTCloudControl',
    downloadPageDescription: 'Tải bản XXTCloudControl mới nhất cho macOS, Windows, Linux và Docker đa kiến trúc.',
    navOverview: 'Xem trước',
    navFeatures: 'Tính năng',
    navDocs: 'Tài liệu',
    navChangelog: 'Cập nhật',
    navDownloadBtn: 'Tải xuống',
    themeToggleLabel: 'Chuyển giao diện sáng / tối',
    languageNavLabel: 'Chọn ngôn ngữ',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: 'Bảng điều khiển đám mây XXTouch',
    heroSubtitle: 'Quản lý cụm iPhone và iPad xuyên mạng ngay trên trình duyệt — chạy tập lệnh theo nhóm, điều khiển màn hình hàng loạt qua WebRTC, đồng bộ tệp và kết nối MCP AI.',
    heroDownloadNow: 'Tải ngay',
    heroDownloadDetected: 'Tải bản {platform}',
    heroAllDownloads: 'Tất cả bản tải',
    screenshotAlt: 'Ảnh chụp giao diện XXTCloudControl',
    tryHintPrefix: 'Trải nghiệm trực tiếp:',
    tryHints: ['Lọc thiết bị theo nhóm', 'Gửi & chạy tập lệnh xem nhật ký', 'Sửa cấu hình biểu mẫu động', 'Mở điều khiển hàng loạt', 'Duyệt tệp máy chủ & thiết bị'],

    featuresEyebrow: 'Thiết kế cho vận hành cụm thiết bị',
    featuresTitle: 'Từ kết nối xuyên mạng đến điều phối bằng AI',
    featuresSubtitle: 'Một tệp thực thi gọn nhẹ, gom mọi thao tác vận hành thường dùng vào một bảng điều khiển rõ ràng.',
    features: [
      {
        eyebrow: 'Xuyên mạng & Phân nhóm',
        title: 'Quét mã QR để gắn kết, áp dụng cấu hình theo nhóm',
        desc: 'Duy trì kết nối WebSocket ổn định kèm tùy chọn TLS/WSS. Gán tập lệnh và ghi đè cấu hình FormRunner theo từng nhóm, theo dõi trạng thái và nhật ký trực tiếp.',
        actionLabel: 'Xem tính năng',
        linkType: 'docs'
      },
      {
        eyebrow: 'Điều khiển WebRTC trực tiếp',
        title: 'Điều khiển đơn & hàng loạt kèm TURN tích hợp',
        desc: 'Thao tác cảm ứng, bàn phím phần cứng và bảng tạm đồng bộ ngay trên trình duyệt, với máy chủ TURN UDP/TCP tích hợp giúp kết nối mượt qua Internet.',
        actionLabel: 'Xem cấu hình TURN',
        linkType: 'docs'
      },
      {
        eyebrow: 'Tích hợp MCP nguyên bản',
        title: 'Tạo token một chạm để AI Agent điều khiển thiết bị',
        desc: 'Cung cấp sẵn cổng Streamable HTTP MCP cùng bộ kỹ năng xxtouch-script, cho phép trợ lý AI liệt kê thiết bị, chạy tập lệnh và trao đổi tệp trực tiếp.',
        actionLabel: 'Xem hướng dẫn MCP',
        linkType: 'docs'
      },
      {
        eyebrow: 'Kho tệp & Triển khai gọn nhẹ',
        title: 'Truyền tệp hai chiều & khởi chạy không phụ thuộc',
        desc: 'Kho lưu trữ scripts/files/reports tích hợp cùng truyền tải hai chiều tốc độ cao. Tệp nhị phân Go kèm sẵn giao diện Web và ảnh Docker đa kiến trúc.',
        actionLabel: 'Tải gói cài đặt',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: 'Sẵn sàng triển khai máy chủ điều khiển?',
    bottomCtaSubtitle: 'Chọn kiến trúc máy chủ hoặc dùng Docker để khởi chạy bảng điều khiển chỉ trong vài phút.',

    dlHeroTitle: 'Tải XXTCloudControl',
    dlHeroSubtitle: 'Chọn bản phù hợp với hệ điều hành và kiến trúc máy chủ. Luôn đồng bộ bản phát hành mới nhất.',
    dlSectionDesktop: 'Gói nhị phân máy chủ',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Máy chủ Go độc lập tích hợp sẵn giao diện Web, WebSocket, TURN nội bộ và cổng MCP.',
    dlLearnMore: 'Tài liệu đầy đủ',
    dlReleaseNotes: 'Ghi chú phát hành',
    dlCurrentSystemBadge: 'Hệ điều hành hiện tại',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Triển khai Docker',
    dlDockerDesc: 'Phát hành trên GHCR và Docker Hub, hỗ trợ gốc linux/amd64 và linux/arm64.',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: 'Sao chép',
    copiedBtn: 'Đã sao chép',
    copyManuallyPrompt: 'Hãy sao chép thủ công:',
    shaLabel: 'SHA256',
    dlSectionQuickStart: 'Hướng dẫn khởi chạy',
    quickDeployItems: [
      { platform: 'macOS', summary: 'Giải nén và chạy ./xxtcloudserver-darwin-arm64 hoặc amd64, sau đó truy cập http://<địa-chỉ>:46980.' },
      { platform: 'Windows', summary: 'Giải nén rồi chạy xxtcloudserver-windows-amd64.exe hoặc arm64; dùng -set-password khi cần đổi mật khẩu.' },
      { platform: 'Linux', summary: 'Giải nén và chạy ./xxtcloudserver-linux-amd64 hoặc arm64, nên dùng systemd/supervisor để chạy nền.' },
      { platform: 'Docker', summary: 'Mở cổng 46980/tcp cùng 43478/tcp+udp cho TURN và gắn ổ đĩa /app/data để lưu dữ liệu.' }
    ],
    dlHistoryLink: 'Tất cả phiên bản',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: 'Cần nguồn dự phòng GitHub? Truy cập',
    noAssets: 'Chưa có tệp nào để tải xuống.',

    footerTagline: 'Máy chủ điều khiển đám mây XXTouch',
    footerDocs: 'Tài liệu',
    footerDownload: 'Tải xuống',
    footerReleases: 'GitHub Releases',
    footerIssues: 'Báo lỗi'
  },
  'es-ES': {
    homeTitle: 'XXTCloudControl — Servidor de control en la nube XXTouch',
    homeDescription: 'Servidor autoalojado y consola web para controlar flotas de iPhone y iPad mediante WebSocket, control remoto WebRTC con TURN integrado y MCP para agentes de IA.',
    downloadPageTitle: 'Descargar XXTCloudControl',
    downloadPageDescription: 'Obtén la última versión de XXTCloudControl para macOS, Windows, Linux y Docker.',
    navOverview: 'Vista previa',
    navFeatures: 'Funciones',
    navDocs: 'Documentación',
    navChangelog: 'Cambios',
    navDownloadBtn: 'Descargar',
    themeToggleLabel: 'Cambiar tema claro / oscuro',
    languageNavLabel: 'Elegir idioma',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: 'Tu consola en la nube para XXTouch',
    heroSubtitle: 'Gestiona flotas de iPhone y iPad desde el navegador por WebSocket: scripts por grupo, control WebRTC por lotes, repositorio de archivos y MCP para agentes de IA.',
    heroDownloadNow: 'Descargar ahora',
    heroDownloadDetected: 'Descargar para {platform}',
    heroAllDownloads: 'Todas las descargas',
    screenshotAlt: 'Captura de la interfaz de XXTCloudControl',
    tryHintPrefix: 'Prueba la consola en vivo:',
    tryHints: ['Filtrar por grupo', 'Lanzar scripts y ver registros', 'Editar formularios dinámicos', 'Abrir control por lotes', 'Explorar archivos del servidor'],

    featuresEyebrow: 'Pensado para flotas remotas',
    featuresTitle: 'De la conexión remota a la automatización con IA',
    featuresSubtitle: 'Un único binario ligero que reúne las tareas más frecuentes en un panel web limpio y directo.',
    features: [
      {
        eyebrow: 'Conexión remota y grupos',
        title: 'Vincula por QR y aplica ajustes por grupo',
        desc: 'Mantén tus dispositivos conectados por WebSocket con TLS/WSS opcional. Asigna scripts y formularios dinámicos por grupo y sigue el registro en tiempo real.',
        actionLabel: 'Ver funciones',
        linkType: 'docs'
      },
      {
        eyebrow: 'Control WebRTC en vivo',
        title: 'Control individual o por lotes con TURN integrado',
        desc: 'Interactúa con varias pantallas a la vez con toque sincronizado, teclado físico y portapapeles, apoyado por un relé TURN UDP/TCP integrado.',
        actionLabel: 'Configurar TURN',
        linkType: 'docs'
      },
      {
        eyebrow: 'Servidor MCP nativo',
        title: 'Genera un token y controla tu flota con IA',
        desc: 'Incluye un endpoint MCP Streamable HTTP y la documentación de xxtouch-script para que tus agentes de IA consulten dispositivos, lancen scripts y muevan archivos.',
        actionLabel: 'Guía de MCP',
        linkType: 'docs'
      },
      {
        eyebrow: 'Archivos y despliegue simple',
        title: 'Transferencia bidireccional y binario sin dependencias',
        desc: 'Gestiona scripts, archivos e informes en el servidor con transferencia rápida. Un binario en Go con la consola integrada o imágenes Docker multiarquitectura.',
        actionLabel: 'Ver descargas',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: '¿Listo para desplegar tu servidor?',
    bottomCtaSubtitle: 'Elige la arquitectura de tu servidor o usa Docker para poner en marcha tu consola en minutos.',

    dlHeroTitle: 'Descargar XXTCloudControl',
    dlHeroSubtitle: 'Elige la versión para el sistema operativo y la arquitectura de tu servidor. Sincronizada con la última release.',
    dlSectionDesktop: 'Binarios del servidor',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Servidor Go autónomo con consola web integrada, WebSocket, relé TURN interno y soporte MCP.',
    dlLearnMore: 'Documentación',
    dlReleaseNotes: 'Notas de versión',
    dlCurrentSystemBadge: 'Sistema actual',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Contenedor Docker',
    dlDockerDesc: 'Publicado en GHCR y Docker Hub con soporte nativo para linux/amd64 y linux/arm64.',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: 'Copiar',
    copiedBtn: 'Copiado',
    copyManuallyPrompt: 'Copia manualmente:',
    shaLabel: 'SHA256',
    dlSectionQuickStart: 'Inicio rápido',
    quickDeployItems: [
      { platform: 'macOS', summary: 'Descomprime y ejecuta ./xxtcloudserver-darwin-arm64 o amd64; luego abre http://<servidor>:46980.' },
      { platform: 'Windows', summary: 'Descomprime y ejecuta xxtcloudserver-windows-amd64.exe o arm64. Usa -set-password para cambiar la contraseña.' },
      { platform: 'Linux', summary: 'Descomprime y ejecuta ./xxtcloudserver-linux-amd64 o arm64; se recomienda systemd o supervisor.' },
      { platform: 'Docker', summary: 'Expón 46980/tcp y 43478/tcp+udp para TURN, y monta /app/data para conservar los datos.' }
    ],
    dlHistoryLink: 'Todas las versiones',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: '¿Prefieres el repositorio de GitHub? Visita',
    noAssets: 'Todavía no hay archivos disponibles.',

    footerTagline: 'Servidor de control en la nube XXTouch',
    footerDocs: 'Documentación',
    footerDownload: 'Descargar',
    footerReleases: 'GitHub Releases',
    footerIssues: 'Incidencias'
  },
  'pt-BR': {
    homeTitle: 'XXTCloudControl — Servidor de controle em nuvem XXTouch',
    homeDescription: 'Servidor auto-hospedado e painel web para gerenciar iPhones e iPads via WebSocket, controle remoto WebRTC com TURN integrado e MCP para agentes de IA.',
    downloadPageTitle: 'Baixar XXTCloudControl',
    downloadPageDescription: 'Obtenha a versão mais recente do XXTCloudControl para macOS, Windows, Linux e Docker.',
    navOverview: 'Prévia',
    navFeatures: 'Recursos',
    navDocs: 'Documentação',
    navChangelog: 'Alterações',
    navDownloadBtn: 'Baixar',
    themeToggleLabel: 'Alternar tema claro / escuro',
    languageNavLabel: 'Escolher idioma',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: 'Seu painel em nuvem para XXTouch',
    heroSubtitle: 'Gerencie frotas de iPhone e iPad pelo navegador via WebSocket: scripts por grupo, controle em lote via WebRTC, repositório de arquivos e MCP para agentes de IA.',
    heroDownloadNow: 'Baixar agora',
    heroDownloadDetected: 'Baixar para {platform}',
    heroAllDownloads: 'Todos os downloads',
    screenshotAlt: 'Captura da interface do XXTCloudControl',
    tryHintPrefix: 'Experimente ao vivo:',
    tryHints: ['Filtrar por grupo', 'Executar scripts e ver logs', 'Editar formulários dinâmicos', 'Abrir controle em lote', 'Explorar arquivos do servidor'],

    featuresEyebrow: 'Feito para frotas remotas',
    featuresTitle: 'Da conexão remota à orquestração por IA',
    featuresSubtitle: 'Um único binário leve que concentra o fluxo de trabalho diário em um painel limpo no navegador.',
    features: [
      {
        eyebrow: 'Conexão remota e grupos',
        title: 'Vincule via QR e aplique configurações por grupo',
        desc: 'Conexão contínua por WebSocket com TLS/WSS opcional. Vincule scripts e formulários dinâmicos a cada grupo e acompanhe os logs em tempo real.',
        actionLabel: 'Ver recursos',
        linkType: 'docs'
      },
      {
        eyebrow: 'Controle WebRTC ao vivo',
        title: 'Controle individual ou em lote com TURN integrado',
        desc: 'Controle várias telas ao mesmo tempo com toque sincronizado, teclado físico e área de transferência, apoiado por servidor TURN UDP/TCP embutido.',
        actionLabel: 'Configurar TURN',
        linkType: 'docs'
      },
      {
        eyebrow: 'Servidor MCP nativo',
        title: 'Gere um token e deixe agentes de IA operarem',
        desc: 'Expõe um endpoint MCP Streamable HTTP com documentação xxtouch-script integrada para listar dispositivos, executar scripts e transferir arquivos.',
        actionLabel: 'Guia de MCP',
        linkType: 'docs'
      },
      {
        eyebrow: 'Arquivos e deploy simples',
        title: 'Transferência bidirecional e binário sem dependências',
        desc: 'Repositório integrado de scripts, arquivos e relatórios com troca rápida de arquivos. Binário Go com painel embutido e imagens Docker multiarquitetura.',
        actionLabel: 'Ver pacotes',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: 'Pronto para iniciar seu servidor?',
    bottomCtaSubtitle: 'Escolha a arquitetura do seu servidor ou use Docker para subir o painel em minutos.',

    dlHeroTitle: 'Baixar XXTCloudControl',
    dlHeroSubtitle: 'Escolha o pacote compatível com o sistema operacional e a arquitetura do seu servidor.',
    dlSectionDesktop: 'Binários do servidor',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Servidor Go independente com painel web embutido, WebSocket, relé TURN interno e suporte a MCP.',
    dlLearnMore: 'Documentação',
    dlReleaseNotes: 'Notas da versão',
    dlCurrentSystemBadge: 'Sistema atual',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Contêiner Docker',
    dlDockerDesc: 'Publicado no GHCR e Docker Hub com suporte nativo a linux/amd64 e linux/arm64.',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: 'Copiar',
    copiedBtn: 'Copiado',
    copyManuallyPrompt: 'Copie manualmente:',
    shaLabel: 'SHA256',
    dlSectionQuickStart: 'Início rápido',
    quickDeployItems: [
      { platform: 'macOS', summary: 'Extraia e execute ./xxtcloudserver-darwin-arm64 ou amd64; depois acesse http://<servidor>:46980.' },
      { platform: 'Windows', summary: 'Extraia e execute xxtcloudserver-windows-amd64.exe ou arm64. Use -set-password para definir a senha.' },
      { platform: 'Linux', summary: 'Extraia e execute ./xxtcloudserver-linux-amd64 ou arm64; recomenda-se systemd ou supervisor.' },
      { platform: 'Docker', summary: 'Exponha 46980/tcp e 43478/tcp+udp para TURN e monte /app/data para persistir os dados.' }
    ],
    dlHistoryLink: 'Todas as versões',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: 'Precisa do espelho no GitHub? Acesse',
    noAssets: 'Ainda não há arquivos disponíveis.',

    footerTagline: 'Servidor de controle em nuvem XXTouch',
    footerDocs: 'Documentação',
    footerDownload: 'Baixar',
    footerReleases: 'GitHub Releases',
    footerIssues: 'Problemas'
  },
  'ru-RU': {
    homeTitle: 'XXTCloudControl — Облачный сервер управления XXTouch',
    homeDescription: 'Сервер и веб-панель для удалённого управления парком iPhone и iPad по WebSocket, пакетного WebRTC-доступа со встроенным TURN и подключения ИИ-агентов через MCP.',
    downloadPageTitle: 'Скачать XXTCloudControl',
    downloadPageDescription: 'Актуальные сборки XXTCloudControl для macOS, Windows, Linux и Docker.',
    navOverview: 'Предпросмотр',
    navFeatures: 'Возможности',
    navDocs: 'Документация',
    navChangelog: 'Изменения',
    navDownloadBtn: 'Скачать',
    themeToggleLabel: 'Переключить светлую/тёмную тему',
    languageNavLabel: 'Выбрать язык',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: 'Облачная консоль XXTouch',
    heroSubtitle: 'Управляйте парком iPhone и iPad из браузера по WebSocket: групповой запуск скриптов, пакетное управление экранами WebRTC, файловое хранилище и MCP для ИИ-агентов.',
    heroDownloadNow: 'Скачать сейчас',
    heroDownloadDetected: 'Скачать для {platform}',
    heroAllDownloads: 'Все загрузки',
    screenshotAlt: 'Снимок интерфейса XXTCloudControl',
    tryHintPrefix: 'Попробуйте вживую:',
    tryHints: ['Фильтр устройств по группам', 'Запуск скриптов и журнал', 'Динамические формы настроек', 'Пакетное управление экраном', 'Файлы сервера и устройств'],

    featuresEyebrow: 'Для распределённого парка устройств',
    featuresTitle: 'От удалённого доступа до управления через ИИ',
    featuresSubtitle: 'Один лёгкий бинарный файл объединяет все частые задачи администрирования в чистой веб-панели.',
    features: [
      {
        eyebrow: 'Удалённый доступ и группы',
        title: 'Подключение по QR и групповые конфигурации',
        desc: 'Стабильное соединение WebSocket с опциональным TLS/WSS. Назначайте скрипты и переопределения динамических форм по группам и следите за логами в реальном времени.',
        actionLabel: 'О возможностях',
        linkType: 'docs'
      },
      {
        eyebrow: 'WebRTC-управление экраном',
        title: 'Одиночный и пакетный доступ со встроенным TURN',
        desc: 'Синхронное управление несколькими экранами, аппаратная клавиатура и буфер обмена прямо в браузере, со встроенным UDP/TCP TURN для обхода NAT.',
        actionLabel: 'Настройка TURN',
        linkType: 'docs'
      },
      {
        eyebrow: 'Встроенный MCP-сервер',
        title: 'Токен в один клик для подключения ИИ-агентов',
        desc: 'Поддержка Streamable HTTP MCP и встроенная база xxtouch-script позволяют ИИ-клиентам просматривать устройства, запускать скрипты и обмениваться файлами.',
        actionLabel: 'Руководство MCP',
        linkType: 'docs'
      },
      {
        eyebrow: 'Файлы и простое развёртывание',
        title: 'Двусторонний обмен файлами и один бинарник',
        desc: 'Серверное хранилище scripts/files/reports и быстрая передача файлов. Go-сервер со встроенным фронтендом и мультиархитектурные образы Docker.',
        actionLabel: 'Перейти к загрузкам',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: 'Готовы развернуть сервер?',
    bottomCtaSubtitle: 'Выберите сборку под архитектуру сервера или запустите Docker-контейнер за пару минут.',

    dlHeroTitle: 'Скачать XXTCloudControl',
    dlHeroSubtitle: 'Выберите сборку для вашей ОС и архитектуры процессора. Всегда синхронизировано с последним релизом.',
    dlSectionDesktop: 'Бинарные сборки сервера',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Автономный Go-сервер со встроенной веб-консолью, WebSocket, ретранслятором TURN и поддержкой MCP.',
    dlLearnMore: 'Документация',
    dlReleaseNotes: 'Список изменений',
    dlCurrentSystemBadge: 'Ваша ОС',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Docker-контейнер',
    dlDockerDesc: 'Образы в GHCR и Docker Hub с поддержкой linux/amd64 и linux/arm64.',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: 'Копировать',
    copiedBtn: 'Скопировано',
    copyManuallyPrompt: 'Скопируйте вручную:',
    shaLabel: 'SHA256',
    dlSectionQuickStart: 'Быстрый старт',
    quickDeployItems: [
      { platform: 'macOS', summary: 'Распакуйте и запустите ./xxtcloudserver-darwin-arm64 или amd64, затем откройте http://<адрес>:46980.' },
      { platform: 'Windows', summary: 'Распакуйте и запустите xxtcloudserver-windows-amd64.exe или arm64. Пароль задаётся флагом -set-password.' },
      { platform: 'Linux', summary: 'Распакуйте и запустите ./xxtcloudserver-linux-amd64 или arm64. Для фоновой работы используйте systemd.' },
      { platform: 'Docker', summary: 'Пробросьте 46980/tcp и 43478/tcp+udp для TURN, примонтируйте том /app/data.' }
    ],
    dlHistoryLink: 'Все релизы',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: 'Нужно зеркало GitHub? Перейдите в',
    noAssets: 'Файлы для загрузки пока недоступны.',

    footerTagline: 'Облачная консоль XXTouch',
    footerDocs: 'Документация',
    footerDownload: 'Скачать',
    footerReleases: 'GitHub Releases',
    footerIssues: 'Обратная связь'
  },
  'fr-FR': {
    homeTitle: 'XXTCloudControl — Serveur de contrôle cloud XXTouch',
    homeDescription: 'Serveur auto-hébergé et console web pour piloter vos iPhone et iPad via WebSocket, contrôle WebRTC par lot avec TURN intégré et MCP pour agents IA.',
    downloadPageTitle: 'Télécharger XXTCloudControl',
    downloadPageDescription: 'Téléchargez la dernière version de XXTCloudControl pour macOS, Windows, Linux et Docker.',
    navOverview: 'Aperçu',
    navFeatures: 'Fonctionnalités',
    navDocs: 'Documentation',
    navChangelog: 'Nouveautés',
    navDownloadBtn: 'Télécharger',
    themeToggleLabel: 'Changer le thème clair / sombre',
    languageNavLabel: 'Choisir la langue',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: 'Votre console cloud XXTouch',
    heroSubtitle: 'Pilotez vos flottes d’iPhone et d’iPad depuis le navigateur via WebSocket : scripts par groupe, contrôle WebRTC en lot, gestionnaire de fichiers et MCP pour l’IA.',
    heroDownloadNow: 'Télécharger',
    heroDownloadDetected: 'Télécharger pour {platform}',
    heroAllDownloads: 'Tous les téléchargements',
    screenshotAlt: 'Capture de l’interface XXTCloudControl',
    tryHintPrefix: 'Testez en direct :',
    tryHints: ['Filtrer par groupe', 'Lancer un script et suivre les logs', 'Modifier un formulaire dynamique', 'Ouvrir le contrôle en lot', 'Parcourir les fichiers'],

    featuresEyebrow: 'Conçu pour les flottes distantes',
    featuresTitle: 'De la connexion distante à l’orchestration par IA',
    featuresSubtitle: 'Un binaire léger tout-en-un qui réunit vos opérations quotidiennes dans une console web épurée.',
    features: [
      {
        eyebrow: 'Accès distant et groupes',
        title: 'Association par QR et réglages par groupe',
        desc: 'Connexion permanente par WebSocket avec TLS/WSS en option. Associez des scripts et formulaires dynamiques par groupe et suivez les journaux en direct.',
        actionLabel: 'Voir les fonctions',
        linkType: 'docs'
      },
      {
        eyebrow: 'Contrôle WebRTC en direct',
        title: 'Pilotage simple ou en lot avec TURN intégré',
        desc: 'Contrôlez plusieurs écrans simultanément avec tactile, clavier physique et presse-papiers synchronisés, grâce au relais TURN UDP/TCP intégré.',
        actionLabel: 'Configurer TURN',
        linkType: 'docs'
      },
      {
        eyebrow: 'Serveur MCP natif',
        title: 'Un jeton en un clic pour vos agents IA',
        desc: 'Expose un point de terminaison MCP Streamable HTTP avec la documentation xxtouch-script intégrée pour lister les appareils, exécuter des scripts et transférer des fichiers.',
        actionLabel: 'Guide MCP',
        linkType: 'docs'
      },
      {
        eyebrow: 'Fichiers et déploiement simple',
        title: 'Transfert bidirectionnel et binaire autonome',
        desc: 'Dépôt intégré scripts/files/reports avec transferts rapides. Un seul binaire Go embarquant l’interface web, ainsi que des images Docker multi-architectures.',
        actionLabel: 'Voir les paquets',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: 'Prêt à déployer votre serveur ?',
    bottomCtaSubtitle: 'Choisissez l’architecture de votre serveur ou lancez Docker pour démarrer en quelques minutes.',

    dlHeroTitle: 'Télécharger XXTCloudControl',
    dlHeroSubtitle: 'Choisissez le paquet adapté au système et à l’architecture de votre serveur.',
    dlSectionDesktop: 'Binaires serveur',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Serveur Go autonome avec console web embarquée, WebSocket, relais TURN intégré et support MCP.',
    dlLearnMore: 'Documentation',
    dlReleaseNotes: 'Notes de version',
    dlCurrentSystemBadge: 'Système actuel',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Conteneur Docker',
    dlDockerDesc: 'Publié sur GHCR et Docker Hub en natif pour linux/amd64 et linux/arm64.',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: 'Copier',
    copiedBtn: 'Copié',
    copyManuallyPrompt: 'Copiez manuellement :',
    shaLabel: 'SHA256',
    dlSectionQuickStart: 'Démarrage rapide',
    quickDeployItems: [
      { platform: 'macOS', summary: 'Décompressez et lancez ./xxtcloudserver-darwin-arm64 ou amd64, puis ouvrez http://<hôte>:46980.' },
      { platform: 'Windows', summary: 'Décompressez et lancez xxtcloudserver-windows-amd64.exe ou arm64. Utilisez -set-password pour le mot de passe.' },
      { platform: 'Linux', summary: 'Décompressez et lancez ./xxtcloudserver-linux-amd64 ou arm64 avec systemd ou supervisor.' },
      { platform: 'Docker', summary: 'Exposez 46980/tcp et 43478/tcp+udp pour TURN, puis montez le volume /app/data.' }
    ],
    dlHistoryLink: 'Toutes les versions',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: 'Besoin du miroir GitHub ? Rendez-vous sur',
    noAssets: 'Aucun fichier n’est encore disponible.',

    footerTagline: 'Console cloud XXTouch',
    footerDocs: 'Documentation',
    footerDownload: 'Télécharger',
    footerReleases: 'GitHub Releases',
    footerIssues: 'Signaler un problème'
  },
  'de-DE': {
    homeTitle: 'XXTCloudControl — XXTouch Cloud-Steuerungsserver',
    homeDescription: 'Selbstgehosteter Cloud-Server und Web-Konsole für iPhone- und iPad-Flotten über WebSocket, WebRTC-Stapelsteuerung mit integriertem TURN und MCP für KI-Agenten.',
    downloadPageTitle: 'XXTCloudControl herunterladen',
    downloadPageDescription: 'Holen Sie sich die neueste Version von XXTCloudControl für macOS, Windows, Linux und Docker.',
    navOverview: 'Vorschau',
    navFeatures: 'Funktionen',
    navDocs: 'Dokumentation',
    navChangelog: 'Änderungen',
    navDownloadBtn: 'Herunterladen',
    themeToggleLabel: 'Hell-/Dunkelmodus umschalten',
    languageNavLabel: 'Sprache auswählen',

    heroHeadingLine1: 'XXTCloudControl',
    heroHeadingLine2: 'Ihre XXTouch Cloud-Konsole',
    heroSubtitle: 'Verwalten Sie iPhone- und iPad-Flotten über WebSocket direkt im Browser: Gruppenskripte, WebRTC-Stapelsteuerung, Datei-Hub und MCP-Anbindung für KI-Agenten.',
    heroDownloadNow: 'Jetzt herunterladen',
    heroDownloadDetected: 'Für {platform} herunterladen',
    heroAllDownloads: 'Alle Downloads',
    screenshotAlt: 'Bildschirmfoto der XXTCloudControl-Oberfläche',
    tryHintPrefix: 'Live ausprobieren:',
    tryHints: ['Geräte nach Gruppe filtern', 'Skripte starten & Logs prüfen', 'Dynamische Formulare bearbeiten', 'Stapel-Fernsteuerung öffnen', 'Server- & Gerätedateien ansehen'],

    featuresEyebrow: 'Für verteilte Geräteflotten',
    featuresTitle: 'Von der Fernverbindung bis zur KI-Orchestrierung',
    featuresSubtitle: 'Eine schlanke Einzeldatei vereint alle wichtigen Verwaltungsaufgaben in einer klaren Web-Oberfläche.',
    features: [
      {
        eyebrow: 'Fernzugriff & Gruppen',
        title: 'Per QR koppeln, Gruppen-Skripte automatisch anwenden',
        desc: 'Stabile WebSocket-Verbindungen mit optionalem TLS/WSS. Binden Sie Skripte und dynamische Formular-Overrides pro Gruppe und verfolgen Sie Live-Logs.',
        actionLabel: 'Funktionen ansehen',
        linkType: 'docs'
      },
      {
        eyebrow: 'WebRTC-Live-Steuerung',
        title: 'Einzel- & Stapelsteuerung mit integriertem TURN',
        desc: 'Steuern Sie mehrere Bildschirme synchron per Touch, Hardware-Tastatur und Zwischenablage – gestützt durch ein eingebautes UDP/TCP-TURN-Relay.',
        actionLabel: 'TURN einrichten',
        linkType: 'docs'
      },
      {
        eyebrow: 'Nativer MCP-Server',
        title: 'Token erstellen und Geräte per KI-Agent steuern',
        desc: 'Bietet einen Streamable-HTTP-MCP-Endpunkt samt eingebetteter xxtouch-script-Dokumentation, damit KI-Agenten Geräte prüfen, Skripte starten und Dateien tauschen können.',
        actionLabel: 'MCP-Anleitung',
        linkType: 'docs'
      },
      {
        eyebrow: 'Datei-Hub & Deployment',
        title: 'Zwei-Wege-Dateitransfer & eigenständige Binärdatei',
        desc: 'Integriertes Repository für scripts/files/reports mit schnellem Dateiaustausch. Go-Binärdatei mit eingebetteter Konsole sowie Multi-Arch-Docker-Images.',
        actionLabel: 'Pakete ansehen',
        linkType: 'download'
      }
    ],

    bottomCtaTitle: 'Bereit für Ihre Cloud-Konsole?',
    bottomCtaSubtitle: 'Wählen Sie Ihre Server-Architektur oder starten Sie per Docker in wenigen Minuten.',

    dlHeroTitle: 'XXTCloudControl herunterladen',
    dlHeroSubtitle: 'Wählen Sie das passende Paket für Betriebssystem und Architektur Ihres Servers.',
    dlSectionDesktop: 'Server-Binärpakete',
    dlCardTitle: 'XXTCloudControl',
    dlCardDesc: 'Eigenständiger Go-Server mit eingebetteter Web-Konsole, WebSocket, integriertem TURN-Relay und MCP-Unterstützung.',
    dlLearnMore: 'Dokumentation',
    dlReleaseNotes: 'Release Notes',
    dlCurrentSystemBadge: 'Aktuelles OS',
    dlMacLabel: 'macOS',
    dlMacSub: 'Apple Silicon / Intel',
    dlMacArm64: 'macOS Apple Silicon (arm64)',
    dlMacAmd64: 'macOS Intel (amd64)',
    dlWinLabel: 'Windows',
    dlWinSub: 'x64 / ARM64',
    dlWinAmd64: 'Windows x64 (amd64)',
    dlWinArm64: 'Windows ARM64 (arm64)',
    dlLinuxLabel: 'Linux',
    dlLinuxSub: 'AMD64 / ARM64',
    dlLinuxAmd64: 'Linux AMD64 (x86_64)',
    dlLinuxArm64: 'Linux ARM64 (aarch64)',
    dlSectionDocker: 'Docker-Container',
    dlDockerDesc: 'Veröffentlicht auf GHCR und Docker Hub für linux/amd64 und linux/arm64.',
    dlDockerComposeTab: 'Docker Compose',
    dlDockerGhcrTab: 'GHCR',
    dlDockerHubTab: 'Docker Hub',
    copyBtn: 'Kopieren',
    copiedBtn: 'Kopiert',
    copyManuallyPrompt: 'Manuell kopieren:',
    shaLabel: 'SHA256',
    dlSectionQuickStart: 'Schnellstart',
    quickDeployItems: [
      { platform: 'macOS', summary: 'Entpacken und ./xxtcloudserver-darwin-arm64 oder amd64 starten; danach http://<host>:46980 öffnen.' },
      { platform: 'Windows', summary: 'Entpacken und xxtcloudserver-windows-amd64.exe oder arm64 starten. Kennwort per -set-password ändern.' },
      { platform: 'Linux', summary: 'Entpacken und ./xxtcloudserver-linux-amd64 oder arm64 mit systemd oder supervisor betreiben.' },
      { platform: 'Docker', summary: 'Ports 46980/tcp sowie 43478/tcp+udp für TURN freigeben und /app/data dauerhaft einbinden.' }
    ],
    dlHistoryLink: 'Alle Versionen',
    dlChecksumsLink: 'checksums.txt',
    dlGithubMirrorNote: 'GitHub-Mirror benötigt? Besuchen Sie',
    noAssets: 'Zurzeit sind keine Dateien verfügbar.',

    footerTagline: 'XXTouch Cloud-Konsole',
    footerDocs: 'Dokumentation',
    footerDownload: 'Herunterladen',
    footerReleases: 'GitHub Releases',
    footerIssues: 'Feedback'
  }
};

export function sitePathForLocale(locale: SiteLocale, page: 'home' | 'download' = 'home'): string {
  const slug = siteLocaleMeta[locale].slug;
  return (slug ? slug + '/' : '') + (page === 'download' ? 'download/' : '');
}

export function docsURLForLocale(locale: SiteLocale): string {
  const repository = 'https://github.com/havonz/XXTCloudControl';
  if (locale === 'zh-CN') {
    return `${repository}#readme`;
  }
  return `${repository}/blob/main/docs/i18n/README.${locale}.md`;
}
