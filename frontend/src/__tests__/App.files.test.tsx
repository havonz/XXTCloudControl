// @vitest-environment happy-dom
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { DialogProvider } from '../components/DialogContext';
import { I18nProvider, translate } from '../i18n';
import { authFetch } from '../services/httpAuth';

const feedback = vi.hoisted(() => ({
  realDialogs: false,
  showError: vi.fn(), alert: vi.fn(async (_message: string) => {}),
  prompt: vi.fn(async () => ''), confirm: vi.fn(async () => false),
}));
vi.mock('../components/ToastContext', () => ({ useToast: () => ({ showError: feedback.showError, showSuccess: vi.fn(), showWarning: vi.fn() }) }));
vi.mock('../components/DialogContext', async importOriginal => {
  const actual = await importOriginal<typeof import('../components/DialogContext')>();
  return { ...actual, useDialog: () => feedback.realDialogs ? actual.useDialog() : feedback };
});
vi.mock('../components/ThemeContext', () => ({ useTheme: () => ({ themeMode: () => 'system', cycleTheme: vi.fn() }) }));
vi.mock('../components/LoginForm', () => ({ default: (props: any) => <button data-testid="login" onClick={() => props.onLogin({ server: 'server-a', port: '46980', password: 'test-only' })}>Log in</button> }));
vi.mock('../components/DeviceList', () => ({ default: (props: any) => <>
  <button data-testid="open-a" onClick={() => props.onOpenFileBrowser('device-a', 'Device A')}>Open A</button>
  <button data-testid="open-b" onClick={() => props.onOpenFileBrowser('device-b', 'Device B')}>Open B</button>
</> }));
vi.mock('../components/GroupList', () => ({ default: () => null }));
vi.mock('../services/httpAuth', () => ({ authFetch: vi.fn(), setApiBaseUrl: vi.fn() }));

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: Socket[] = [];
  static deviceSession?: number;
  readyState = Socket.CONNECTING;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  sent: any[] = [];

  constructor() {
    Socket.instances.push(this);
    queueMicrotask(() => { this.readyState = Socket.OPEN; this.onopen?.(); });
  }

  send(data: string) {
    const message = JSON.parse(data);
    this.sent.push(message);
    if (message.type === 'control/devices') queueMicrotask(() => this.receive({ type: 'control/devices', serverInstance: 'test-server', body: {
      'device-a': { system: { name: 'Device A' }, deviceSession: Socket.deviceSession }, 'device-b': { system: { name: 'Device B' } },
    } }));
  }

  receive(message: any) { this.onmessage?.({ data: JSON.stringify(message) }); }
  close(code = 1000) { this.readyState = Socket.CLOSED; this.onclose?.({ code }); }
}

const file = (name: string, type = 'file') => ({ name, type, size: 20 });

function button(key: string) {
  const label = translate('en-US', key);
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.trim() === label);
  expect(node, `button: ${label}`).toBeTruthy();
  return node!;
}

describe('App device file responses', () => {
  let dispose: (() => void) | undefined;
  let downloads: Array<{ name: string; blob: Blob }>;
  let latestBlob: Blob;

  beforeEach(() => {
    Socket.instances = [];
    feedback.realDialogs = false;
    downloads = [];
    feedback.showError.mockClear();
    feedback.alert.mockClear();
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ version: 'test' })));
    vi.mocked(authFetch).mockResolvedValue(Response.json({ success: true, groups: [], settings: {} }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { latestBlob = blob as Blob; return 'blob:test-file'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, blob: latestBlob });
    });
  });

  afterEach(() => {
    dispose?.();
    vi.useRealTimers();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  function requests(type: string, socket = Socket.instances[0]) {
    return socket.sent.filter(message => message.type === 'control/command' && message.body.type === type);
  }

  function reply(request: any, body: unknown, error?: string, socket = Socket.instances[0]) {
    socket.receive({ type: request.body.type, requestId: request.body.requestId, udid: request.body.devices[0], body, error });
  }

  async function open(deviceSession?: number, followBrowserLanguage = false) {
    Socket.deviceSession = deviceSession;
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(() => <I18nProvider defaultLocale={followBrowserLanguage ? undefined : 'en-US'}><DialogProvider><App /></DialogProvider></I18nProvider>, host);
    await vi.waitFor(() => expect(document.querySelector('[data-testid="login"]')).toBeTruthy());
    document.querySelector<HTMLButtonElement>('[data-testid="login"]')!.click();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="open-a"]')).toBeTruthy());
    document.querySelector<HTMLButtonElement>('[data-testid="open-a"]')!.click();
    await vi.waitFor(() => expect(requests('file/list')).toHaveLength(1));
    return host;
  }

  async function contextAction(name: string, action: string) {
    await vi.waitFor(() => expect([...document.querySelectorAll('span')].some(node => node.textContent === name)).toBe(true));
    [...document.querySelectorAll('span')].find(node => node.textContent === name)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
    button(action).click();
  }

  it('目录请求乱序返回时只显示最后导航的目录', async () => {
    const host = await open();
    button('files.files_root').click();
    button('files.logs_root').click();
    const lists = requests('file/list');
    reply(lists[2], [file('latest.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('latest.txt'));
    reply(lists[1], [file('old-res.txt')]);
    reply(lists[0], [file('old-scripts.txt')]);
    await Promise.resolve();
    expect(host.textContent).toContain('latest.txt');
    expect(host.textContent).not.toContain('old-res.txt');
    expect(host.textContent).not.toContain('old-scripts.txt');
  });

  it('切换设备后旧设备回包不能覆盖当前文件列表', async () => {
    const host = await open();
    const old = requests('file/list')[0];
    document.querySelector<HTMLButtonElement>('[data-testid="open-b"]')!.click();
    const latest = requests('file/list').at(-1);
    reply(latest, [file('device-b.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('device-b.txt'));
    reply(old, [file('device-a.txt')]);
    await Promise.resolve();
    expect(host.textContent).toContain('device-b.txt');
    expect(host.textContent).not.toContain('device-a.txt');
  });

  it('浏览、下载和删除使用设备返回的原名，保留目录和文件末尾的空格', async () => {
    const host = await open(41);
    reply(requests('file/list')[0], [file('Reports', 'dir'), file('Reports ', 'dir')]);
    const folder = () => [...host.querySelectorAll<HTMLElement>('[class*="fileName"]')].find(node => node.textContent === 'Reports ');
    await vi.waitFor(() => expect(folder()).toBeTruthy());
    folder()!.click();
    const list = requests('file/list')[1];
    expect(list.body.body.path).toBe('/lua/scripts/Reports ');
    reply(list, [file('notes.txt'), file('notes.txt ')]);

    const path = '/lua/scripts/Reports /notes.txt ';
    await contextAction('notes.txt ', 'common.download');
    const get = requests('file/get')[0];
    expect(get.body.body.path).toBe(path);
    reply(get, btoa('selected file'));
    feedback.prompt.mockResolvedValueOnce('notes.txt ');
    await contextAction('notes.txt ', 'common.rename');
    await Promise.resolve();
    expect(requests('file/move')).toHaveLength(0);
    feedback.confirm.mockResolvedValueOnce(true);
    await contextAction('notes.txt ', 'common.delete');
    await vi.waitFor(() => expect(requests('file/delete')).toHaveLength(1));
    const deletion = requests('file/delete')[0];
    expect(deletion.body.body.path).toBe(path);
    reply(deletion, deletion.body.body);
  });

  it('后台目录扫描不替换可见列表，读取失败会中止发送', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('folder', 'dir'), file('loose.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('folder'));
    button('common.select_mode').click();
    button('common.select_all').click();
    button('files.send_to_cloud').click();
    reply(requests('file/list').at(-1), [file('nested', 'dir'), file('child.txt')]);
    await vi.waitFor(() => expect(requests('file/list')).toHaveLength(3));
    expect(host.querySelector('[class*="mainFileList"]')!.textContent).toContain('folder');
    expect(host.querySelector('[class*="mainFileList"]')!.textContent).not.toContain('child.txt');
    reply(requests('file/list').at(-1), undefined, 'permission denied');
    await vi.waitFor(() => expect(feedback.alert).toHaveBeenCalledWith('Load failed: permission denied'));
    expect(vi.mocked(authFetch).mock.calls.some(([url]) => String(url).includes('pull-from-device'))).toBe(false);
  });

  it('编辑和小文件下载乱序回包时不互换文件内容', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('edit.lua'), file('download.bin')]);
    await contextAction('download.bin', 'common.download');
    await contextAction('edit.lua', 'common.edit');
    const [download, edit] = requests('file/get');
    reply(edit, btoa('return 42\n'));
    reply(download, btoa('binary payload'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('return 42\n'));
    expect(downloads).toHaveLength(1);
    expect(downloads[0].name).toBe('download.bin');
    expect(await downloads[0].blob.text()).toBe('binary payload');
  });

  it('同一文件关闭重开后旧读取不能覆盖新编辑内容', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('edit.lua')]);
    await contextAction('edit.lua', 'common.edit');
    const first = requests('file/get')[0];
    button('common.cancel').click();
    await contextAction('edit.lua', 'common.edit');
    reply(requests('file/get').at(-1), btoa('current text'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('current text'));
    const editor = host.querySelector('textarea')!;
    editor.value = 'user changed text';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    reply(first, btoa('obsolete text'));
    await Promise.resolve();
    expect(host.querySelector('textarea')).toBe(editor);
    expect(editor.value).toBe('user changed text');
  });

  it('空文件正常打开，加载期间不允许保存占位文本', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('empty.lua')]);
    await contextAction('empty.lua', 'common.edit');
    expect(button('common.save').disabled).toBe(true);
    reply(requests('file/get')[0], '');
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe(''));
    expect(button('common.save').disabled).toBe(false);
  });

  it('目录读取失败显示重试，只有重试成功返回空列表才显示空目录', async () => {
    const host = await open();
    const first = requests('file/list')[0];
    reply(first, undefined, 'permission denied');
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe('Load failed: permission denied'));
    expect(host.textContent).not.toContain(translate('en-US', 'files.empty'));
    button('common.retry').click();
    const lists = requests('file/list');
    expect(lists).toHaveLength(2);
    expect(lists[1].body.body.path).toBe(first.body.body.path);
    reply(lists[1], []);
    await vi.waitFor(() => expect(host.textContent).toContain(translate('en-US', 'files.empty')));
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('切换语言时重新翻译常驻的目录错误和原因，不重新读取目录', async () => {
    const language = vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-US']);
    const host = await open(undefined, true);
    const request = requests('file/list')[0];
    const code = 'error.file.path_invalid';
    Socket.instances[0].receive({ type: 'file/list', requestId: request.body.requestId, udid: 'device-a', errorCode: code });
    const message = (locale: 'en-US' | 'zh-CN') => translate(locale, 'files.load_failed', { msg: translate(locale, code) });
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(message('en-US')));
    language.mockReturnValue(['zh-CN']);
    window.dispatchEvent(new Event('languagechange'));
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(message('zh-CN')));
    expect(requests('file/list')).toHaveLength(1);
  });

  it('目录重试只保留仍然存在的勾选，消失的名字再次出现也不会被删除', async () => {
    const host = await open(41);
    reply(requests('file/list')[0], [file('gone.txt'), file('kept.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('kept.txt'));
    button('common.select_mode').click();
    button('common.select_all').click();
    button('common.refresh').click();
    expect(button('common.delete').disabled).toBe(true);
    reply(requests('file/list')[1], undefined, 'read failed');
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).toBeTruthy());
    expect(button('common.delete').disabled).toBe(true);
    button('common.retry').click();
    reply(requests('file/list')[2], [file('kept.txt'), file('new.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('new.txt'));
    expect(host.querySelector('[class*="selectedCount"]')?.textContent?.trim()).toBe('1 selected');

    button('common.refresh').click();
    reply(requests('file/list')[3], [file('kept.txt'), file('gone.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('gone.txt'));
    feedback.confirm.mockResolvedValueOnce(true);
    button('common.delete').click();
    await vi.waitFor(() => expect(requests('file/delete').map(item => item.body.body.path)).toEqual(['/lua/scripts/kept.txt']));
    reply(requests('file/delete')[0], { path: '/lua/scripts/kept.txt' });
  });

  it('网页连回原手机后读目录失败，旧文件、勾选和右键菜单不会恢复', async () => {
    const host = await open(41);
    reply(requests('file/list')[0], [file('first.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('first.txt'));
    button('common.select_mode').click();
    button('common.select_all').click();
    expect(button('common.delete').disabled).toBe(false);
    host.querySelector('[class*="fileName"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    expect(host.querySelector('[class*="contextBackdrop"]')).toBeTruthy();

    vi.useFakeTimers();
    Socket.instances[0].close(1006);
    await vi.advanceTimersByTimeAsync(3100);
    const socket = Socket.instances[1];
    const lists = requests('file/list', socket);
    expect(lists).toHaveLength(1);
    reply(lists[0], undefined, 'directory read failed', socket);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Load failed: directory read failed');
    expect(host.textContent).not.toContain(translate('en-US', 'files.empty'));
    expect(host.querySelector('[class*="fileName"]')).toBeNull();
    expect(host.querySelector('[class*="contextBackdrop"]')).toBeNull();
    expect(button('common.delete').disabled).toBe(true);
  });

  it('目录加载时可以输入新文件名，连回原手机后确认仍以设备当前的目录为准', async () => {
    feedback.realDialogs = true;
    const host = await open(41);
    button('common.new_file').click();
    const ok = button('common.confirm');
    const input = ok.closest('[class*="modal"]')!.querySelector('input')!;
    input.value = 'notes.txt';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    reply(requests('file/list')[0], [file('first.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('first.txt'));

    vi.useFakeTimers();
    Socket.instances[0].close(1006);
    await vi.advanceTimersByTimeAsync(3100);
    const socket = Socket.instances[1];
    expect(host.contains(ok)).toBe(true);
    expect(input.value).toBe('notes.txt');
    ok.click();
    await vi.advanceTimersByTimeAsync(0);
    const lists = requests('file/list', socket);
    expect(lists).toHaveLength(2);
    reply(lists[0], [], undefined, socket);
    reply(lists[1], [file('notes.txt')], undefined, socket);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('File "notes.txt" already exists.');
    expect(requests('file/put', socket)).toHaveLength(0);
  });

  it('改名后刷新失败，旧设备重新读原目录，读取失败不写，成功后能复用旧名', async () => {
    const host = await open(41);
    reply(requests('file/list')[0], [file('old.txt')]);
    feedback.prompt.mockResolvedValueOnce('new.txt');
    await contextAction('old.txt', 'common.rename');
    await vi.waitFor(() => expect(requests('file/move')).toHaveLength(1));
    const move = requests('file/move')[0];
    reply(move, move.body.body);
    await vi.waitFor(() => expect(requests('file/list')).toHaveLength(2));
    reply(requests('file/list')[1], undefined, 'read failed');
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe('Load failed: read failed'));
    feedback.prompt.mockResolvedValue('old.txt');
    button('common.new_file').click();
    await vi.waitFor(() => expect(requests('file/list')).toHaveLength(3));
    reply(requests('file/list')[2], undefined, 'directory unavailable');
    await vi.waitFor(() => expect(feedback.showError).toHaveBeenCalledWith(expect.stringContaining('directory unavailable')));
    expect(requests('file/put')).toHaveLength(0);
    button('common.new_file').click();
    await vi.waitFor(() => expect(requests('file/list')).toHaveLength(4));
    const check = requests('file/list')[3];
    expect(check.body.body.path).toBe('/lua/scripts');
    reply(check, [file('new.txt')]);
    await vi.waitFor(() => expect(requests('file/put')).toHaveLength(1));
    const put = requests('file/put')[0];
    expect(put.body).toMatchObject({ deviceSessions: { 'device-a': 41 }, body: { path: '/lua/scripts/old.txt', data: '' } });
    reply(put, { path: '/lua/scripts/old.txt' });
    await vi.waitFor(() => expect(requests('file/list')).toHaveLength(5));
    reply(requests('file/list')[4], [file('old.txt'), file('new.txt')]);
  });

  it.each(['鼠标', '回车'])('删除弹窗用%s激活“取消”时关闭弹窗且不发送删除命令', async activation => {
    feedback.realDialogs = true;
    const host = await open(41);
    reply(requests('file/list')[0], [file('notes.txt')]);
    await contextAction('notes.txt', 'common.delete');
    const cancel = button('common.cancel');
    cancel.focus();
    // happy-dom 不会为 Enter 合成原生点击，按事件是否允许默认动作补上这一步。
    if (activation === '鼠标' || cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))) {
      cancel.click();
    }
    await Promise.resolve();
    expect(host.contains(cancel)).toBe(false);
    expect(requests('file/delete')).toHaveLength(0);
  });

  it.each(['common.delete', 'common.rename'])('网页重连后，断线前未确认的 %s 自动取消', async action => {
    feedback.realDialogs = true;
    const host = await open(41);
    reply(requests('file/list')[0], [file('notes.txt')]);
    await contextAction('notes.txt', action);
    const ok = button('common.confirm');
    if (action === 'common.rename') {
      const input = ok.closest('[class*="modal"]')!.querySelector('input')!;
      input.value = 'archive.txt';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    vi.useFakeTimers();
    Socket.instances[0].close(1006);
    await vi.advanceTimersByTimeAsync(3100);
    const socket = Socket.instances[1];
    reply(requests('file/list', socket)[0], undefined, 'directory unavailable', socket);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.contains(ok)).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.advanceTimersByTimeAsync(0);
    const type = action === 'common.delete' ? 'file/delete' : 'file/move';
    expect(Socket.instances.flatMap(connection => requests(type, connection))).toHaveLength(0);
  });

  it.each(['单项', '批量'])('%s删除确认跨连接时取消，换连接后重新选择才能删除', async mode => {
    feedback.realDialogs = true;
    const host = await open(41);
    reply(requests('file/list')[0], [{ ...file('notes.txt'), ino: 101 }]);
    await vi.waitFor(() => expect(host.textContent).toContain('notes.txt'));
    if (mode === '批量') {
      button('common.select_mode').click();
      button('common.select_all').click();
      button('common.delete').click();
    } else {
      await contextAction('notes.txt', 'common.delete');
    }
    const oldConfirm = button('common.confirm');
    Socket.instances[0].receive({ type: 'app/state', body: { system: { udid: 'device-a' }, deviceSession: 42 } });
    await vi.waitFor(() => expect(requests('file/list')).toHaveLength(2));
    reply(requests('file/list')[1], [{ ...file('notes.txt'), ino: 202 }]);
    expect(host.contains(oldConfirm)).toBe(false);
    expect(requests('file/delete')).toHaveLength(0);
    await contextAction('notes.txt', 'common.delete');
    button('common.confirm').click();
    await vi.waitFor(() => expect(requests('file/delete')).toHaveLength(1));
    const deletion = requests('file/delete')[0];
    expect(deletion.body).toMatchObject({ deviceSessions: { 'device-a': 42 }, body: { path: '/lua/scripts/notes.txt' } });
    reply(deletion, deletion.body.body);
  });

  it('大文件上传完成后刷新当前目录，不猜测不存在的文件路径字段', async () => {
    await open();
    button('files.files_root').click();
    reply(requests('file/list').at(-1), [file('existing.bin')]);
    Socket.instances[0].receive({ type: 'transfer/fetch/complete', udid: 'device-a', body: { success: true, targetPath: '/res/new.bin' } });
    expect(requests('file/list').at(-1).body.body.path).toBe('/res');
  });

  it.each([false, true])('后台上传刷新时保留批量确认，按返回的条目类型决定能否继续（换类型 %s）', async changedType => {
    feedback.realDialogs = true;
    const host = await open(41);
    const entries = [file('a.txt'), file('b.txt')];
    reply(requests('file/list')[0], entries);
    await vi.waitFor(() => expect(host.textContent).toContain('a.txt'));
    button('common.select_mode').click();
    button('common.select_all').click();
    button('common.delete').click();
    const ok = button('common.confirm');
    Socket.instances[0].receive({ type: 'transfer/fetch/complete', udid: 'device-a', body: { success: true, targetPath: '/res/other.bin' } });
    expect(host.contains(ok)).toBe(true);
    expect(ok.disabled).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await Promise.resolve();
    expect(requests('file/delete')).toHaveLength(0);
    const lists = requests('file/list');
    expect(lists).toHaveLength(2);
    reply(lists[1], changedType ? [file('a.txt', 'dir'), file('b.txt')] : entries);

    if (changedType) {
      await vi.waitFor(() => expect(host.contains(ok)).toBe(false));
      expect(host.querySelector('[class*="selectedCount"]')?.textContent?.trim()).toBe('1 selected');
      button('common.delete').click();
      button('common.confirm').click();
    } else {
      await vi.waitFor(() => expect(ok.disabled).toBe(false));
      expect(host.contains(ok)).toBe(true);
      ok.click();
    }
    const expected = changedType ? ['/lua/scripts/b.txt'] : ['/lua/scripts/a.txt', '/lua/scripts/b.txt'];
    await vi.waitFor(() => expect(requests('file/delete').map(request => request.body.body.path)).toEqual(expected));
    for (const request of requests('file/delete')) reply(request, request.body.body);
  });

  it('浏览器关闭重开后同一设备的旧目录请求也会失效', async () => {
    const host = await open();
    const old = requests('file/list')[0];
    host.querySelector<HTMLButtonElement>('button[class*="closeButton"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-testid="open-a"]')!.click();
    reply(requests('file/list').at(-1), [file('new-session.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('new-session.txt'));
    reply(old, [file('old-session.txt')]);
    await Promise.resolve();
    expect(host.textContent).toContain('new-session.txt');
    expect(host.textContent).not.toContain('old-session.txt');
  });

  it('两台设备同一路径的编辑请求不会互相覆盖', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('shared.lua')]);
    await contextAction('shared.lua', 'common.edit');
    const old = requests('file/get')[0];
    document.querySelector<HTMLButtonElement>('[data-testid="open-b"]')!.click();
    reply(requests('file/list').at(-1), [file('shared.lua')]);
    await contextAction('shared.lua', 'common.edit');
    reply(requests('file/get').at(-1), btoa('device B content'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('device B content'));
    reply(old, btoa('device A content'));
    await Promise.resolve();
    expect(host.querySelector('textarea')?.value).toBe('device B content');
  });

  it('其它控制端的 file/get 回包不能消费本地下载请求', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('small.bin')]);
    await contextAction('small.bin', 'common.download');
    const requested = requests('file/get')[0];
    Socket.instances[0].receive({ type: 'file/get', udid: 'device-a', requestId: 'another-controller', body: btoa('unrelated') });
    await Promise.resolve();
    expect(downloads).toHaveLength(0);
    reply(requested, btoa('correct payload'));
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    expect(await downloads[0].blob.text()).toBe('correct payload');
    expect(host.querySelector('textarea')).toBeNull();
  });

  it('编辑读取失败关闭占位编辑器，之后可以重新打开', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('edit.lua')]);
    await contextAction('edit.lua', 'common.edit');
    reply(requests('file/get')[0], undefined, 'file unavailable');
    await vi.waitFor(() => expect(feedback.alert).toHaveBeenCalledWith('Read failed: file unavailable'));
    expect(host.querySelector('textarea')).toBeNull();
    await contextAction('edit.lua', 'common.edit');
    reply(requests('file/get').at(-1), btoa(unescape(encodeURIComponent('中文内容\n'))));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('中文内容\n'));
    expect(button('common.save').disabled).toBe(false);
  });

  it('旧保存成功回执不会关闭后来打开的编辑器', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('first.lua'), file('second.lua')]);
    await contextAction('first.lua', 'common.edit');
    reply(requests('file/get')[0], btoa('first version'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('first version'));
    const editor = host.querySelector('textarea')!;
    editor.value = 'saved contents';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    button('common.save').click();
    await vi.waitFor(() => expect(requests('file/put')).toHaveLength(1));
    expect(requests('file/put')[0].body.body).toEqual({ path: '/lua/scripts/first.lua', data: btoa('saved contents') });
    button('common.cancel').click();
    await contextAction('second.lua', 'common.edit');
    reply(requests('file/get').at(-1), btoa('second contents'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('second contents'));
    reply(requests('file/put')[0], { path: '/lua/scripts/first.lua' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.querySelector('textarea')?.value).toBe('second contents');
    expect(button('common.save').disabled).toBe(false);
  });

  it('保存被拒绝后保留可编辑草稿，重试成功才关闭', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('edit.lua')]);
    await contextAction('edit.lua', 'common.edit');
    reply(requests('file/get')[0], btoa('original text'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('original text'));
    const editor = host.querySelector('textarea')!;
    editor.value = 'unsaved draft';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    button('common.save').click();
    await vi.waitFor(() => expect(requests('file/put')).toHaveLength(1));
    const put = requests('file/put')[0];
    Socket.instances[0].receive({ type: 'file/put', udid: 'device-a', requestId: put.body.requestId,
      body: { path: put.body.body.path }, error: 'file transfer already in progress', errorCode: 'error.transfer.file_busy' });
    await vi.waitFor(() => expect(feedback.showError).toHaveBeenCalledTimes(1));
    expect(feedback.showError).toHaveBeenCalledWith(expect.stringContaining('Save failed:'));
    await new Promise(resolve => setTimeout(resolve, 850));
    expect(host.querySelector('textarea')).toBe(editor);
    expect(editor.value).toBe('unsaved draft');
    expect(editor.readOnly).toBe(false);
    expect(button('common.save').disabled).toBe(false);
    editor.value = 'corrected draft';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    button('common.save').click();
    await vi.waitFor(() => expect(requests('file/put')).toHaveLength(2));
    const retry = requests('file/put')[1];
    expect(atob(retry.body.body.data)).toBe('corrected draft');
    reply(retry, { path: '/lua/scripts/edit.lua' });
    await vi.waitFor(() => expect(host.querySelector('textarea')).toBeNull());
    expect(feedback.showError).toHaveBeenCalledTimes(1);
  });

  it('保存等待超过原来的关闭延迟，且不接受其它设备和请求的成功回包', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('edit.lua')]);
    await contextAction('edit.lua', 'common.edit');
    reply(requests('file/get')[0], btoa('keep until saved'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.readOnly).toBe(false));
    button('common.save').click();
    await vi.waitFor(() => expect(requests('file/put')).toHaveLength(1));
    const put = requests('file/put')[0];
    Socket.instances[0].receive({ type: 'file/put', udid: 'device-b', requestId: put.body.requestId, body: put.body.body });
    Socket.instances[0].receive({ type: 'file/put', udid: 'device-a', requestId: 'another-save', body: put.body.body });
    await new Promise(resolve => setTimeout(resolve, 850));
    expect(host.querySelector('textarea')?.value).toBe('keep until saved');
    expect(host.querySelector('textarea')?.readOnly).toBe(true);
    expect(button('files.saving').disabled).toBe(true);
    expect(requests('file/list')).toHaveLength(1);
    reply(put, { path: '/lua/scripts/edit.lua' });
    await vi.waitFor(() => expect(host.querySelector('textarea')).toBeNull());
  });

  it('保存期间断线会解除保存状态，连回原手机后保留草稿', async () => {
    const host = await open(41);
    reply(requests('file/list')[0], [file('edit.lua')]);
    await contextAction('edit.lua', 'common.edit');
    reply(requests('file/get')[0], btoa('draft on disconnect'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.readOnly).toBe(false));
    button('common.save').click();
    await vi.waitFor(() => expect(requests('file/put')).toHaveLength(1));
    vi.useFakeTimers();
    Socket.instances[0].close(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(feedback.showError).toHaveBeenCalledWith(expect.stringContaining('Save failed:'));
    expect(host.querySelector('textarea')?.readOnly).toBe(false);
    expect(button('common.save').disabled).toBe(false);
    await vi.advanceTimersByTimeAsync(3100);
    const socket = Socket.instances[1];
    reply(requests('file/list', socket)[0], [file('edit.lua')], undefined, socket);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('textarea')?.value).toBe('draft on disconnect');
    expect(requests('file/put', socket)).toHaveLength(0);
  });

  it('旧保存失败不会干扰重开的编辑器，未关联的文件操作失败仍提示', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('edit.lua')]);
    await contextAction('edit.lua', 'common.edit');
    reply(requests('file/get')[0], btoa('old draft'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.readOnly).toBe(false));
    button('common.save').click();
    await vi.waitFor(() => expect(requests('file/put')).toHaveLength(1));
    const put = requests('file/put')[0];
    button('common.cancel').click();
    await contextAction('edit.lua', 'common.edit');
    reply(requests('file/get').at(-1), btoa('new draft'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('new draft'));
    reply(put, { path: '/lua/scripts/edit.lua' }, 'permission denied');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(feedback.showError).not.toHaveBeenCalled();
    expect(host.querySelector('textarea')?.value).toBe('new draft');
    for (const type of ['file/put', 'file/delete', 'file/move', 'file/copy']) {
      Socket.instances[0].receive({ type, udid: 'device-a', body: { path: '/res/busy.bin' }, error: 'file transfer already in progress', errorCode: 'error.transfer.file_busy' });
    }
    expect(feedback.showError).toHaveBeenCalledTimes(4);
  });

  async function startTwoFileCopy(deviceSession?: number) {
    const host = await open(deviceSession);
    reply(requests('file/list')[0], [file('first.txt'), file('second.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('first.txt'));
    button('common.select_mode').click();
    button('common.select_all').click();
    button('common.copy').click();
    button('files.files_root').click();
    reply(requests('file/list')[1], []);
    await vi.waitFor(() => expect(host.textContent).toContain(translate('en-US', 'files.empty')));

    vi.useFakeTimers();
    button('common.paste').click();
    const copies = requests('file/copy');
    expect(copies).toHaveLength(2);
    return { host, copies };
  }

  it('整批复制等待间隔较长的成功和失败回执，只刷新一次且不接受其它请求', async () => {
    const { copies } = await startTwoFileCopy();
    Socket.instances[0].receive({ type: 'file/copy', requestId: copies[0].body.requestId, udid: 'device-b', body: copies[0].body.body });
    Socket.instances[0].receive({ type: 'file/copy', requestId: 'another-controller', udid: 'device-a', body: copies[0].body.body });
    await vi.advanceTimersByTimeAsync(240_000);
    expect(requests('file/list')).toHaveLength(2);
    expect(feedback.showError).not.toHaveBeenCalled();

    reply(copies[0], copies[0].body.body);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requests('file/list')).toHaveLength(2);
    expect(feedback.showError).not.toHaveBeenCalled();
    reply(copies[1], copies[1].body.body, 'target exists');
    await vi.advanceTimersByTimeAsync(100);
    expect(requests('file/list')).toHaveLength(3);
    expect(requests('file/list')[2].body.body.path).toBe('/res');
    expect(feedback.showError).toHaveBeenCalledExactlyOnceWith('/res/second.txt: target exists');
  });

  it('连续创建目录的回执合并刷新同一父目录，包括嵌套路径', async () => {
    const host = await open();
    reply(requests('file/list')[0], []);
    await vi.waitFor(() => expect(host.textContent).toContain(translate('en-US', 'files.empty')));
    feedback.prompt.mockResolvedValueOnce('parent/child');
    vi.useFakeTimers();
    button('common.new_folder').click();
    await vi.advanceTimersByTimeAsync(0);
    const put = requests('file/put')[0];
    expect(put.body.body).toEqual({ path: '/lua/scripts/parent/child', directory: true });
    feedback.prompt.mockResolvedValueOnce('another/child');
    button('common.new_folder').click();
    await vi.advanceTimersByTimeAsync(0);
    const second = requests('file/put')[1];
    expect(requests('file/list')).toHaveLength(1);
    reply(put, { ...put.body.body });
    await vi.advanceTimersByTimeAsync(10);
    reply(second, second.body.body);
    await vi.advanceTimersByTimeAsync(100);
    expect(requests('file/list')).toHaveLength(2);
    expect(requests('file/list')[1].body.body.path).toBe('/lua/scripts');
    expect(feedback.showError).not.toHaveBeenCalled();
  });

  it('文件操作期间切换目录和设备，完成后不刷新无关列表', async () => {
    const host = await open();
    reply(requests('file/list')[0], [file('first.txt'), file('second.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('first.txt'));
    button('common.select_mode').click();
    button('common.select_all').click();
    button('common.cut').click();
    button('files.files_root').click();
    reply(requests('file/list')[1], []);
    await vi.waitFor(() => expect(host.textContent).toContain(translate('en-US', 'files.empty')));

    vi.useFakeTimers();
    button('common.paste').click();
    const moves = requests('file/move');
    expect(moves).toHaveLength(2);
    reply(moves[0], moves[0].body.body);
    await vi.advanceTimersByTimeAsync(0);
    button('files.logs_root').click();
    await vi.advanceTimersByTimeAsync(100);
    expect(requests('file/list')).toHaveLength(3);
    document.querySelector<HTMLButtonElement>('[data-testid="open-b"]')!.click();
    reply(moves[1], moves[1].body.body);
    await vi.advanceTimersByTimeAsync(100);
    expect(requests('file/list')).toHaveLength(4);
    expect(requests('file/list')[3].body.devices).toEqual(['device-b']);
    expect(requests('file/list')[3].body.body.path).toBe('/lua/scripts');
  });

  it('网页断线暂停剪切粘贴，连回原设备后只保留没发出去的文件', async () => {
    const host = await open(41);
    reply(requests('file/list')[0], [file('notes.txt'), file('other.txt')]);
    await vi.waitFor(() => expect(host.textContent).toContain('notes.txt'));
    button('common.select_mode').click();
    button('common.select_all').click();
    button('common.cut').click();
    button('files.files_root').click();
    reply(requests('file/list')[1], []);
    await vi.waitFor(() => expect(button('common.paste').disabled).toBe(false));
    vi.useFakeTimers();
    Socket.instances[0].close(1006);
    button('common.refresh').click();
    expect(button('common.paste').disabled).toBe(true);
    button('common.paste').click();
    expect(requests('file/move')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3100);
    const socket = Socket.instances[1];
    reply(requests('file/list', socket)[0], [], undefined, socket);
    await vi.advanceTimersByTimeAsync(0);
    expect(button('common.paste').disabled).toBe(false);
    expect(requests('file/move', socket)).toHaveLength(0);
    const send = socket.send.bind(socket);
    const refuse = () => { throw new Error('send unavailable'); };
    vi.spyOn(socket, 'send').mockImplementationOnce(refuse).mockImplementationOnce(refuse);
    button('common.paste').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests('file/move', socket)).toHaveLength(0);
    expect(button('common.paste').disabled).toBe(false);
    vi.mocked(socket.send).mockImplementationOnce(send).mockImplementationOnce(refuse);
    button('common.paste').click();
    await vi.advanceTimersByTimeAsync(0);
    const first = requests('file/move', socket)[0];
    expect(first.body).toMatchObject({ deviceSessions: { 'device-a': 41 }, body: { from: '/lua/scripts/notes.txt', to: '/res/notes.txt' } });
    expect(requests('file/move', socket)).toHaveLength(1);
    expect(button('common.paste').disabled).toBe(false);
    button('common.paste').click();
    const moves = requests('file/move', socket);
    expect(moves.map(move => move.body.body.from)).toEqual(['/lua/scripts/notes.txt', '/lua/scripts/other.txt']);
    expect(button('common.paste').disabled).toBe(true);
    for (const move of moves) reply(move, move.body.body, undefined, socket);
    await vi.advanceTimersByTimeAsync(50);
    reply(requests('file/list', socket).at(-1), [file('notes.txt'), file('other.txt')], undefined, socket);
  });

  it('其它批次的回执不延长失去响应的操作，超时只重新读取目录', async () => {
    const host = await open();
    reply(requests('file/list')[0], []);
    await vi.waitFor(() => expect(host.textContent).toContain(translate('en-US', 'files.empty')));
    vi.useFakeTimers();
    feedback.prompt.mockResolvedValueOnce('first');
    button('common.new_folder').click();
    await vi.advanceTimersByTimeAsync(240_000);
    feedback.prompt.mockResolvedValueOnce('second');
    button('common.new_folder').click();
    await vi.advanceTimersByTimeAsync(0);
    const second = requests('file/put')[1];
    reply(second, second.body.body);
    await vi.advanceTimersByTimeAsync(50);
    reply(requests('file/list')[1], [file('second', 'dir')]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(feedback.showError).toHaveBeenCalledExactlyOnceWith(translate('en-US', 'websocket.operation_unconfirmed'));
    expect(requests('file/put')).toHaveLength(2);
    expect(requests('file/list')).toHaveLength(3);
  });

  it('目录即将刷新时设备离线，重新上线后只读一次目录', async () => {
    const host = await open(41);
    reply(requests('file/list')[0], []);
    await vi.waitFor(() => expect(host.textContent).toContain(translate('en-US', 'files.empty')));
    vi.useFakeTimers();
    feedback.prompt.mockResolvedValueOnce('folder');
    button('common.new_folder').click();
    await vi.advanceTimersByTimeAsync(0);
    const put = requests('file/put')[0];
    reply(put, put.body.body);
    await vi.advanceTimersByTimeAsync(5);
    const socket = Socket.instances[0];
    socket.receive({ type: 'device/disconnect', body: 'device-a', deviceSession: 41 });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(requests('file/list')).toHaveLength(1);
    expect(feedback.showError).not.toHaveBeenCalled();
    socket.receive({ type: 'app/state', body: { system: { udid: 'device-a' }, deviceSession: 42 } });
    await vi.advanceTimersByTimeAsync(100);
    expect(requests('file/list')).toHaveLength(2);
    expect(requests('file/list')[1].body.deviceSessions).toEqual({ 'device-a': 42 });
    expect(requests('file/put')).toHaveLength(1);
  });

  it.each([41, undefined])('已打开的草稿在离线及换连接后仍可复制，保存不会写到新连接（%s）', async session => {
    const host = await open(session);
    reply(requests('file/list')[0], [file('draft.txt')]);
    await contextAction('draft.txt', 'common.edit');
    reply(requests('file/get')[0], btoa('old contents'));
    await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('old contents'));
    const editor = host.querySelector('textarea')!;
    editor.value = 'my draft';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    const socket = Socket.instances[0];
    socket.receive({ type: 'device/disconnect', body: 'device-a', deviceSession: session });
    button('common.save').click();
    await vi.waitFor(() => expect(feedback.showError).toHaveBeenCalledWith(expect.stringContaining(translate('en-US', 'error.device.offline'))));
    socket.receive({ type: 'app/state', body: { system: { udid: 'device-a' }, deviceSession: session && session + 1 } });
    await vi.waitFor(() => expect(requests('file/list')).toHaveLength(2));
    reply(requests('file/list')[1], [file('draft.txt')]);
    button('common.save').click();
    await vi.waitFor(() => expect(feedback.showError).toHaveBeenCalledWith(expect.stringContaining(translate('en-US', 'files.connection_changed'))));
    expect(requests('file/put')).toHaveLength(0);
    expect(host.querySelector('textarea')?.value).toBe('my draft');
  });

  it('批量复制已部分成功时新连接接替旧连接，读取新目录且不重发', async () => {
    const { host, copies } = await startTwoFileCopy(41);
    reply(copies[0], copies[0].body.body);
    Socket.instances[0].receive({ type: 'app/state', body: { system: { udid: 'device-a' }, deviceSession: 42 } });
    await vi.advanceTimersByTimeAsync(100);
    const lists = requests('file/list');
    expect(lists).toHaveLength(3);
    expect(lists[2].body).toMatchObject({ deviceSessions: { 'device-a': 42 }, body: { path: '/res' } });
    reply(lists[2], [file('first.txt')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('[class*="mainFileList"]')?.textContent).toContain('first.txt');
    expect(feedback.showError).toHaveBeenCalledExactlyOnceWith(translate('en-US', 'websocket.operation_unconfirmed'));
    expect(requests('file/copy')).toHaveLength(2);
    button('common.select_mode').click();
    expect(button('common.paste').disabled).toBe(true);
  });

  it('设备离线立即结束整批等待，只提示一次且不刷新或重发文件操作', async () => {
    await startTwoFileCopy();
    Socket.instances[0].receive({ type: 'device/disconnect', body: 'device-a' });
    await vi.advanceTimersByTimeAsync(100);
    expect(feedback.showError).toHaveBeenCalledExactlyOnceWith(translate('en-US', 'websocket.device_disconnected'));
    expect(requests('file/list')).toHaveLength(2);
    expect(Socket.instances[0].readyState).toBe(Socket.OPEN);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(feedback.showError).toHaveBeenCalledTimes(1);
    expect(requests('file/copy')).toHaveLength(2);

    button('common.paste').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(feedback.showError).toHaveBeenLastCalledWith(translate('en-US', 'error.device.offline'));
    expect(requests('file/copy')).toHaveLength(2);
  });
});
