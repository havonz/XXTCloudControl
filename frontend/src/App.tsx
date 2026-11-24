import { Component, createSignal, onCleanup, createMemo, createEffect, lazy, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { useToast } from './components/ToastContext';
import { WebSocketService, WebSocketCommandError, DeviceDisconnectedError, type Device, type DeviceFileEntry, type DeviceFileMutation } from './services/WebSocketService';
import { AuthService, LoginCredentials } from './services/AuthService';
import { createGroupStore } from './services/GroupStore';
import { createDeviceSelectionCoordinator } from './services/DeviceSelectionCoordinator';
import { FileTransferService } from './services/FileTransferService';
import LoginForm from './components/LoginForm';
import NewGroupModal from './components/NewGroupModal';
import AddToGroupModal from './components/AddToGroupModal';
import AsyncBoundary from './components/AsyncBoundary';
import { useTheme } from './components/ThemeContext';
import LanguageSelect from './components/LanguageSelect';
import { IconMoon, IconSun, IconDesktop } from './icons';
import styles from './App.module.css';
import { ScannedFile } from './utils/fileUpload';
import { runWithConcurrency } from './utils/runWithConcurrency';
import { setApiBaseUrl, authFetch } from './services/httpAuth';
import { debugLog } from './utils/debugLogger';
import { useI18n } from './i18n';
import { localizeApiError } from './utils/apiError';
import { localizeUpdateError } from './utils/updateError';

const MCPAccessModal = lazy(() => import('./components/MCPAccessModal'));
const DeviceList = lazy(() => import('./components/DeviceList'));
const DeviceFileBrowser = lazy(() => import('./components/DeviceFileBrowser'));
const GroupList = lazy(() => import('./components/GroupList'));
const BindPage = lazy(() => import('./components/BindPage'));

const VERSION_CACHE_KEY = 'xxt_server_version';
const FILE_MUTATION_IDLE_TIMEOUT = 5 * 60_000;

type UpdateBusyAction = '' | 'check' | 'download' | 'apply';

interface UpdateState {
  stage: string;
  lastError?: string;
  lastErrorCode?: string;
  lastErrorParams?: Record<string, unknown>;
  lastErrorDetail?: string;
  latestVersion?: string;
  latestPublishedAt?: string;
  hasUpdate?: boolean;
  ignored?: boolean;
  downloadTotalBytes?: number;
  downloadedBytes?: number;
  downloadedVersion?: string;
  appliedVersion?: string;
}

interface UpdateConfig {
  enabled?: boolean;
}

interface UpdateStatusPayload {
  currentVersion: string;
  config?: UpdateConfig;
  state: UpdateState;
}

interface UpdatePanelPosition {
  left: number;
  top: number;
}

const App: Component = () => {
  const toast = useToast();
  const [mcpOpen, setMCPOpen] = createSignal(false);
  const { themeMode, cycleTheme } = useTheme();
  const { t, locale } = useI18n();
  
  // Check if current URL is the public bind page
  const [isBindPage, setIsBindPage] = createSignal(window.location.pathname === '/bind');
  
  const [isAuthenticated, setIsAuthenticated] = createSignal(false);
  const [isConnecting, setIsConnecting] = createSignal(false);
  const [loginError, setLoginError] = createSignal('');
  const [loginErrorCode, setLoginErrorCode] = createSignal('');
  const [showLoginTimeHint, setShowLoginTimeHint] = createSignal(false);
  const [devices, setDevices] = createSignal<Device[]>([]);
  const [selectedDevices, setSelectedDevices] = createSignal<Device[]>([]);
  const deviceSelectionCoordinator = createDeviceSelectionCoordinator();
  const [isLoadingDevices, setIsLoadingDevices] = createSignal(false);
  
  // Server information for device binding
  const [serverHost, setServerHost] = createSignal('');
  const [serverPort, setServerPort] = createSignal('');
  const [serverVersion, setServerVersion] = createSignal('');
  const [updateStatus, setUpdateStatus] = createSignal<UpdateStatusPayload | null>(null);
  const [updatePanelOpen, setUpdatePanelOpen] = createSignal(false);
  const [updatePanelPosition, setUpdatePanelPosition] = createSignal<UpdatePanelPosition>({ left: 0, top: 0 });
  const [updateBusyAction, setUpdateBusyAction] = createSignal<UpdateBusyAction>('');
  const [cancelingDownload, setCancelingDownload] = createSignal(false);
  
  // File browser state
  const [fileBrowserOpen, setFileBrowserOpen] = createSignal(false);
  const fileBrowserActivated = createMemo<boolean>(opened => opened || fileBrowserOpen(), false);
  const [fileBrowserDevice, setFileBrowserDevice] = createSignal<{udid: string, name: string} | null>(null);
  const [serverConnected, setServerConnected] = createSignal(false);
  const [fileList, setFileList] = createSignal<DeviceFileEntry[] | null>(null);
  let fileListRequest = 0;
  let fileBrowserPath: string | null = null;
  const [fileBrowserConnection, setFileBrowserConnection] = createSignal<symbol>();
  let fileMutationRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  const [fileListStatus, setFileListStatus] = createSignal<{ loading: boolean; error?: Error }>({ loading: false });
  const fileListError = createMemo(() => {
    const error = fileListStatus().error;
    if (!error) return;
    const reason = error instanceof WebSocketCommandError ? error.format(t) : error.message;
    return t('files.load_failed', { msg: reason });
  });
  
  // Mobile UI state
  const [isMobileMenuOpen, setIsMobileMenuOpen] = createSignal(false);
  
  // Group management state
  const groupStore = createGroupStore();
  const [showNewGroupModal, setShowNewGroupModal] = createSignal(false);
  const [showAddToGroupModal, setShowAddToGroupModal] = createSignal(false);

  createEffect(() => {
    if (isAuthenticated()) {
      document.title = t('app.document_title', { count: selectedDevices().length });
    }
  });
  
  // Filter devices based on selected groups
  const filteredDevices = createMemo(() => {
    const visible = groupStore.visibleDeviceIds();
    if (visible === null) return devices(); // Show all devices
    return devices().filter(d => visible.has(d.udid));
  });

  const currentGroup = createMemo(() => {
    const groupIds = Array.from(groupStore.checkedGroups()).filter((groupId) => groupId !== '__all__');
    if (groupIds.length !== 1) return null;

    const [groupId] = groupIds;
    return groupStore.groups().find((group) => group.id === groupId) || null;
  });

  const fileBrowserSelectedScript = createMemo(() => {
    const browserDevice = fileBrowserDevice();
    if (!browserDevice) return null;
    return devices().find(d => d.udid === browserDevice.udid)?.script?.select ?? null;
  });
  
  let wsService: WebSocketService | null = null;
  let disposed = false;
  const authService = AuthService.getInstance();
  const fileTransferService = FileTransferService.getInstance();
  let updateTriggerRef: HTMLButtonElement | undefined;
  let updatePanelRef: HTMLDivElement | undefined;
  let updateReconnectTimer: ReturnType<typeof setInterval> | null = null;
  let updateStatusPollTimer: ReturnType<typeof setInterval> | null = null;
  let updateStatusPollingInFlight = false;

  // Prevent browser default context menu and Cmd+A select all (except in input fields)
  const handleGlobalContextMenu = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const tagName = target.tagName.toLowerCase();
    // Allow context menu in input/textarea/contenteditable elements
    if (tagName === 'input' || tagName === 'textarea' || target.isContentEditable) {
      return;
    }
    e.preventDefault();
  };

  const handleGlobalKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const tagName = target.tagName.toLowerCase();
    // Allow shortcuts in input/textarea/contenteditable elements
    if (tagName === 'input' || tagName === 'textarea' || target.isContentEditable) {
      return;
    }
    // Block Cmd+A (select all) outside of input fields
    if ((e.metaKey || e.ctrlKey) && e.key === 'a') {
      e.preventDefault();
    }
  };

  const positionUpdatePanel = () => {
    if (!updateTriggerRef) return;
    const rect = updateTriggerRef.getBoundingClientRect();
    const panelWidth = window.matchMedia('(max-width: 768px)').matches ? 260 : 320;
    const viewportPadding = 8;
    const maxLeft = Math.max(viewportPadding, window.innerWidth - panelWidth - viewportPadding);
    const left = Math.min(Math.max(viewportPadding, rect.left), maxLeft);
    const top = rect.bottom + 8;
    setUpdatePanelPosition({ left, top });
  };

  const toggleUpdatePanel = () => {
    const nextOpen = !updatePanelOpen();
    if (nextOpen) {
      positionUpdatePanel();
    }
    setUpdatePanelOpen(nextOpen);
  };

  const handleUpdatePanelViewportChange = () => {
    if (updatePanelOpen()) {
      positionUpdatePanel();
    }
  };

  const handleGlobalPointerDown = (e: PointerEvent) => {
    if (!updatePanelOpen()) return;
    const target = e.target as Node | null;
    const isInsidePanel = updatePanelRef && target && updatePanelRef.contains(target);
    const isInsideTrigger = updateTriggerRef && target && updateTriggerRef.contains(target);
    if (!isInsidePanel && !isInsideTrigger) {
      setUpdatePanelOpen(false);
    }
  };

  const formatUpdateStage = (stage?: string): string => {
    switch (stage) {
      case 'checking':
        return t('app.update.stage_checking');
      case 'update_available':
        return t('app.update.stage_update_available');
      case 'downloading':
        return t('app.update.stage_downloading');
      case 'downloaded':
        return t('app.update.stage_downloaded');
      case 'applying':
        return t('app.update.stage_applying');
      case 'failed':
        return t('app.update.stage_failed');
      case 'idle':
      default:
        return t('app.update.stage_idle');
    }
  };

  const formatBytes = (value?: number): string => {
    const size = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  };

  const isDownloadingUpdate = createMemo(() => updateStatus()?.state?.stage === 'downloading');
  const updateStage = createMemo(() => updateStatus()?.state?.stage || 'idle');
  const hasDownloadTotal = createMemo(() => (updateStatus()?.state?.downloadTotalBytes || 0) > 0);
  const updateMainAction = createMemo<'download' | 'cancel' | 'apply'>(() => {
    if (updateStage() === 'downloading') return 'cancel';
    if (updateStage() === 'downloaded') return 'apply';
    return 'download';
  });
  const updateMainButtonLabel = createMemo(() => {
    const action = updateMainAction();
    if (action === 'cancel') {
      return cancelingDownload() ? t('app.update.canceling_download') : t('app.update.cancel_download');
    }
    if (action === 'apply') {
      return updateBusyAction() === 'apply' ? t('app.update.applying') : t('app.update.apply');
    }
    return updateBusyAction() === 'download' ? t('app.update.download_preparing') : t('app.update.download');
  });
  const updateMainButtonDisabled = createMemo(() => {
    if (!isAuthenticated()) return true;
    const action = updateMainAction();
    if (action === 'cancel') {
      return cancelingDownload();
    }
    if (action === 'apply') {
      return !!updateBusyAction() || updateStage() !== 'downloaded';
    }
    return !!updateBusyAction() || !updateStatus()?.state?.hasUpdate;
  });
  const isUpdateMainDanger = createMemo(() => updateMainAction() === 'cancel');
  const downloadProgressPercent = createMemo(() => {
    const total = updateStatus()?.state?.downloadTotalBytes || 0;
    const downloaded = updateStatus()?.state?.downloadedBytes || 0;
    if (total <= 0) return 0;
    const raw = Math.floor((downloaded / total) * 100);
    return Math.min(100, Math.max(0, raw));
  });
  const downloadProgressText = createMemo(() => {
    const total = updateStatus()?.state?.downloadTotalBytes || 0;
    const downloaded = updateStatus()?.state?.downloadedBytes || 0;
    if (total > 0) {
      return `${formatBytes(downloaded)} / ${formatBytes(total)} (${downloadProgressPercent()}%)`;
    }
    return t('app.update.downloaded_bytes', { bytes: formatBytes(downloaded) });
  });
  const updateError = createMemo(() => localizeUpdateError(updateStatus()?.state, t));

  const extractUpdateStatus = (data: unknown): UpdateStatusPayload | null => {
    if (!data || typeof data !== 'object') return null;
    const map = data as Record<string, unknown>;
    if (map.status && typeof map.status === 'object') {
      return map.status as UpdateStatusPayload;
    }
    if (map.currentVersion && map.state && typeof map.state === 'object') {
      return map as unknown as UpdateStatusPayload;
    }
    return null;
  };

  const stopUpdateReconnectPolling = () => {
    if (updateReconnectTimer) {
      clearInterval(updateReconnectTimer);
      updateReconnectTimer = null;
    }
  };

  const stopUpdateStatusPolling = () => {
    if (updateStatusPollTimer) {
      clearInterval(updateStatusPollTimer);
      updateStatusPollTimer = null;
    }
    updateStatusPollingInFlight = false;
  };

  const pollUpdateStatusOnce = async () => {
    if (updateStatusPollingInFlight) {
      return;
    }
    updateStatusPollingInFlight = true;
    try {
      await loadUpdateStatus(true);
    } finally {
      updateStatusPollingInFlight = false;
    }
  };

  const loadUpdateStatus = async (silent: boolean = false) => {
    if (!isAuthenticated()) return;
    try {
      const response = await authFetch('/api/update/status');
      const data = await response.json();
      const status = extractUpdateStatus(data);
      if (status) {
        setUpdateStatus(status);
      }
      if (response.status === 401 && !silent) {
        toast.showWarning(t('app.update.auth_required_check'));
        return;
      }
      if (!response.ok && !silent) {
        toast.showError(localizeApiError(data, t, t('app.update.status_failed')).message);
      }
    } catch {
      if (!silent) {
        toast.showError(t('app.update.status_failed'));
      }
    }
  };

  const startUpdateReconnectPolling = (previousVersion: string) => {
    stopUpdateReconnectPolling();
    let attempts = 0;
    updateReconnectTimer = setInterval(async () => {
      attempts += 1;
      try {
        const host = serverHost().trim();
        const port = serverPort().trim();
        if (!host || !port) {
          return;
        }
        const baseUrl = authService.getHttpBaseUrl(host, port);
        const response = await fetch(`${baseUrl}/api/control/info`, {
          headers: { 'Accept-Language': locale() },
        });
        if (!response.ok) {
          return;
        }
        const info = await response.json();
        if (info.version) {
          setServerVersion(info.version);
          localStorage.setItem(VERSION_CACHE_KEY, info.version);
        }
        if (info.version && info.version !== previousVersion) {
          stopUpdateReconnectPolling();
          toast.showSuccess(t('app.update.completed', { version: info.version }));
          await loadUpdateStatus(true);
        }
      } catch {
        // ignore temporary network errors during restart
      }
      if (attempts >= 120) {
        stopUpdateReconnectPolling();
        toast.showWarning(t('app.update.reconnect_timeout'));
      }
    }, 1000);
  };

  const performUpdateAction = async (
    action: Exclude<UpdateBusyAction, ''>,
    path: '/api/update/check' | '/api/update/download' | '/api/update/apply'
  ) => {
    if (!isAuthenticated()) {
      toast.showWarning(t('app.update.login_required'));
      return;
    }
    if (updateBusyAction()) return;
    const previousVersion = updateStatus()?.currentVersion || serverVersion();
    setUpdateBusyAction(action);
    try {
      const response = await authFetch(path, { method: 'POST' });
      const data = await response.json();
      const status = extractUpdateStatus(data);
      if (status) {
        setUpdateStatus(status);
      }

      if (response.status === 401) {
        toast.showError(t('app.update.auth_rejected'));
        return;
      }
      if (!response.ok) {
        const error = localizeApiError(data, t, t('app.update.operation_failed'));
        const lastErrorCode = status?.state?.lastErrorCode;
        if (action === 'download' && (error.code === 'error.update.download_canceled' || lastErrorCode === 'error.update.download_canceled')) {
          await loadUpdateStatus(true);
        } else {
          toast.showError(error.message);
        }
        return;
      }

      if (action === 'check') {
        const hasUpdate = status?.state?.hasUpdate;
        const latestVersion = status?.state?.latestVersion || '-';
        if (hasUpdate) {
          toast.showSuccess(t('app.update.found_version', { version: latestVersion }));
        } else {
          toast.showInfo(t('app.update.already_latest'));
        }
      } else if (action === 'download') {
        toast.showInfo(t('app.update.download_started'));
      } else if (action === 'apply') {
        toast.showInfo(t('app.update.apply_started'));
        startUpdateReconnectPolling(previousVersion);
      }
    } catch {
      toast.showError(t('app.update.operation_failed'));
    } finally {
      setUpdateBusyAction('');
    }
  };

  const handleCheckUpdate = async () => {
    await performUpdateAction('check', '/api/update/check');
  };

  const handleDownloadUpdate = async () => {
    await performUpdateAction('download', '/api/update/download');
  };

  const handleApplyUpdate = async () => {
    await performUpdateAction('apply', '/api/update/apply');
  };

  const handleCancelDownload = async () => {
    if (!isAuthenticated()) {
      toast.showWarning(t('app.update.login_required'));
      return;
    }
    if (cancelingDownload()) return;
    setCancelingDownload(true);
    try {
      const response = await authFetch('/api/update/download/cancel', { method: 'POST' });
      const data = await response.json();
      const status = extractUpdateStatus(data);
      if (status) {
        setUpdateStatus(status);
      }
      if (response.status === 401) {
        toast.showError(t('app.update.auth_rejected'));
        return;
      }
      if (!response.ok) {
        toast.showError(localizeApiError(data, t, t('app.update.cancel_failed')).message);
        return;
      }
      toast.showInfo(t('app.update.cancel_requested'));
    } catch {
      toast.showError(t('app.update.cancel_failed'));
    } finally {
      setCancelingDownload(false);
    }
  };

  const handleUpdateMainAction = async () => {
    const action = updateMainAction();
    if (action === 'cancel') {
      await handleCancelDownload();
      return;
    }
    if (action === 'apply') {
      await handleApplyUpdate();
      return;
    }
    await handleDownloadUpdate();
  };

  // Setup global event listeners
  document.addEventListener('contextmenu', handleGlobalContextMenu);
  document.addEventListener('keydown', handleGlobalKeyDown);
  document.addEventListener('pointerdown', handleGlobalPointerDown, true);
  window.addEventListener('resize', handleUpdatePanelViewportChange);
  window.addEventListener('scroll', handleUpdatePanelViewportChange, true);

  onCleanup(() => {
    disposed = true;
    clearTimeout(fileMutationRefreshTimer);
    document.removeEventListener('contextmenu', handleGlobalContextMenu);
    document.removeEventListener('keydown', handleGlobalKeyDown);
    document.removeEventListener('pointerdown', handleGlobalPointerDown, true);
    window.removeEventListener('resize', handleUpdatePanelViewportChange);
    window.removeEventListener('scroll', handleUpdatePanelViewportChange, true);
    stopUpdateReconnectPolling();
    stopUpdateStatusPolling();
    if (wsService) {
      wsService.disconnect();
    }
  });

  const handleLogin = async (credentials: LoginCredentials) => {
    setIsConnecting(true);
    setLoginError('');
    setLoginErrorCode('');
    setShowLoginTimeHint(false);
    handleCloseFileBrowser();
    
    try {
      // 构建 WebSocket URL
      const wsUrl = authService.getWebSocketUrl(credentials.server, credentials.port, locale());
      
      const actualPassword = credentials.password;
      
      // 创建 WebSocket 服务实例
      const connection = new WebSocketService(wsUrl, actualPassword);
      wsService = connection;
      connection.onStatusChange(status => {
        if (!disposed && wsService === connection && status !== 'connected') setServerConnected(false);
      });
      
      // 监听认证结果
      wsService.onAuthResult((success, error, failure) => {
        if (disposed || wsService !== connection) return;
        setServerConnected(success);
        setIsConnecting(false);
        
        if (success) {
          // 先写入 AuthService，避免依赖 isAuthenticated 的 effect 先触发导致 HTTP 请求缺少签名
          authService.setAuthenticated(true, { ...credentials, password: actualPassword });
          setIsAuthenticated(true);
          setLoginError('');
          setLoginErrorCode('');
          setShowLoginTimeHint(false);
          
          // 设置服务器信息用于设备绑定
          setServerHost(credentials.server.trim());
          setServerPort(credentials.port.trim());
          const httpBaseUrl = authService.getHttpBaseUrl(credentials.server.trim(), credentials.port.trim());
          setApiBaseUrl(httpBaseUrl);
          fileTransferService.setBaseUrl(httpBaseUrl);
          
          // 只在成功登录后保存服务器信息和密码hash
          // 保存服务器信息
          if (credentials.server.trim()) {
            localStorage.setItem('xxt_server', credentials.server.trim());
          }
          if (credentials.port.trim()) {
            localStorage.setItem('xxt_port', credentials.port.trim());
          }
          
          // 保存密码hash（只有当传入的不是已存储的hash时）
          if (credentials.password.trim() && !credentials.password.startsWith('__STORED_PASSHASH__')) {
            const authServiceInstance = AuthService.getInstance();
            const passwordHash = authServiceInstance.hmacSHA256("XXTouch", credentials.password);
            localStorage.setItem('xxt_password_hash', passwordHash);
          }
          const browserUdid = fileBrowserDevice()?.udid;
          if (fileBrowserPath !== null && browserUdid && fileBrowserOpen()) {
            void handleListFiles(browserUdid, fileBrowserPath);
          }
        } else {
          setIsAuthenticated(false);
          handleCloseFileBrowser();
          authService.setAuthenticated(false);
          setLoginError(error || t('login.failed'));
          setLoginErrorCode(failure?.code || '');
          setShowLoginTimeHint(failure?.kind === 'authentication');
          if (wsService) {
            wsService.disconnect();
            wsService = null;
          }
        }
      });
      
      // 监听设备列表更新
      wsService.onDeviceUpdate((deviceList) => {
        if (disposed || wsService !== connection) return;
        setDevices(deviceList);
        const browserUdid = fileBrowserDevice()?.udid;
        if (fileBrowserPath !== null && browserUdid && fileBrowserOpen()) {
          const active = connection.getDeviceConnectionId(browserUdid);
          if (active && active !== fileBrowserConnection()) {
            // 新连接可能使用另一工作目录，只重新读取当前视图。
            void handleListFiles(browserUdid, fileBrowserPath);
          }
        }
        const currentSelected = selectedDevices();
        if (currentSelected.length > 0) {
          const deviceMap = new Map(deviceList.map(device => [device.udid, device]));
          let changed = false;
          const nextSelection: Device[] = [];
          for (const selected of currentSelected) {
            const updated = deviceMap.get(selected.udid);
            if (!updated) {
              changed = true;
              continue;
            }
            if (updated !== selected) {
              changed = true;
            }
            nextSelection.push(updated);
          }
          if (nextSelection.length !== currentSelected.length) {
            changed = true;
          }
          if (changed) {
            setSelectedDevices(nextSelection);
            document.title = t('app.document_title', { count: nextSelection.length });
          }
        }
        setIsLoadingDevices(false);
      });
      
      // 监听文件操作响应
      wsService.onMessage((message, responseHandled) => {
        if (['file/put', 'file/delete', 'file/move', 'file/copy'].includes(message.type)) {

          if (message.error) {
            console.error('文件操作失败:', message.error);
            // 等待回执的操作由调用方保留输入并提示错误，避免同一个失败重复弹出提示。
            if (!responseHandled) {
              const error = localizeApiError(message, t, t('common.failed')).message;
              const path = typeof message.body?.path === 'string' ? message.body.path
                : typeof message.body?.to === 'string' ? message.body.to : '';
              toast.showError(path ? `${path}: ${error}` : error);
            }
          }
        } else if (message.type === 'pasteboard/read') {

          // 剪贴板读取响应会通过消息系统传递给DeviceList组件
        } else if (message.type === 'pasteboard/write') {

          if (message.error) {
            console.error('剪贴板写入失败:', message.error);
          } else {

          }
        } else if (message.type === 'transfer/progress') {
          const { percent, currentBytes, totalBytes, targetPath } = message.body;
          debugLog('transfer', `⏳ Transfer progress (${targetPath}): ${percent.toFixed(1)}% (${currentBytes}/${totalBytes})`);
          // Note: Device message update is now handled in WebSocketService.ts
        } else if (message.type === 'device/message') {
          // Note: Device message update is now handled in WebSocketService.ts
        } else if (message.type === 'transfer/fetch/complete' || message.type === 'transfer/send/complete') {
          // Note: Device message update is now handled in WebSocketService.ts

          const transferError = message.error || (message.body?.success === false ? (message.body.error || t('websocket.transfer_failed')) : '');
          if (transferError) {
            console.error('❌ 大文件传输失败:', transferError);
          } else {
            debugLog('transfer', '✅ 大文件传输成功:', message.body);
            
            // 只在上传到设备完成时刷新文件列表（设备文件有变化）
            // 下载时不需要刷新（设备文件没有变化）
            if (message.type === 'transfer/fetch/complete' && fileBrowserPath !== null && fileBrowserOpen() && fileBrowserDevice()?.udid === message.udid) {
              handleListFiles(message.udid, fileBrowserPath);
            }
          }
        }
      });
      
      // 建立连接
      wsService.connect();
      
    } catch (error) {
      setIsConnecting(false);
      setLoginError(t('login.connection_failed', { msg: (error as Error).message }));
      setLoginErrorCode('');
      setShowLoginTimeHint(false);
    }
  };

  const applyDeviceSelection = (nextDevices: Device[]) => {
    setSelectedDevices(nextDevices);

    // Show selection count in page title for debugging
    document.title = t('app.document_title', { count: nextDevices.length });
  };

  const handleDeviceSelect = (nextDevices: Device[], touchedDeviceIds: readonly string[]) => {
    deviceSelectionCoordinator.recordManualSelection(touchedDeviceIds);
    applyDeviceSelection(nextDevices);
  };

  const handleGroupDeviceSelectionChange = (deviceIds: Set<string>) => {
    deviceSelectionCoordinator.recordGroupSelection();
    applyDeviceSelection(devices().filter((device) => deviceIds.has(device.udid)));

    if (window.innerWidth < 768) {
      setIsMobileMenuOpen(false);
    }
  };

  const handleRefreshDevices = () => {
    if (wsService) {
      setIsLoadingDevices(true);
      // 使用 control/refresh 命令让服务器从设备端获取实时状态
      wsService.refreshDeviceStates();
      // 设置一个较短的加载时间，因为实时更新会通过 app/state 消息进行
      setTimeout(() => {
        setIsLoadingDevices(false);
      }, 1000);
    }
  };

  const handleStartScript = (scriptName: string) => {
    if (wsService && selectedDevices().length > 0) {
      const deviceUdids = selectedDevices().map(device => device.udid);
      wsService.startScript(deviceUdids, scriptName);

    } else {
      console.warn('未选择设备或WebSocket服务未连接');
    }
  };

  const handleStopScript = () => {
    if (wsService && selectedDevices().length > 0) {
      const deviceUdids = selectedDevices().map(device => device.udid);
      wsService.stopScript(deviceUdids);

    } else {
      console.warn('未选择设备或WebSocket服务未连接');
    }
  };

  const handleRespringDevices = () => {
    if (wsService && selectedDevices().length > 0) {
      const deviceUdids = selectedDevices().map(device => device.udid);
      wsService.respringDevices(deviceUdids);

    } else {
      console.warn('未选择设备或WebSocket服务未连接');
    }
  };

  const handleUploadFiles = async (scannedFiles: ScannedFile[], uploadPath: string) => {
    if (!wsService) {
      console.warn('WebSocket服务未连接');
      return;
    }

    if (selectedDevices().length === 0) {
      console.warn('未选择设备');
      return;
    }

    if (!scannedFiles || scannedFiles.length === 0) {
      console.warn('未选择文件');
      return;
    }

    const activeWsService = wsService;
    const deviceUdids = selectedDevices().map(device => device.udid);

    await runWithConcurrency(scannedFiles, 3, async ({ file, relativePath }) => {
      try {
        // 构建完整的文件路径
        const fullPath = uploadPath.endsWith('/') ? `${uploadPath}${relativePath}` : `${uploadPath}/${relativePath}`;

        // 大文件走 HTTP 传输，避免 WebSocket + Base64 带来的额外内存和带宽开销
        if (FileTransferService.shouldUseLargeFileTransfer(file)) {
          const results = await fileTransferService.uploadFileToDevices(deviceUdids, file, fullPath);
          results.forEach((result, index) => {
            if (!result.success) {
              console.error(`上传大文件 ${relativePath} 到设备 ${deviceUdids[index]} 失败:`, result.error);
            }
          });
          return;
        }

        // 小文件走 WebSocket 直传
        const base64Data = await fileToBase64(file);
        await activeWsService.uploadFile(deviceUdids, fullPath, base64Data);
      } catch (error) {
        console.error(`上传文件 ${relativePath} 失败:`, error);
      }
    });
  };

  // 将文件转换为Base64格式
  const fileToBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        // 移除data:xxx;base64,前缀
        const base64 = result.split(',')[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const handleDownloadFile = async (deviceUdid: string, path: string) => {
    const connection = wsService;
    if (!connection) return;
    try {
      const encoded = await connection.getFileAsync(deviceUdid, path);
      if (disposed || wsService !== connection) return;
      const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes]));
      const link = document.createElement('a');
      try {
        link.href = url;
        link.download = path.split('/').pop() || 'unknown';
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        URL.revokeObjectURL(url);
      }
    } catch (error) {
      if (!disposed && wsService === connection) {
        toast.showError(t('files.read_failed', { msg: error instanceof Error ? error.message : String(error) }));
      }
    }
  };

  const handleOpenFileBrowser = (deviceUdid: string, deviceName: string) => {
    fileListRequest++;
    fileBrowserPath = null;
    setFileBrowserConnection(undefined);
    setFileList(null);
    setFileListStatus({ loading: false });
    setFileBrowserDevice({ udid: deviceUdid, name: deviceName });
    setFileBrowserOpen(true);
  };

  const handleCloseFileBrowser = () => {
    fileListRequest++;
    fileBrowserPath = null;
    setFileBrowserConnection(undefined);
    setFileBrowserOpen(false);
    setFileBrowserDevice(null);
    setFileList(null);
    setFileListStatus({ loading: false });
  };

  const handleListFiles = async (deviceUdid: string, path: string, keepContents = false) => {
    clearTimeout(fileMutationRefreshTimer);
    fileMutationRefreshTimer = undefined;
    const connection = wsService;
    const request = ++fileListRequest;
    const deviceConnection = connection?.getDeviceConnectionId(deviceUdid);
    fileBrowserPath = path;
    // 网页断线时只能知道设备暂时不可达，仍须保留剪贴板所属的最后一次已确认连接。
    if (deviceConnection) setFileBrowserConnection(deviceConnection);
    setFileListStatus({ loading: true });
    if (!keepContents) setFileList(null);
    const isCurrentRequest = () => !disposed && wsService === connection && request === fileListRequest
      && fileBrowserOpen() && fileBrowserDevice()?.udid === deviceUdid;
    try {
      if (!connection || connection.getConnectionStatus() !== 'connected') throw new WebSocketCommandError(t => t('websocket.not_connected'));
      if (!deviceConnection) throw new WebSocketCommandError(t => t('error.device.offline'));
      const files = await connection.listFilesAsync(deviceUdid, path);
      // 后台扫描和旧目录请求只交付自己的调用方，不能更新当前浏览视图。
      if (isCurrentRequest()) {
        setFileList(files);
        setFileListStatus({ loading: false });
      }
    } catch (error) {
      if (isCurrentRequest()) {
        setFileListStatus({ loading: false, error: error instanceof Error ? error : new Error(String(error)) });
      }
    }
  };

  const handleListFilesAsync = async (deviceUdid: string, path: string): Promise<DeviceFileEntry[]> => {
    if (!wsService) throw new Error(t('websocket.not_connected'));
    return wsService.listFilesAsync(deviceUdid, path);
  };

  const handleFileMutations = (
    deviceUdid: string,
    operations: DeviceFileMutation[],
    openedOn: symbol | undefined,
  ): boolean[] => {
    const connection = wsService;
    if (!connection || connection.getConnectionStatus() !== 'connected') {
      toast.showError(t('websocket.not_connected'));
      return [];
    }
    const deviceConnection = connection.getDeviceConnectionId(deviceUdid);
    if (!deviceConnection) {
      toast.showError(t('error.device.offline'));
      return [];
    }
    if (deviceConnection !== openedOn) {
      toast.showError(t('files.target_changed'));
      return [];
    }
    let interruption: string | undefined;
    const batch = new AbortController();
    // 设备逐项执行已入队的操作，五分钟从本批最后一次有效回执起算。
    const expire = () => batch.abort();
    let idleTimer = setTimeout(expire, FILE_MUTATION_IDLE_TIMEOUT);
    const commands = operations.map(({ type, body }) => connection.submitCommand([deviceUdid], type, body, batch.signal));
    const pending = commands.map(async ({ sent, reply }, index) => {
      try {
        const response = await reply;
        clearTimeout(idleTimer);
        idleTimer = setTimeout(expire, FILE_MUTATION_IDLE_TIMEOUT);
        if (response.error || response.errorCode) {
          throw new Error(localizeApiError(response, t, t('common.failed')).message);
        }
      } catch (error) {
        if (error instanceof DeviceDisconnectedError) {
          interruption = error.message;
        } else if (sent && (batch.signal.aborted || connection.getConnectionStatus() !== 'connected')) {
          interruption = t('websocket.operation_unconfirmed');
        } else if (!disposed && wsService === connection) {
          const { body } = operations[index];
          const path = 'path' in body ? body.path : body.to;
          toast.showError(`${path}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });
    void Promise.all(pending).then(() => {
      clearTimeout(idleTimer);
      if (interruption) {
        if (!disposed && wsService === connection) {
          toast.showError(interruption);
        }
        if (!batch.signal.aborted) return;
      }

      if (disposed || wsService !== connection || fileBrowserPath === null
        || !fileBrowserOpen() || fileBrowserDevice()?.udid !== deviceUdid) return;
      const directory = fileBrowserPath;
      if (!operations.some(({ body }, index) => {
        if (!commands[index].sent) return false;
        const paths = 'path' in body ? [body.path] : [body.from, body.to];
        return paths.some(path => {
          const normalized = '/' + path.replace(/^\/+|\/+$/g, '');
          // mkdir_p 会连同缺失的父目录一起创建，当前目录也可能新增一级条目。
          if ('path' in body && body.directory && normalized.startsWith(directory === '/' ? '/' : directory + '/')) return true;
          return (normalized.slice(0, normalized.lastIndexOf('/')) || '/') === directory;
        });
      })) return;

      if (fileMutationRefreshTimer === undefined) {
        const request = fileListRequest;
        fileMutationRefreshTimer = setTimeout(() => {
          fileMutationRefreshTimer = undefined;
          if (!disposed && wsService === connection && connection.getDeviceConnectionId(deviceUdid) === deviceConnection
            && request === fileListRequest && fileBrowserOpen() && fileBrowserDevice()?.udid === deviceUdid) {
            void handleListFiles(deviceUdid, directory, true);
          }
        }, 50);
      }
    });
    return commands.map(({ sent }) => sent);
  };

  const handleUploadSingleFile = async (deviceUdid: string, path: string, file: File, openedOn?: symbol) => {
    const connection = wsService;
    if (!connection || connection.getConnectionStatus() !== 'connected') throw new Error(t('websocket.not_connected'));
    const target = openedOn ?? connection.getDeviceConnectionId(deviceUdid);
    if (!target) throw new Error(t('error.device.offline'));
    const base64Data = await fileToBase64(file);
    if (disposed || wsService !== connection || connection.getConnectionStatus() !== 'connected') {
      throw new Error(t('websocket.not_connected'));
    }
    const current = connection.getDeviceConnectionId(deviceUdid);
    if (!current) throw new Error(t('error.device.offline'));
    if (current !== target) throw new Error(t('files.connection_changed'));
    await connection.putFileAsync(deviceUdid, path, base64Data);
  };

  const handleReadFile = async (deviceUdid: string, path: string) => {
    const connection = wsService;
    if (!connection || connection.getConnectionStatus() !== 'connected') throw new Error(t('websocket.not_connected'));
    const openedOn = connection.getDeviceConnectionId(deviceUdid);
    if (!openedOn) throw new Error(t('error.device.offline'));
    const encoded = await connection.getFileAsync(deviceUdid, path);
    let content = atob(encoded);
    try {
      content = decodeURIComponent(escape(content));
    } catch {
      // 无法按 UTF-8 解码时，编辑器沿用读到的原始字节。
    }
    return { content, save: (file: File) => handleUploadSingleFile(deviceUdid, path, file, openedOn) };
  };

  // Large file upload handler (for files > 128KB)
  const handleUploadLargeFile = async (deviceUdid: string, path: string, file: File) => {
    debugLog('transfer', `📤 Large file upload: ${file.name} (${file.size} bytes) to device ${deviceUdid}`);
    
    const result = await fileTransferService.uploadFileToDevice(
      deviceUdid,
      file,
      path
    );
    
    if (result.success) {
      debugLog('transfer', `✅ Large file upload initiated: token=${result.token}`);
    } else {
      console.error(`❌ Large file upload failed: ${result.error}`);
    }
  };

  const handleSelectScript = (deviceUdid: string, scriptName: string) => {
    if (wsService) {
      wsService.selectScript([deviceUdid], scriptName);
    }
  };

  const handleDownloadLargeFile = async (deviceUdid: string, path: string, fileName: string) => {
    const connection = wsService;
    if (!connection) return;
    const result = await fileTransferService.downloadFileFromDevice(deviceUdid, path, connection);
    if (disposed || wsService !== connection) return;
    if (!result.success || !result.blob) {
      toast.showError(result.error || t('transfer.pull_failed'));
      return;
    }
    const blobUrl = URL.createObjectURL(result.blob);
    const link = document.createElement('a');
    try {
      link.href = blobUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
    } finally {
      link.remove();
      URL.revokeObjectURL(blobUrl);
    }
  };

  // Pull file from device to cloud handler
  const handlePullFileFromDevice = async (
    deviceUdid: string, 
    sourcePath: string, 
    category: 'scripts' | 'files' | 'reports', 
    targetPath: string
  ): Promise<{success: boolean; error?: string}> => {
    debugLog('transfer', `📥 Pull file from device: ${sourcePath} -> ${category}/${targetPath}`);
    
    try {
      const result = await fileTransferService.pullFromDevice(
        deviceUdid,
        sourcePath,
        category,
        targetPath
      );
      
      if (result.success) {
        debugLog('transfer', `✅ Pull file initiated: token=${result.token}`);
        return { success: true };
      } else {
        console.error(`❌ Pull file failed: ${result.error}`);
        return { success: false, error: result.error };
      }
    } catch (err) {
      const errorMessage = (err as Error).message || t('common.unknown_error');
      console.error(`❌ Pull file error:`, err);
      return { success: false, error: errorMessage };
    }
  };

  const fetchServerVersion = async (host: string, port: string) => {
    try {
      const baseUrl = authService.getHttpBaseUrl(host, port);
      const response = await fetch(`${baseUrl}/api/config?format=json`, {
        headers: { 'Accept-Language': locale() },
      });
      if (!response.ok) {
        return;
      }

      const config = await response.json();
      if (!config.version) {
        return;
      }

      const cachedVersion = localStorage.getItem(VERSION_CACHE_KEY);

      // If cached version exists and differs from server version, trigger refresh
      if (cachedVersion && cachedVersion !== config.version) {
        toast.showWarning(t('app.update.detected_version', { version: config.version }), 3000);

        // Clear cached version and refresh after 3 seconds
        setTimeout(() => {
          localStorage.removeItem(VERSION_CACHE_KEY);
          window.location.reload();
        }, 3000);
      } else {
        // Cache the current version
        localStorage.setItem(VERSION_CACHE_KEY, config.version);
      }

      setServerVersion(config.version);
    } catch (e) {
      // Ignore network errors
    }
  };

  // Load groups and group settings once authenticated.
  createEffect(() => {
    if (!isAuthenticated()) {
      setUpdateStatus(null);
      setUpdatePanelOpen(false);
      stopUpdateReconnectPolling();
      stopUpdateStatusPolling();
      return;
    }
    groupStore.loadGroups();
    groupStore.loadGroupSettings();
  });

  // Fetch server version when login target is ready.
  createEffect(() => {
    if (!isAuthenticated()) {
      return;
    }
    const host = serverHost().trim();
    const port = serverPort().trim();
    if (!host || !port) {
      return;
    }
    fetchServerVersion(host, port);
    loadUpdateStatus(true);
  });

  createEffect(() => {
    const shouldPoll = isAuthenticated() && updatePanelOpen();
    if (!shouldPoll) {
      stopUpdateStatusPolling();
      return;
    }
    if (updateStatusPollTimer) {
      return;
    }
    void pollUpdateStatusOnce();
    updateStatusPollTimer = setInterval(() => {
      void pollUpdateStatusOnce();
    }, 1000);
  });

  createEffect(() => {
    if (updatePanelOpen()) {
      requestAnimationFrame(positionUpdatePanel);
    }
  });

  // Handle adding selected devices to a group
  const handleAddDevicesToGroup = async (groupId: string): Promise<boolean> => {
    const deviceIds = selectedDevices().map(d => d.udid);
    if (deviceIds.length === 0) return false;
    return await groupStore.addDevicesToGroup(groupId, deviceIds);
  };

  const handleRemoveDevicesFromGroup = async (groupId: string, deviceIds: string[]): Promise<boolean> => {
    if (deviceIds.length === 0) return false;

    const pendingSelection = deviceSelectionCoordinator.beginGroupRemoval();
    try {
      const success = await groupStore.removeDevicesFromGroup(groupId, deviceIds);
      if (!success) return false;

      const removedDeviceIds = new Set(deviceIds);
      const selectedByCurrentGroups = groupStore.getDevicesForCheckedGroups(
        devices().map((device) => device.udid),
      );
      const currentSelection = selectedDevices();
      const nextSelection = currentSelection.filter((device) => {
        if (!removedDeviceIds.has(device.udid)) return true;
        if (deviceSelectionCoordinator.shouldPreserveManualSelection(pendingSelection, device.udid)) return true;
        return selectedByCurrentGroups.has(device.udid);
      });

      if (nextSelection.length !== currentSelection.length) {
        applyDeviceSelection(nextSelection);
      }
      return true;
    } finally {
      deviceSelectionCoordinator.finishGroupRemoval(pendingSelection);
    }
  };

  // Handle navigation from bind page to login
  const handleNavigateToLogin = () => {
    setIsBindPage(false);
    window.history.pushState({}, '', '/');
  };

  return (
    <div class={styles.App}>
      {isBindPage() ? (
        <AsyncBoundary>
          <BindPage onNavigateToLogin={handleNavigateToLogin} />
        </AsyncBoundary>
      ) : !isAuthenticated() ? (
        <LoginForm 
          onLogin={handleLogin}
          isConnecting={isConnecting()}
          error={loginErrorCode() ? t(loginErrorCode()) : loginError()}
          showTimeHint={showLoginTimeHint()}
        />
      ) : (
        <div class={styles.appContainer}>
          <header class={styles.appHeader}>
            <div class={styles.headerLeft}>
              <button 
                class={styles.mobileMenuToggle} 
                onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen())}
                title={t('app.mobile_menu')}
                aria-label={t('app.mobile_menu')}
              >
                <div class={`${styles.hamburger} ${isMobileMenuOpen() ? styles.open : ''}`}>
                  <span></span>
                  <span></span>
                  <span></span>
                </div>
              </button>
              <img src="/favicon-48.png" alt="" class={styles.logo} />
              <h1 class={styles.appTitle}>{t('app.title')}</h1>
              {serverVersion() && (
                <div class={styles.versionUpdateEntry}>
                  <button
                    ref={updateTriggerRef}
                    class={`${styles.versionBadge} ${styles.versionBadgeButton} ${updateStatus()?.state?.hasUpdate ? styles.versionBadgeHighlight : ''}`}
                    onClick={toggleUpdatePanel}
                    title={t('app.update.title')}
                    disabled={!isAuthenticated()}
                  >
                    {serverVersion()}
                  </button>
                  {updatePanelOpen() && (
                    <Portal>
                      <div
                        ref={updatePanelRef}
                        class={styles.updatePanel}
                        style={{
                          left: `${updatePanelPosition().left}px`,
                          top: `${updatePanelPosition().top}px`
                        }}
                      >
                        <div class={styles.updatePanelTitle}>{t('app.update.title')}</div>
                        <div class={styles.updateMeta}>
                          <div class={styles.updateMetaItem}>
                            <span>{t('app.update.current_version')}</span>
                            <code class={styles.updateValue}>{updateStatus()?.currentVersion || serverVersion() || '-'}</code>
                          </div>
                          <div class={styles.updateMetaItem}>
                            <span>{t('app.update.latest_version')}</span>
                            <code class={styles.updateValue}>{updateStatus()?.state?.latestVersion || '-'}</code>
                          </div>
                          <div class={styles.updateMetaItem}>
                            <span>{t('app.update.status')}</span>
                            <span class={styles.updateValue}>{formatUpdateStage(updateStatus()?.state?.stage)}</span>
                          </div>
                        </div>
                        {updateError().message && (
                          <div
                            class={styles.updateError}
                            title={updateError().detail}
                          >
                            {updateError().message}
                          </div>
                        )}
                        {isDownloadingUpdate() && (
                          <div class={styles.updateProgress}>
                            <div class={styles.updateProgressText}>{downloadProgressText()}</div>
                            <div class={styles.updateProgressTrack}>
                              <div
                                class={`${styles.updateProgressFill} ${hasDownloadTotal() ? '' : styles.updateProgressFillIndeterminate}`}
                                style={{ width: hasDownloadTotal() ? `${downloadProgressPercent()}%` : '35%' }}
                              />
                            </div>
                          </div>
                        )}
                        {updateStatus()?.config?.enabled === false && (
                          <div class={styles.updateError}>{t('app.server_disabled_update')}</div>
                        )}
                        <div class={styles.updateActions}>
                          <button
                            class={styles.updateActionButton}
                            disabled={!!updateBusyAction() || !isAuthenticated()}
                            onClick={handleCheckUpdate}
                          >
                            {updateBusyAction() === 'check' ? t('app.update.checking') : t('app.update.check')}
                          </button>
                          <button
                            class={`${styles.updateActionButton} ${isUpdateMainDanger() ? styles.updateActionDanger : ''}`}
                            disabled={updateMainButtonDisabled()}
                            onClick={handleUpdateMainAction}
                          >
                            {updateMainButtonLabel()}
                          </button>
                        </div>
                      </div>
                    </Portal>
                  )}
                </div>
              )}
            </div>
            <div class={styles.headerRight}>
              <button class={`${styles.versionBadge} ${styles.versionBadgeButton}`} onClick={() => setMCPOpen(true)} title={t('mcp.title')}>MCP</button>
              <Show when={mcpOpen()}>
                <AsyncBoundary modal visible onClose={() => setMCPOpen(false)}>
                  <MCPAccessModal endpoint={authService.getHttpBaseUrl(serverHost(), serverPort()) + '/mcp'} onClose={() => setMCPOpen(false)} />
                </AsyncBoundary>
              </Show>
              <div class={styles.serverInfo}>
                <span class={styles.serverIp}>{serverHost()}</span>
              </div>
              <button
                onClick={cycleTheme}
                class={styles.themeToggle}
                title={themeMode() === 'system' ? t('ui.theme_system') : themeMode() === 'light' ? t('ui.theme_light') : t('ui.theme_dark')}
                aria-label={t('ui.theme_toggle')}
              >
                {themeMode() === 'system' ? <IconDesktop size={18} /> : themeMode() === 'light' ? <IconSun size={18} /> : <IconMoon size={18} />}
              </button>
              <LanguageSelect compact />
            </div>
          </header>
          <main class={`${styles.appMain} ${isMobileMenuOpen() ? styles.sidebarOpen : ''}`}>
            <AsyncBoundary>
              <DeviceList
                devices={filteredDevices()}
                onDeviceSelect={handleDeviceSelect}
                selectedDevices={selectedDevices}
                onRefresh={handleRefreshDevices}
                onStartScript={handleStartScript}
                onStopScript={handleStopScript}
                onRespringDevices={handleRespringDevices}
                onUploadFiles={handleUploadFiles}
                onOpenFileBrowser={handleOpenFileBrowser}
                webSocketService={wsService}
                isLoading={isLoadingDevices()}
                serverHost={serverHost()}
                serverPort={serverPort()}
                getGroupedDevicesForLaunch={groupStore.getGroupedDevicesForLaunch}
                onOpenAddToGroupModal={() => setShowAddToGroupModal(true)}
                currentGroup={currentGroup()}
                onRemoveDevicesFromGroup={handleRemoveDevicesFromGroup}
                isMobileMenuOpen={isMobileMenuOpen()}
                onCloseMobileMenu={() => setIsMobileMenuOpen(false)}
                sidebar={
                  <GroupList
                    groupStore={groupStore}
                    deviceCount={devices().length}
                    allDevices={devices()}
                    onOpenNewGroupModal={() => setShowNewGroupModal(true)}
                    onDeviceSelectionChange={handleGroupDeviceSelectionChange}
                  />
                }
              />
            </AsyncBoundary>
          </main>
        </div>
      )}
      
      {/* Modals */}
      <NewGroupModal
        open={showNewGroupModal()}
        onClose={() => setShowNewGroupModal(false)}
        onCreateGroup={groupStore.createGroup}
      />
      
      <AddToGroupModal
        open={showAddToGroupModal()}
        onClose={() => setShowAddToGroupModal(false)}
        groups={groupStore.groups()}
        selectedDeviceCount={selectedDevices().length}
        onAddToGroup={handleAddDevicesToGroup}
      />
      
      <Show when={fileBrowserActivated()}>
        <AsyncBoundary modal visible={fileBrowserOpen()} onClose={handleCloseFileBrowser}>
          <DeviceFileBrowser
            deviceUdid={fileBrowserDevice()?.udid || ''}
            deviceName={fileBrowserDevice()?.name || ''}
            deviceConnection={fileBrowserConnection()}
            serverConnected={serverConnected()}
            isOpen={fileBrowserOpen()}
            onClose={handleCloseFileBrowser}
            onListFiles={handleListFiles}
            onListFilesAsync={handleListFilesAsync}
            onCreateFile={async (deviceUdid, directory, name, openedOn) => {
              if (!wsService) throw new Error(t('websocket.not_connected'));
              return wsService.createEmptyFileAsync(deviceUdid, directory, name, openedOn);
            }}
            onUploadFile={handleUploadSingleFile}
            onUploadLargeFile={handleUploadLargeFile}
            onDownloadFile={handleDownloadFile}
            onDownloadLargeFile={handleDownloadLargeFile}
            onMutateFiles={handleFileMutations}
            onReadFile={handleReadFile}
            onSelectScript={handleSelectScript}
            selectedScript={fileBrowserSelectedScript()}
            files={fileList()}
            isLoading={fileListStatus().loading}
            listError={fileListError()}
            onPullFileFromDevice={handlePullFileFromDevice}
          />
        </AsyncBoundary>
      </Show>
    </div>
  );
};

export default App;
