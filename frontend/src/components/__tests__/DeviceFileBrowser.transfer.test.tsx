// @vitest-environment happy-dom
import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, translate } from '../../i18n';
import { scanEntries } from '../../utils/fileUpload';
import DeviceFileBrowser, { type DeviceFileBrowserProps, type FileItem } from '../DeviceFileBrowser';
import type { SendToCloudModalProps } from '../SendToCloudModal';

const feedback = vi.hoisted(() => ({
  alert: vi.fn(async (_message: string) => {}),
  confirm: vi.fn(async (_message: string) => true),
  prompt: vi.fn(async () => ''),
  showSuccess: vi.fn(), showWarning: vi.fn(), showError: vi.fn(),
}));
vi.mock('../DialogContext', () => ({ useDialog: () => feedback }));
vi.mock('../ToastContext', () => ({ useToast: () => feedback }));
vi.mock('../../utils/fileUpload', () => ({ scanEntries: vi.fn() }));
vi.mock('../SendToCloudModal', () => ({
  default: (props: SendToCloudModalProps) => <Show when={props.isOpen}>
    <div data-testid="send-dialog">
      <span data-testid="scan-count">{props.itemCount}</span>
      <button data-testid="confirm-send" disabled={props.isScanning || !props.itemCount} onClick={() => props.onConfirm('files', 'backup')}>Send</button>
      <button data-testid="cancel-send" onClick={props.onClose}>Cancel send</button>
    </div>
  </Show>,
}));

const file = (name: string, type: FileItem['type'] = 'file'): FileItem => ({ name, type, size: 20 });
const connections: Record<string, symbol> = { 'device-a': Symbol('a'), 'device-b': Symbol('b') };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function button(key: string) {
  const label = translate('en-US', key);
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.trim() === label);
  expect(node, `button: ${label}`).toBeTruthy();
  return node!;
}

function selectAndPrepareSend() {
  button('common.select_mode').click();
  button('common.select_all').click();
  button('files.send_to_cloud').click();
}

describe('DeviceFileBrowser operation targets', () => {
  let dispose: (() => void) | undefined;

  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    dispose?.();
    vi.useRealTimers();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  async function mount(files: FileItem[], overrides: Partial<DeviceFileBrowserProps> = {}) {
    const [device, setDevice] = createSignal('device-a');
    const [open, setOpen] = createSignal(true);
    const [entries, setEntries] = createSignal(files);
    const props = {
      onListFiles: vi.fn(), onCreateFile: vi.fn(async () => true),
      onUploadFile: vi.fn(async () => {}), onDownloadFile: vi.fn(),
      onMutateFiles: vi.fn<DeviceFileBrowserProps['onMutateFiles']>((_, ops) => ops.map(() => true)),
      onReadFile: vi.fn(), onSelectScript: vi.fn(), serverConnected: true,
      ...overrides,
    };
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(() => <I18nProvider defaultLocale="en-US">
      <DeviceFileBrowser {...props} deviceUdid={device()} deviceName={device()} deviceConnection={connections[device()]} isOpen={open()}
        onClose={() => setOpen(false)} selectedScript={null} files={entries()} isLoading={false} />
    </I18nProvider>, host);
    await vi.waitFor(() => expect(host.textContent).toContain(files[0].name));
    return { setDevice, setOpen, setEntries, props, host };
  }

  it('已提交的批量回传在切换设备和目录后仍使用原来的六个源路径', async () => {
    const pending = deferred<{ success: boolean }>();
    const pull = vi.fn(() => pending.promise);
    const { setDevice } = await mount(Array.from({ length: 6 }, (_, i) => file(`item-${i}.txt`)), { onPullFileFromDevice: pull });
    selectAndPrepareSend();
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!.click();
    expect(pull).toHaveBeenCalledTimes(4);
    button('files.files_root').click();
    setDevice('device-b');
    pending.resolve({ success: true });
    await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(6));
    expect(pull.mock.calls).toEqual(Array.from({ length: 6 }, (_, i) => ['device-a', `/lua/scripts/item-${i}.txt`, 'files', `backup/item-${i}.txt`]));
  });

  it('确认发送前导航目录仍保留打开对话框时的源目录', async () => {
    const pull = vi.fn(async () => ({ success: true }));
    await mount([file('selected.txt')], { onPullFileFromDevice: pull });
    selectAndPrepareSend();
    button('files.files_root').click();
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!.click();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledWith('device-a', '/lua/scripts/selected.txt', 'files', 'backup/selected.txt'));
  });

  it('设备切换后旧目录扫描不能覆盖新设备的待发送内容', async () => {
    const pending = deferred<FileItem[]>();
    const list = vi.fn(() => pending.promise);
    const pull = vi.fn(async () => ({ success: true }));
    const { setDevice, setEntries } = await mount([file('old-folder', 'directory')], { onListFilesAsync: list, onPullFileFromDevice: pull });
    selectAndPrepareSend();
    expect(list).toHaveBeenCalledWith('device-a', '/lua/scripts/old-folder');
    setDevice('device-b');
    setEntries([file('new.txt')]);
    await vi.waitFor(() => expect(document.querySelector('[data-testid="send-dialog"]')).toBeNull());
    selectAndPrepareSend();
    pending.resolve([file('late.txt'), file('nested', 'directory')]);
    await Promise.resolve();
    await Promise.resolve();
    expect(list).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="scan-count"]')?.textContent).toBe('1');
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!.click();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledWith('device-b', '/lua/scripts/new.txt', 'files', 'backup/new.txt'));
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it('拖拽扫描及大文件上传等待期间切换设备不改变上传目标', async () => {
    const scan = deferred<Array<{ file: File; relativePath: string }>>();
    const uploading = deferred<void>();
    vi.mocked(scanEntries).mockReturnValue(scan.promise);
    const upload = vi.fn(() => uploading.promise);
    const { setDevice, props, host } = await mount([file('existing.txt')], { onUploadLargeFile: upload });
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { items: [] } });
    host.querySelector('[class*="mainFileList"]')!.dispatchEvent(event);
    setDevice('device-b');
    button('files.files_root').click();
    const first = new File([new Uint8Array(128 * 1024 + 1)], 'same.bin');
    const second = new File(['small'], 'second.txt');
    scan.resolve([{ file: first, relativePath: 'left/same.bin' }, { file: second, relativePath: 'second.txt' }]);
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());
    uploading.resolve();
    await vi.waitFor(() => expect(props.onUploadFile).toHaveBeenCalledOnce());
    expect(upload).toHaveBeenCalledWith('device-a', '/lua/scripts/left/same.bin', first);
    expect(props.onUploadFile).toHaveBeenCalledWith('device-a', '/lua/scripts/second.txt', second);
  });

  it('小文件拖拽上传收到全部完成回执后立即合并刷新', async () => {
    const uploading = deferred<void>();
    const upload = vi.fn(() => uploading.promise);
    vi.mocked(scanEntries).mockResolvedValue([
      { file: new File(['first'], 'first.txt'), relativePath: 'first.txt' },
      { file: new File(['second'], 'second.txt'), relativePath: 'second.txt' },
    ]);
    const { props, host } = await mount([file('existing.txt')], { onUploadFile: upload });
    vi.mocked(props.onListFiles).mockClear();
    vi.useFakeTimers();
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { items: [] } });
    host.querySelector('[class*="mainFileList"]')!.dispatchEvent(event);
    await vi.advanceTimersByTimeAsync(2000);
    expect(upload).toHaveBeenCalledOnce();
    expect(props.onListFiles).not.toHaveBeenCalled();
    uploading.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(props.onListFiles).toHaveBeenCalledExactlyOnceWith('device-a', '/lua/scripts');
  });

  it('批量删除确认期间切换设备不会删除新设备的选择项', async () => {
    const pending = deferred<boolean>();
    feedback.confirm.mockReturnValueOnce(pending.promise);
    const { setDevice, setEntries, props } = await mount([file('old.txt ')]);
    button('common.select_mode').click();
    button('common.select_all').click();
    button('common.delete').click();
    setDevice('device-b');
    setEntries([file('new.txt')]);
    button('common.select_mode').click();
    button('common.select_all').click();
    pending.resolve(true);
    await vi.waitFor(() => expect(props.onMutateFiles).toHaveBeenCalledOnce());
    expect(props.onMutateFiles).toHaveBeenCalledWith('device-a', [
      { type: 'file/delete', body: { path: '/lua/scripts/old.txt ' } },
    ], connections['device-a']);
    expect(button('files.unselect_all')).toBeTruthy();
  });

  it('批量删除部分发出时，下次确认只包含没发出的文件', async () => {
    const mutate = vi.fn<DeviceFileBrowserProps['onMutateFiles']>().mockReturnValueOnce([true, false]).mockReturnValueOnce([true]);
    await mount([file('a.txt'), file('b.txt')], { onMutateFiles: mutate });
    button('common.select_mode').click();
    button('common.select_all').click();
    button('common.delete').click();
    await vi.waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    button('common.delete').click();
    await vi.waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    expect(mutate.mock.calls[1][1]).toEqual([{ type: 'file/delete', body: { path: '/lua/scripts/b.txt' } }]);
  });

  it('批量删除确认期间有文件消失时，原确认失效，其余勾选可重新确认', async () => {
    const first = deferred<boolean>();
    feedback.confirm.mockReturnValueOnce(first.promise);
    const { setEntries, props } = await mount([file('old.txt'), file('keep.txt')]);
    button('common.select_mode').click();
    button('common.select_all').click();
    button('common.delete').click();
    setEntries([file('keep.txt')]);
    first.resolve(true);
    await Promise.resolve();
    expect(props.onMutateFiles).not.toHaveBeenCalled();

    button('common.delete').click();
    await vi.waitFor(() => expect(props.onMutateFiles).toHaveBeenCalledExactlyOnceWith('device-a', [
      { type: 'file/delete', body: { path: '/lua/scripts/keep.txt' } },
    ], connections['device-a']));
  });

  it('保留递归目录结构，导航不会改变后续目录扫描的起点', async () => {
    const pending = deferred<FileItem[]>();
    const list = vi.fn(async (_device: string, path: string) => {
      if (path === '/lua/scripts/first') return pending.promise;
      return [file(path.endsWith('/nested') ? 'deep.txt' : 'last.txt')];
    });
    const pull = vi.fn(async () => ({ success: true }));
    await mount([file('first', 'directory'), file('second', 'directory'), file('loose.txt')], { onListFilesAsync: list, onPullFileFromDevice: pull });
    selectAndPrepareSend();
    button('files.files_root').click();
    pending.resolve([file('nested', 'directory'), file('inside.txt')]);
    await vi.waitFor(() => expect(document.querySelector('[data-testid="scan-count"]')?.textContent).toBe('4'));
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!.click();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(4));
    expect(list.mock.calls).toEqual([
      ['device-a', '/lua/scripts/first'], ['device-a', '/lua/scripts/first/nested'], ['device-a', '/lua/scripts/second'],
    ]);
    expect(pull.mock.calls).toEqual(['loose.txt', 'first/nested/deep.txt', 'first/inside.txt', 'second/last.txt'].map(name => [
      'device-a', `/lua/scripts/${name}`, 'files', `backup/${name}`,
    ]));
  });

  it('取消扫描后迟到结果不能复活对话框或覆盖下一次发送', async () => {
    const pending = deferred<FileItem[]>();
    const list = vi.fn(() => pending.promise);
    const pull = vi.fn(async () => ({ success: true }));
    const { setEntries } = await mount([file('folder', 'directory')], { onListFilesAsync: list, onPullFileFromDevice: pull });
    selectAndPrepareSend();
    document.querySelector<HTMLButtonElement>('[data-testid="cancel-send"]')!.click();
    setEntries([file('new.txt')]);
    button('common.clear_selection').click();
    button('common.select_all').click();
    button('files.send_to_cloud').click();
    pending.resolve([file('nested', 'directory')]);
    await Promise.resolve();
    await Promise.resolve();
    expect(list).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-testid="scan-count"]')?.textContent).toBe('1');
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!.click();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledWith('device-a', '/lua/scripts/new.txt', 'files', 'backup/new.txt'));
  });

  it.each(['common.new_file', 'common.new_folder'])('%s 的输入对话框固定创建位置', async action => {
    const pending = deferred<string>();
    feedback.prompt.mockReturnValueOnce(pending.promise);
    const { setDevice, setEntries, props } = await mount([file('existing.txt')]);
    button(action).click();
    setDevice('device-b');
    setEntries([file('created.txt')]);
    button('files.files_root').click();
    pending.resolve('created.txt');
    if (action === 'common.new_file') {
      await vi.waitFor(() => expect(props.onCreateFile).toHaveBeenCalledWith('device-a', '/lua/scripts', 'created.txt', connections['device-a']));
    } else {
      await vi.waitFor(() => expect(props.onMutateFiles).toHaveBeenCalledWith('device-a', [
        { type: 'file/put', body: { path: '/lua/scripts/created.txt', directory: true } },
      ], connections['device-a']));
    }
  });

  it('重命名对话框固定设备与源目录', async () => {
    const pending = deferred<string>();
    feedback.prompt.mockReturnValueOnce(pending.promise);
    const { setDevice, props, host } = await mount([file('old.txt')]);
    host.querySelector('[class*="fileName"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
    button('common.rename').click();
    setDevice('device-b');
    button('files.files_root').click();
    pending.resolve('renamed.txt');
    await vi.waitFor(() => expect(props.onMutateFiles).toHaveBeenCalledWith('device-a', [
      { type: 'file/move', body: { from: '/lua/scripts/old.txt', to: '/lua/scripts/renamed.txt' } },
    ], connections['device-a']));
  });

  it('右键发送单个目录也使用固定目标，并阻止重复提交', async () => {
    const pending = deferred<{ success: boolean }>();
    const pull = vi.fn(() => pending.promise);
    const list = vi.fn(async () => [file('child.txt')]);
    const { host } = await mount([file('folder', 'directory')], { onListFilesAsync: list, onPullFileFromDevice: pull });
    host.querySelector('[class*="fileName"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    button('files.send_to_cloud').click();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="scan-count"]')?.textContent).toBe('1'));
    const confirm = document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!;
    confirm.click();
    confirm.click();
    expect(pull).toHaveBeenCalledOnce();
    expect(pull).toHaveBeenCalledWith('device-a', '/lua/scripts/folder/child.txt', 'files', 'backup/folder/child.txt');
    pending.resolve({ success: true });
    await vi.waitFor(() => expect(feedback.showSuccess).toHaveBeenCalledOnce());
  });

  it('拖拽扫描失败会解除忙状态，下一次可以正常上传', async () => {
    vi.mocked(scanEntries).mockRejectedValueOnce(new Error('scan interrupted'));
    const { props, host } = await mount([file('existing.txt')]);
    const drop = () => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { items: [] } });
      host.querySelector('[class*="mainFileList"]')!.dispatchEvent(event);
    };
    drop();
    await vi.waitFor(() => expect(feedback.showError).toHaveBeenCalledWith('Upload failed: scan interrupted'));
    const content = new File(['retry'], 'retry.txt');
    vi.mocked(scanEntries).mockResolvedValueOnce([{ file: content, relativePath: 'retry.txt' }]);
    drop();
    await vi.waitFor(() => expect(props.onUploadFile).toHaveBeenCalledWith('device-a', '/lua/scripts/retry.txt', content));
  });

  it('拖拽小文件收到失败回执后停止本批并允许重试', async () => {
    const pending = deferred<void>();
    const upload = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
    const { host } = await mount([file('existing.txt')], { onUploadFile: upload });
    const first = new File(['first'], 'first.txt');
    const second = new File(['second'], 'second.txt');
    vi.mocked(scanEntries).mockResolvedValue([{ file: first, relativePath: 'first.txt' }, { file: second, relativePath: 'second.txt' }]);
    const drop = () => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { items: [] } });
      host.querySelector('[class*="mainFileList"]')!.dispatchEvent(event);
    };
    drop();
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());
    pending.reject(new Error('file is busy'));
    await vi.waitFor(() => expect(feedback.showError).toHaveBeenCalledWith('Upload failed: file is busy'));
    expect(upload).toHaveBeenCalledOnce();
    drop();
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(3));
  });

  it.each(['./existing.lua', 'nested/../existing.lua', '../existing.lua', 'nested\\existing.lua', 'existing.lua\0suffix', '.', '..'])('新建文件拒绝路径输入 %s，避免覆盖已有文件', async name => {
    feedback.prompt.mockResolvedValueOnce(name);
    const { props } = await mount([file('existing.lua')]);
    button('common.new_file').click();
    await vi.waitFor(() => expect(feedback.alert).toHaveBeenCalledWith(translate('en-US', 'files.invalid_file_name')));
    expect(props.onCreateFile).not.toHaveBeenCalled();
  });

  it('设备确认重名时提示文件已存在', async () => {
    feedback.prompt.mockResolvedValueOnce('existing.lua');
    const { props } = await mount([file('existing.lua')], { onCreateFile: vi.fn(async () => false) });
    button('common.new_file').click();
    await vi.waitFor(() => expect(feedback.alert).toHaveBeenCalledWith('File "existing.lua" already exists.'));
    expect(props.onUploadFile).not.toHaveBeenCalled();
  });

  it.each(['.hidden.lua', '..backup.lua'])('新建文件允许合法点号名称 %s', async name => {
    feedback.prompt.mockResolvedValueOnce(name);
    const { props } = await mount([file('existing.lua')]);
    button('common.new_file').click();
    await vi.waitFor(() => expect(props.onCreateFile).toHaveBeenCalledWith('device-a', '/lua/scripts', name, connections['device-a']));
    expect(feedback.alert).not.toHaveBeenCalled();
  });

  it('创建空文件失败会提示，成功回执后才刷新目录', async () => {
    const pending = deferred<boolean>();
    const create = vi.fn().mockRejectedValueOnce(new Error('permission denied')).mockReturnValueOnce(pending.promise);
    const { props } = await mount([file('existing.txt')], { onCreateFile: create });
    feedback.prompt.mockResolvedValue('created.txt');
    button('common.new_file').click();
    await vi.waitFor(() => expect(feedback.showError).toHaveBeenCalledWith('Create failed: permission denied'));
    expect(props.onListFiles).toHaveBeenCalledOnce();
    button('common.new_file').click();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(props.onListFiles).toHaveBeenCalledOnce();
    pending.resolve(true);
    await vi.waitFor(() => expect(props.onListFiles).toHaveBeenCalledTimes(2));
  });

  it('目录链接指向自身时停止扫描，不保留已收集的部分文件', async () => {
    const root = { ...file('folder', 'directory'), dev: 1, ino: 42 };
    let calls = 0;
    const list = vi.fn(async () => {
      if (++calls > 20) throw new Error('test stopped repeated scans');
      return [file('payload.txt'), { ...root, name: 'loop' }];
    });
    const pull = vi.fn(async () => ({ success: true }));
    await mount([root, file('loose.txt')], { onListFilesAsync: list, onPullFileFromDevice: pull });
    selectAndPrepareSend();
    await vi.waitFor(() => expect(feedback.alert).toHaveBeenCalledOnce());
    expect(feedback.alert).toHaveBeenCalledWith('Load failed: Circular directory link: folder/loop');
    expect(list).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-testid="send-dialog"]')).toBeNull();
    expect(pull).not.toHaveBeenCalled();
  });

  it('多层目录返回祖先时停止，移除循环后可以重新扫描和发送', async () => {
    const root = { ...file('folder', 'directory'), dev: 1, ino: 10 };
    let circular = true;
    const list = vi.fn(async (_device: string, path: string) => {
      if (path === '/lua/scripts/folder') return [{ ...file('child', 'directory'), dev: 1, ino: 20 }];
      if (path === '/lua/scripts/folder/child') return circular ? [{ ...root, name: 'parent' }] : [file('actual.txt')];
      throw new Error('followed a circular directory');
    });
    const pull = vi.fn(async () => ({ success: true }));
    await mount([root], { onListFilesAsync: list, onPullFileFromDevice: pull });
    selectAndPrepareSend();
    await vi.waitFor(() => expect(feedback.alert).toHaveBeenCalledWith('Load failed: Circular directory link: folder/child/parent'));
    expect(list).toHaveBeenCalledTimes(2);
    circular = false;
    button('files.send_to_cloud').click();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="scan-count"]')?.textContent).toBe('1'));
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!.click();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledWith('device-a', '/lua/scripts/folder/child/actual.txt', 'files', 'backup/folder/child/actual.txt'));
  });

  it('不同分支的目录别名以及不同磁盘的相同 inode 不被误当作循环', async () => {
    const root = { ...file('folder', 'directory'), dev: 1, ino: 10 };
    const list = vi.fn(async (_device: string, path: string) => path === '/lua/scripts/folder' ? [
      { ...file('left', 'directory'), dev: 1, ino: 20 },
      { ...file('right', 'directory'), dev: 1, ino: 20 },
      { ...file('other-volume', 'directory'), dev: 2, ino: 10 },
    ] : [file('payload.txt')]);
    const pull = vi.fn(async (_device: string, _source: string) => ({ success: true }));
    await mount([root], { onListFilesAsync: list, onPullFileFromDevice: pull });
    selectAndPrepareSend();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="scan-count"]')?.textContent).toBe('3'));
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!.click();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(3));
    expect(pull.mock.calls.map(([, source]) => source)).toEqual([
      '/lua/scripts/folder/left/payload.txt', '/lua/scripts/folder/right/payload.txt', '/lua/scripts/folder/other-volume/payload.txt',
    ]);
    expect(feedback.alert).not.toHaveBeenCalled();
  });

  it.each([{}, { dev: 0, ino: 0 }, { dev: 1, ino: Number.MAX_SAFE_INTEGER + 1 }])('目录标识缺失或不可靠时仍可扫描普通子目录：%j', async identity => {
    const root = { ...file('folder', 'directory'), ...identity };
    const list = vi.fn(async (_device: string, path: string) => path === '/lua/scripts/folder'
      ? [{ ...file('child', 'directory'), ...identity }] : [file('payload.txt')]);
    const pull = vi.fn(async () => ({ success: true }));
    await mount([root], { onListFilesAsync: list, onPullFileFromDevice: pull });
    selectAndPrepareSend();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="scan-count"]')?.textContent).toBe('1'));
    expect(list).toHaveBeenCalledTimes(2);
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-send"]')!.click();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledWith('device-a', '/lua/scripts/folder/child/payload.txt', 'files', 'backup/folder/child/payload.txt'));
    expect(feedback.alert).not.toHaveBeenCalled();
  });
});
