// @vitest-environment happy-dom
import '../../i18n/__tests__/preloadLocales';
import { createSignal, type Accessor } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../DialogContext';
import { ToastProvider } from '../ToastContext';
import { I18nProvider } from '../../i18n';
import type { Device } from '../../services/AuthService';
import type { WebSocketService } from '../../services/WebSocketService';
import DeviceList from '../DeviceList';
import { resolveDeviceSystemMessage } from '../../utils/deviceMessage';

vi.mock('../../utils/deviceMessage', async importOriginal => {
  const actual = await importOriginal<typeof import('../../utils/deviceMessage')>();
  return {
    ...actual,
    resolveDeviceSystemMessage: vi.fn(actual.resolveDeviceSystemMessage),
  };
});

vi.mock('../../services/httpAuth', () => ({
  authFetch: vi.fn(async () => ({ ok: true, json: async () => ({}) })),
}));

vi.mock('../../hooks/useScriptConfigManager', () => ({
  useScriptConfigManager: () => ({
    checkConfigurable: vi.fn(async () => false),
    ensureGlobalLaunchConfig: vi.fn(async () => true),
    ensureGroupLaunchConfig: vi.fn(async () => true),
    openGlobalConfig: vi.fn(),
    closeConfig: vi.fn(),
    submitConfig: vi.fn(),
    isOpen: () => false,
    configTitle: () => '',
    uiItems: () => [],
    initialValues: () => ({}),
    scriptInfo: () => null,
    submitLabel: () => '',
    validateOnOpen: () => false,
  }),
}));

vi.mock('../WebRTCControl', () => ({ default: () => null }));
vi.mock('../BatchRemoteControl', () => ({ default: () => null }));
vi.mock('../DeviceBindingModal', () => ({ default: () => null }));
vi.mock('../DictionaryModal', () => ({ default: () => null }));
vi.mock('../ScriptSelectionModal', () => ({ ScriptSelectionModal: () => null }));
vi.mock('../ScriptUploadModal', () => ({ ScriptUploadModal: () => null }));
vi.mock('../ServerFileBrowser', () => ({ default: () => null }));
vi.mock('../LogStreamModal', () => ({ default: () => null }));
vi.mock('../ScriptConfigModal', () => ({ default: () => null }));
vi.mock('../BatchRenameModal', () => ({ default: () => null }));
vi.mock('../../modals/domain/BrightnessModal', () => ({ default: () => null }));
vi.mock('../../modals/domain/VolumeModal', () => ({ default: () => null }));

function makeDevice(index: number, battery = 0.8): Device {
  const id = `udid-${String(index).padStart(4, '0')}`;
  return {
    udid: id,
    system: {
      name: `iPhone-${String(index).padStart(4, '0')}`,
      ip: `10.0.${Math.floor(index / 256)}.${index % 256}`,
      version: '16.7',
      battery,
      running: false,
      paused: false,
      message: `msg-${index}`,
      log: `log-${index}`,
    },
    app: { version: '1.3.8' },
    script: { running: false, paused: false, select: 'main.lua' },
  };
}

describe('DeviceList 细粒度更新与单 CSS 变量列宽', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const storage: Storage = {
      get length() { return store.size; },
      clear: () => store.clear(),
      getItem: k => store.get(k) ?? null,
      key: i => [...store.keys()][i] ?? null,
      removeItem: k => store.delete(k),
      setItem: (k, v) => store.set(k, String(v)),
    };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('单设备字段刷新时保持行 DOM 节点引用不变且不触发其他列与消息重算', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const initial = [makeDevice(1, 0.8), makeDevice(2, 0.6)];
    const [devices, setDevices] = createSignal(initial);
    const [selected, setSelected] = createSignal<Device[]>([]);
    const wsMock = {
      updateDeviceMessage: vi.fn(),
      updateDeviceName: vi.fn(),
      refreshDeviceStates: vi.fn(async () => {}),
      replaceScriptStartStates: vi.fn(),
      onLastLogUpdate: vi.fn(() => () => {}),
      onStatusChange: vi.fn(() => () => {}),
    } as unknown as WebSocketService;

    const dispose = render(() => (
      <I18nProvider defaultLocale="zh-CN">
        <ToastProvider>
          <DialogProvider>
            <DeviceList
              devices={devices()}
              onDeviceSelect={next => setSelected(next)}
              selectedDevices={selected as Accessor<Device[]>}
              onRefresh={() => {}}
              onStopScript={() => {}}
              onRespringDevices={() => {}}
              onOpenFileBrowser={() => {}}
              webSocketService={wsMock}
              isLoading={false}
              serverHost="127.0.0.1"
              serverPort="46980"
            />
          </DialogProvider>
        </ToastProvider>
      </I18nProvider>
    ), host);

    try {
      const table = host.querySelector('[class*="deviceTable"]') as HTMLElement;
      expect(table.style.getPropertyValue('--device-grid-cols')).toContain('px');

      const rowsBefore = [...host.querySelectorAll('[class*="tableRow"]')];
      expect(rowsBefore).toHaveLength(2);
      expect((rowsBefore[0] as HTMLElement).style.gridTemplateColumns).toBe('');

      vi.mocked(resolveDeviceSystemMessage).mockClear();

      // Simulate 50ms WS tick replacing Device object reference with updated battery only.
      setDevices([makeDevice(1, 0.55), initial[1]]);

      const rowsAfter = [...host.querySelectorAll('[class*="tableRow"]')];
      expect(rowsAfter).toHaveLength(2);
      expect(rowsAfter[0]).toBe(rowsBefore[0]);
      expect(rowsAfter[1]).toBe(rowsBefore[1]);
      expect(rowsAfter[0].textContent).toContain('55%');
      expect(resolveDeviceSystemMessage).not.toHaveBeenCalled();
    } finally {
      dispose();
      host.remove();
    }
  });

  it('保留全量 DOM 行以支持原生查找与零 JS 滚动，批量刷新单台设备仅更新变更行', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const allDevices = Array.from({ length: 200 }, (_, i) => makeDevice(i + 1));
    const [devices, setDevices] = createSignal(allDevices);
    const [selected, setSelected] = createSignal<Device[]>([]);
    const wsMock = {
      updateDeviceMessage: vi.fn(),
      updateDeviceName: vi.fn(),
      refreshDeviceStates: vi.fn(async () => {}),
      replaceScriptStartStates: vi.fn(),
      onLastLogUpdate: vi.fn(() => () => {}),
      onStatusChange: vi.fn(() => () => {}),
    } as unknown as WebSocketService;

    const dispose = render(() => (
      <I18nProvider defaultLocale="zh-CN">
        <ToastProvider>
          <DialogProvider>
            <DeviceList
              devices={devices()}
              onDeviceSelect={next => setSelected(next)}
              selectedDevices={selected as Accessor<Device[]>}
              onRefresh={() => {}}
              onStopScript={() => {}}
              onRespringDevices={() => {}}
              onOpenFileBrowser={() => {}}
              webSocketService={wsMock}
              isLoading={false}
              serverHost="127.0.0.1"
              serverPort="46980"
            />
          </DialogProvider>
        </ToastProvider>
      </I18nProvider>
    ), host);

    try {
      const rowsBefore = [...host.querySelectorAll('[class*="tableRow"]')];
      expect(rowsBefore).toHaveLength(200);
      expect(rowsBefore[0].textContent).toContain('iPhone-0001');
      expect(rowsBefore[199].textContent).toContain('iPhone-0200');

      const next = allDevices.slice();
      next[199] = makeDevice(200, 0.33);
      setDevices(next);

      const rowsAfter = [...host.querySelectorAll('[class*="tableRow"]')];
      expect(rowsAfter).toHaveLength(200);
      expect(rowsAfter[0]).toBe(rowsBefore[0]);
      expect(rowsAfter[199]).toBe(rowsBefore[199]);
      expect(rowsAfter[199].textContent).toContain('33%');
    } finally {
      dispose();
      host.remove();
    }
  });
});
