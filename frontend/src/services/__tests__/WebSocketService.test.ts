import '../../i18n/__tests__/preloadLocales';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  WebSocketService,
  DeviceDisconnectedError,
  supportsGlobalHardwareKeyboard,
  type Device,
} from '../WebSocketService';
import { translate } from '../../i18n';
import { resolveDeviceSystemMessage } from '../../utils/deviceMessage';

function setWindow(): void {
  Object.defineProperty(globalThis, 'window', {
    value: globalThis,
    configurable: true,
  });
}

function seedDevices(service: WebSocketService, devices: Device[]): void {
  const target = service as any;
  target.devices = devices;
  target.deviceIndexByUdid = new Map(devices.map((device, index) => [device.udid, index]));
}

function collectUpdates(service: WebSocketService): Device[][] {
  const updates: Device[][] = [];
  service.onDeviceUpdate((devices) => {
    updates.push(devices);
  });
  return updates;
}

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  close(code = 1000, reason = '') {
    if (this.readyState === FakeWebSocket.CLOSED) {
      return;
    }

    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  send(message: string) {
    this.sent.push(message);
  }
}

describe('WebSocketService script message updates', () => {
  beforeAll(() => {
    setWindow();
    Object.defineProperty(globalThis, 'WebSocket', {
      value: FakeWebSocket,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: vi.fn(),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      },
      configurable: true,
    });
  });

  afterAll(() => {
    delete (globalThis as any).window;
    delete (globalThis as any).WebSocket;
    delete (globalThis as any).localStorage;
  });

  afterEach(() => {
    FakeWebSocket.instances = [];
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('script/run 只更新 system 状态，不替换已有 script 引用', () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980');
    const script = { select: 'a.lua', running: false };
    const device: Device = {
      udid: 'device-1',
      script,
      system: { running: false, paused: true },
    };
    seedDevices(service, [device]);
    const updates = collectUpdates(service);

    (service as any).handleMessage({
      type: 'script/run',
      udid: 'device-1',
      body: { name: 'a.lua' },
    });

    vi.runAllTimers();

    const nextDevice = (service as any).devices[0] as Device;
    expect(nextDevice.system?.running).toBe(true);
    expect(nextDevice.system?.paused).toBe(false);
    expect(nextDevice.script).toBe(script);
    expect(updates).toHaveLength(1);
    expect(updates[0][0].script).toBe(script);
  });

  it('script/stop 在缺少 script 时仍会补空对象并更新状态', () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980');
    const device: Device = {
      udid: 'device-2',
      system: { running: true, paused: true },
    };
    seedDevices(service, [device]);
    const updates = collectUpdates(service);

    (service as any).handleMessage({
      type: 'script/stop',
      udid: 'device-2',
    });

    vi.runAllTimers();

    const nextDevice = (service as any).devices[0] as Device;
    expect(nextDevice.system?.running).toBe(false);
    expect(nextDevice.system?.paused).toBe(false);
    expect(nextDevice.script).toEqual({});
    expect(updates).toHaveLength(1);
    expect(updates[0][0].script).toEqual({});
  });

  it('script/selected/put 仅同步 tempOldSelect 时保留 script 引用', () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980');
    const script = { select: 'keep.lua', running: false };
    const device: Device = {
      udid: 'device-3',
      script,
      tempOldSelect: '',
      system: { running: false, paused: false },
    };
    seedDevices(service, [device]);
    const updates = collectUpdates(service);

    (service as any).handleMessage({
      type: 'script/selected/put',
      udid: 'device-3',
      body: { name: 'keep.lua' },
    });

    vi.runAllTimers();

    const nextDevice = (service as any).devices[0] as Device;
    expect(nextDevice.tempOldSelect).toBe('keep.lua');
    expect(nextDevice.script).toBe(script);
    expect(updates).toHaveLength(1);
    expect(updates[0][0].script).toBe(script);
  });

  it('script/selected/put 在脚本变化时更新 select 并替换 script 引用', () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980');
    const script = { select: 'old.lua', running: false };
    const device: Device = {
      udid: 'device-4',
      script,
      tempOldSelect: 'old.lua',
      system: { running: false, paused: false },
    };
    seedDevices(service, [device]);
    const updates = collectUpdates(service);

    (service as any).handleMessage({
      type: 'script/selected/put',
      udid: 'device-4',
      body: { name: 'new.lua' },
    });

    vi.runAllTimers();

    const nextDevice = (service as any).devices[0] as Device;
    expect(nextDevice.tempOldSelect).toBe('new.lua');
    expect(nextDevice.script?.select).toBe('new.lua');
    expect(nextDevice.script).not.toBe(script);
    expect(nextDevice.script?.running).toBe(false);
    expect(updates).toHaveLength(1);
    expect(updates[0][0].script?.select).toBe('new.lua');
  });

  it('设备语义消息只接收一次也能随界面语言重新翻译', () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980');
    seedDevices(service, [{ udid: 'device-message', system: {} }]);

    (service as any).handleMessage({
      type: 'device/message',
      body: {
        udid: 'device-message',
        message: '上传脚本（3 个小文件，2 个大文件）',
        messageCode: 'device.script.upload_summary',
        messageParams: { small: 3, large: 2 },
      },
    });
    vi.runAllTimers();

    const device = (service as any).devices[0] as Device;
    expect(device.system).toMatchObject({
      messageCode: 'device.script.upload_summary',
      messageParams: { small: 3, large: 2 },
    });
    expect(resolveDeviceSystemMessage(device.system, (key, vars) => translate('zh-CN', key, vars)))
      .toBe('上传脚本（3 个小文件，2 个大文件）');
    expect(resolveDeviceSystemMessage(device.system, (key, vars) => translate('en-US', key, vars)))
      .toBe('Upload script (3 small files, 2 large files)');
  });

  it('传输进度保存消息键和参数，不预先翻译', () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980');
    seedDevices(service, [{ udid: 'device-transfer', system: { message: 'old' } }]);

    (service as any).handleMessage({
      type: 'transfer/progress',
      body: { deviceSN: 'device-transfer', percent: 42.4 },
    });
    vi.runAllTimers();

    expect((service as any).devices[0].system).toEqual({
      messageCode: 'websocket.transfer_progress',
      messageParams: { percent: '42' },
    });
  });

  it('认证成功后清理认证超时定时器', () => {
    vi.useFakeTimers();

    const authResults: Array<{ success: boolean; error?: string }> = [];
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.onAuthResult((success, error) => {
      authResults.push({ success, error });
    });

    service.connect();
    FakeWebSocket.instances[0].open();

    expect(vi.getTimerCount()).toBe(1);

    (service as any).handleMessage({
      type: 'control/devices',
      body: {},
    });

    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);

    expect(authResults).toEqual([{ success: true, error: undefined }]);
  });

  it('认证期间断开连接会清理认证超时定时器', () => {
    vi.useFakeTimers();

    const authResults: Array<{ success: boolean; error?: string }> = [];
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.onAuthResult((success, error) => {
      authResults.push({ success, error });
    });

    service.connect();
    FakeWebSocket.instances[0].open();
    service.disconnect();

    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);

    expect(authResults).toEqual([]);
  });

  it('认证失败会返回结构化失败类型和稳定错误码', () => {
    vi.useFakeTimers();

    const authResults: Array<{
      success: boolean;
      error?: string;
      failure?: { kind: string; code: string };
    }> = [];
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.onAuthResult((success, error, failure) => {
      authResults.push({ success, error, failure });
    });

    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.close(1006, 'rejected');

    expect(authResults).toEqual([{
      success: false,
      error: 'Authentication failed. Log in again.',
      failure: {
        kind: 'authentication',
        code: 'websocket.auth_failed_login_again',
      },
    }]);
  });

  it('WebSocket 断线时立即 reject pending request', async () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();

    (service as any).handleMessage({
      type: 'control/devices',
      body: {},
    });

    const request = service.sendCommandAsync(['device-1'], 'file/list', { path: '/' }, 10000);
    expect((service as any).pendingRequestsById.size).toBe(1);

    (service as any).shouldReconnect = false;
    socket.close(1006, 'lost');

    await expect(request).rejects.toThrow('WebSocket disconnected');
    expect((service as any).pendingRequestsById.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('文件请求只接受匹配请求 ID、类型和设备的回包', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.onmessage?.({ data: JSON.stringify({ type: 'control/devices', body: {} }) });
    const pending = service.listFilesAsync('device-a', '/res');
    const request = JSON.parse(socket.sent.at(-1)!);
    const requestId = request.body.requestId;
    for (const message of [
      { type: 'file/list', requestId, udid: 'device-b', body: [] },
      { type: 'file/get', requestId, udid: 'device-a', body: 'wrong type' },
      { type: 'file/list', udid: 'device-a', body: [] },
    ]) socket.onmessage?.({ data: JSON.stringify(message) });
    expect((service as any).pendingRequestsById.size).toBe(1);
    socket.onmessage?.({ data: JSON.stringify({ type: 'file/list', requestId, udid: 'device-a', body: [
      { name: 'folder', type: 'dir', modification: 123, dev: 1, ino: 42 }, { name: 'payload', type: 'file', size: 24 },
    ] }) });
    await expect(pending).resolves.toEqual([
      { name: 'folder', type: 'directory', modification: 123, dev: 1, ino: 42 }, { name: 'payload', type: 'file', size: 24 },
    ]);
    expect((service as any).pendingRequestsById.size).toBe(0);
    service.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('设备离线立即结束该设备的请求，不影响其它设备或等待超时计时器', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.onmessage?.({ data: JSON.stringify({ type: 'control/devices', body: {
      'device-a': {}, 'device-b': {},
    } }) });
    const copying = service.sendCommandAsync(['device-a'], 'file/copy', { from: '/a', to: '/b' }, 300_000);
    const rejected = expect(copying).rejects.toBeInstanceOf(DeviceDisconnectedError);
    const listing = service.listFilesAsync('device-b', '/res');
    const listRequest = JSON.parse(socket.sent.at(-1)!);
    socket.onmessage?.({ data: JSON.stringify({ type: 'device/disconnect', body: 'device-a' }) });
    await rejected;
    expect(service.getConnectionStatus()).toBe('connected');
    expect((service as any).pendingRequestsById.size).toBe(1);
    socket.onmessage?.({ data: JSON.stringify({ type: 'file/list', requestId: listRequest.body.requestId, udid: 'device-b', body: [] }) });
    await expect(listing).resolves.toEqual([]);
    await vi.advanceTimersByTimeAsync(50);
    expect((service as any).pendingRequestsById.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    service.disconnect();
  });

  it('多设备请求的一个目标离线后，仍接受其它目标的回复', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.onmessage?.({ data: JSON.stringify({ type: 'control/devices', body: {} }) });
    const request = service.sendCommandAsync(['device-a', 'device-b'], 'file/list', { path: '/res' });
    const sent = JSON.parse(socket.sent.at(-1)!);
    socket.onmessage?.({ data: JSON.stringify({ type: 'device/disconnect', body: 'device-a' }) });
    expect((service as any).pendingRequestsById.size).toBe(1);
    const reply = { type: 'file/list', requestId: sent.body.requestId, udid: 'device-b', body: [] };
    socket.onmessage?.({ data: JSON.stringify(reply) });
    await expect(request).resolves.toEqual(reply);
    service.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('同一设备换连接时只结束旧请求，迟到的旧连接通知不影响新操作', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    const receive = (message: object) => socket.onmessage?.({ data: JSON.stringify(message) });
    receive({ type: 'control/devices', body: { phone: { deviceSession: 1 } } });
    const old = service.listFilesAsync('phone', '/res');
    const interrupted = expect(old).rejects.toBeInstanceOf(DeviceDisconnectedError);
    expect(JSON.parse(socket.sent.at(-1)!).body.deviceSessions).toEqual({ phone: 1 });
    receive({ type: 'app/state', body: { system: { udid: 'phone' }, deviceSession: 2 } });
    await interrupted;

    const next = service.listFilesAsync('phone', '/res');
    const { requestId, deviceSessions } = JSON.parse(socket.sent.at(-1)!).body;
    expect(deviceSessions).toEqual({ phone: 2 });
    receive({ type: 'device/disconnect', body: 'phone', deviceSession: 1 });
    expect(service.isDeviceOnline('phone')).toBe(true);
    receive({ type: 'file/list', udid: 'phone', requestId, body: [] });
    await expect(next).resolves.toEqual([]);

    const stale = service.listFilesAsync('phone', '/res');
    const refused = expect(stale).rejects.toBeInstanceOf(DeviceDisconnectedError);
    receive({ type: 'device/request-ended', body: 'phone', deviceSession: 2, requestId: JSON.parse(socket.sent.at(-1)!).body.requestId });
    await refused;
    service.disconnect();
  });

  it('登录快照合并本次先到的设备变更，后续操作使用最新连接', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    const receive = (message: object) => socket.onmessage?.({ data: JSON.stringify(message) });
    receive({ type: 'app/state', body: { system: { udid: 'phone' }, deviceSession: 42 } });
    receive({ type: 'device/disconnect', body: 'other', deviceSession: 40 });
    receive({ type: 'control/devices', serverInstance: 'server-a', body: { phone: { deviceSession: 41 }, other: { deviceSession: 40 } } });
    expect(service.isDeviceOnline('other')).toBe(false);
    const list = service.listFilesAsync('phone', '/res');
    const { requestId, deviceSessions } = JSON.parse(socket.sent.at(-1)!).body;
    expect(deviceSessions).toEqual({ phone: 42 });
    receive({ type: 'file/list', udid: 'phone', requestId, body: [] });
    await expect(list).resolves.toEqual([]);

    const openedOn = service.getDeviceConnectionId('phone');
    for (const serverInstance of ['server-a', 'server-b']) {
      FakeWebSocket.instances.at(-1)!.close(1006, 'lost');
      await vi.advanceTimersByTimeAsync(3000);
      const next = FakeWebSocket.instances.at(-1)!;
      next.open();
      next.onmessage?.({ data: JSON.stringify({ type: 'control/devices', serverInstance, body: { phone: { deviceSession: 42 } } }) });
      expect(service.isDeviceOnline('phone')).toBe(true);
      expect(service.getDeviceConnectionId('phone') === openedOn).toBe(serverInstance === 'server-a');
    }
    service.disconnect();
  });

  it('文件列表错误和无效回包不会被当作空目录，空文件内容仍有效', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.onmessage?.({ data: JSON.stringify({ type: 'control/devices', body: { 'device-a': { cloudControl: { protocolVersion: 2 } } } }) });
    for (const reply of [
      { error: 'permission denied' }, { body: {} }, { body: [{ size: 123 }] },
    ]) {
      const pending = service.listFilesAsync('device-a', '/res');
      const request = JSON.parse(socket.sent.at(-1)!);
      socket.onmessage?.({ data: JSON.stringify({ type: 'file/list', requestId: request.body.requestId, udid: 'device-a', ...reply }) });
      await expect(pending).rejects.toThrow('error' in reply ? 'permission denied' : 'The device returned invalid file data');
    }
    const empty = service.getFileAsync('device-a', '/res/empty');
    const request = JSON.parse(socket.sent.at(-1)!);
    socket.onmessage?.({ data: JSON.stringify({ type: 'file/get', requestId: request.body.requestId, udid: 'device-a', body: '' }) });
    await expect(empty).resolves.toBe('');
    service.disconnect();
  });

  it('早期设备的空目录可以创建第一个文件，NFC 只用于重名判断', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    const receive = (message: object) => socket.onmessage?.({ data: JSON.stringify(message) });
    receive({ type: 'control/devices', body: { phone: { app: { license: 'X.X.T.' } } } });
    const connection = service.getDeviceConnectionId('phone');
    const reply = (type: string, body: unknown, error?: string) => {
      const command = JSON.parse(socket.sent.at(-1)!).body;
      expect(command.type).toBe(type);
      receive({ type, udid: 'phone', requestId: command.requestId, body, error });
    };
    const name = 'cafe\u0301.txt';
    const first = service.createEmptyFileAsync('phone', '/res', name, connection);
    reply('file/list', {});
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(socket.sent.at(-1)!).body.body).toEqual({ path: '/res/' + name, data: '' });
    reply('file/put', { path: '/res/' + name });
    await expect(first).resolves.toBe(true);

    const duplicate = service.createEmptyFileAsync('phone', '/res', name, connection);
    reply('file/list', [{ type: 'file', name }]);
    await expect(duplicate).resolves.toBe(false);
    const similar = service.createEmptyFileAsync('phone', '/res', 'café.txt', connection);
    reply('file/list', [{ type: 'file', name }]);
    await expect(similar).rejects.toThrow(translate('en-US', 'files.similar_name', { name }));
    const denied = service.createEmptyFileAsync('phone', '/res', 'other.txt', connection);
    reply('file/list', {}, 'permission denied');
    await expect(denied).rejects.toThrow('permission denied');
    expect(socket.sent.filter(message => JSON.parse(message).body?.type === 'file/put')).toHaveLength(1);
    service.disconnect();
  });

  it('支持排他创建的设备只收一条创建命令，重名或异常回执不会触发覆盖写入', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    const receive = (msg: object) => socket.onmessage?.({ data: JSON.stringify(msg) });
    receive({ type: 'control/devices', body: { phone: { deviceSession: 17, cloudControl: { features: { exclusiveFileCreate: true } } } } });
    const connection = service.getDeviceConnectionId('phone');
    for (const [name, created] of [['café.txt', false], ['cafe\u0301.txt', true], ['notes.txt', undefined]] as const) {
      const count = socket.sent.length;
      const result = service.createEmptyFileAsync('phone', '/res', name, connection);
      const command = JSON.parse(socket.sent.at(-1)!).body;
      expect(command.type).toBe('file/put');
      expect(command.body).toEqual({ path: '/res/' + name, createOnly: true });
      receive({ type: 'file/put', udid: 'phone', requestId: command.requestId, body: { created } });
      if (created === undefined) await expect(result).rejects.toThrow();
      else await expect(result).resolves.toBe(created);
      expect(socket.sent).toHaveLength(count + 1);
    }
    service.disconnect();
  });

  it('旧设备列出目录后换连接，不会在新连接上补发空文件', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    const receive = (msg: object) => socket.onmessage?.({ data: JSON.stringify(msg) });
    receive({ type: 'control/devices', body: { phone: { deviceSession: 41 } } });
    const create = service.createEmptyFileAsync('phone', '/res', 'notes.txt', service.getDeviceConnectionId('phone'));
    const check = JSON.parse(socket.sent.at(-1)!).body;
    expect(check.type).toBe('file/list');
    receive({ type: 'file/list', udid: 'phone', requestId: check.requestId, body: [] });
    receive({ type: 'app/state', body: { system: { udid: 'phone' }, deviceSession: 42 } });
    await expect(create).rejects.toThrow(translate('en-US', 'files.target_changed'));
    expect(socket.sent.some(message => JSON.parse(message).body?.type === 'file/put')).toBe(false);
    service.disconnect();
  });

  it('写文件等待对应设备回执，并把已处理标记交给消息监听者', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.onmessage?.({ data: JSON.stringify({ type: 'control/devices', body: {} }) });
    const messages = vi.fn();
    service.onMessage(messages);
    const saved = service.putFileAsync('device-a', '/res/empty.lua', '');
    const request = JSON.parse(socket.sent.at(-1)!);
    expect(request.body.body).toEqual({ path: '/res/empty.lua', data: '' });
    const foreign = { type: 'file/put', requestId: request.body.requestId, udid: 'device-b', body: { path: '/res/empty.lua' } };
    socket.onmessage?.({ data: JSON.stringify(foreign) });
    expect(messages).toHaveBeenLastCalledWith(foreign, false);
    expect((service as any).pendingRequestsById.size).toBe(1);
    const accepted = { ...foreign, udid: 'device-a' };
    socket.onmessage?.({ data: JSON.stringify(accepted) });
    await expect(saved).resolves.toBeUndefined();
    expect(messages).toHaveBeenLastCalledWith(accepted, true);
    expect((service as any).pendingRequestsById.size).toBe(0);
    service.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('写文件被拒绝或超时会失败并释放等待回执的状态', async () => {
    vi.useFakeTimers();
    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.onmessage?.({ data: JSON.stringify({ type: 'control/devices', body: {} }) });
    const rejected = service.putFileAsync('device-a', '/res/file.lua', 'ZGF0YQ==');
    const rejection = expect(rejected).rejects.toThrow('This file is being transferred');
    const request = JSON.parse(socket.sent.at(-1)!);
    socket.onmessage?.({ data: JSON.stringify({ type: 'file/put', requestId: request.body.requestId, udid: 'device-a',
      error: 'file transfer already in progress', errorCode: 'error.transfer.file_busy' }) });
    await rejection;
    expect((service as any).pendingRequestsById.size).toBe(0);
    const pending = service.putFileAsync('device-a', '/res/file.lua', 'ZGF0YQ==');
    const expired = expect(pending).rejects.toThrow('file/put');
    await vi.advanceTimersByTimeAsync(10000);
    await expired;
    expect((service as any).pendingRequestsById.size).toBe(0);
    service.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('触控命令按 finger 附加单调递增 touchTs', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-28T00:00:00.000Z'));

    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.sent = [];

    await service.touchDown('device-1', 10, 20, 1);
    await service.touchMove('device-1', 11, 21, 1);

    const first = JSON.parse(socket.sent[0]);
    const second = JSON.parse(socket.sent[1]);
    const firstBody = first.body.body;
    const secondBody = second.body.body;

    expect(firstBody).toMatchObject({ x: 10, y: 20, finger: 1 });
    expect(secondBody).toMatchObject({ x: 11, y: 21, finger: 1 });
    expect(firstBody.touchTs).toBe(Date.now());
    expect(secondBody.touchTs).toBe(Date.now() + 1);
  });

  it('硬件键盘命令只发送 action 和 owner', async () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980/api/ws', 'password');
    service.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.sent = [];

    await service.sendGlobalHardwareKeyboardCommand(['device-1'], 'connect', 'owner-1');

    const message = JSON.parse(socket.sent[0]);
    expect(message.body).toMatchObject({
      devices: ['device-1'],
      type: 'key/global-keyboard',
      body: {
        action: 'connect',
        owner: 'owner-1',
      },
    });
    expect(Object.keys(message.body.body).sort()).toEqual(['action', 'owner']);
  });

  it('设备未明确声明 capability 时视为不支持', () => {
    vi.useFakeTimers();
    expect(supportsGlobalHardwareKeyboard({ udid: 'old-device' })).toBe(false);
    expect(supportsGlobalHardwareKeyboard({
      udid: 'new-device',
      cloudControl: {
        protocolVersion: 2,
        features: {
          globalHardwareKeyboard: true,
        },
      },
    })).toBe(true);
  });

  it('更新设备名称时保留其他字段和未修改设备引用', () => {
    vi.useFakeTimers();

    const service = new WebSocketService('ws://127.0.0.1:46980');
    const system = { name: '旧名称', running: false, battery: 80 };
    const script = { select: 'keep.lua', running: false };
    const renamedDevice: Device = {
      udid: 'device-1',
      system,
      script,
      group: 'group-1',
    };
    const untouchedDevice: Device = {
      udid: 'device-2',
      system: { name: '保持名称' },
    };
    seedDevices(service, [renamedDevice, untouchedDevice]);
    const updates = collectUpdates(service);

    service.updateDeviceName('device-1', '新名称');
    vi.runAllTimers();

    const devices = service.getDevices();
    expect(devices[0]).not.toBe(renamedDevice);
    expect(devices[0].system).not.toBe(system);
    expect(devices[0].system).toEqual({
      name: '新名称',
      running: false,
      battery: 80,
    });
    expect(devices[0].script).toBe(script);
    expect(devices[0].group).toBe('group-1');
    expect(devices[1]).toBe(untouchedDevice);
    expect(updates).toHaveLength(1);
    expect(updates[0][0]).toBe(devices[0]);
    expect(updates[0][1]).toBe(untouchedDevice);
  });
});
