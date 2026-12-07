import { createRoot } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../httpAuth';
import { createGroupStore } from '../GroupStore';

vi.mock('../httpAuth', () => ({
  authFetch: vi.fn(),
}));

function makeJsonResponse(value: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: vi.fn().mockResolvedValue(value),
  } as unknown as Response;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
}

describe('GroupStore device removal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('DELETE 成功后立即更新本地成员且不依赖二次刷新', async () => {
    const authFetchMock = vi.mocked(authFetch);
    authFetchMock.mockResolvedValueOnce(makeJsonResponse({ success: true }));

    let dispose!: () => void;
    const store = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createGroupStore();
    });
    store.setGroups([
      { id: 'group-a', name: 'A', deviceIds: ['device-a', 'device-b'], sortOrder: 0, scriptPath: 'a.lua' },
      { id: 'group-b', name: 'B', deviceIds: ['device-c'], sortOrder: 1 },
    ]);
    store.setCheckedGroups(new Set(['group-a']));

    await expect(store.removeDevicesFromGroup('group-a', ['device-a'])).resolves.toBe(true);

    expect(store.groups()).toEqual([
      { id: 'group-a', name: 'A', deviceIds: ['device-b'], sortOrder: 0, scriptPath: 'a.lua' },
      { id: 'group-b', name: 'B', deviceIds: ['device-c'], sortOrder: 1 },
    ]);
    expect(store.visibleDeviceIds()).toEqual(new Set(['device-b']));
    expect(authFetchMock).toHaveBeenNthCalledWith(1, '/api/groups/group-a/devices', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceIds: ['device-a'] }),
    });
    expect(authFetchMock).toHaveBeenCalledOnce();
    dispose();
  });

  it('较早发起的分组加载不会覆盖已确认的移除', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const staleLoad = deferred<Response>();
    const authFetchMock = vi.mocked(authFetch);
    authFetchMock
      .mockReturnValueOnce(staleLoad.promise)
      .mockResolvedValueOnce(makeJsonResponse({ success: true }));

    let dispose!: () => void;
    const store = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createGroupStore();
    });
    const initialGroups = [
      { id: 'group-a', name: 'A', deviceIds: ['device-a', 'device-b'], sortOrder: 0 },
    ];
    store.setGroups(initialGroups);

    const pendingLoad = store.loadGroups();
    await expect(store.removeDevicesFromGroup('group-a', ['device-a'])).resolves.toBe(true);

    staleLoad.resolve(makeJsonResponse({ groups: initialGroups }));
    await expect(pendingLoad).resolves.toBe(true);
    expect(store.groups()[0].deviceIds).toEqual(['device-b']);
    dispose();
  });

  it('后发加载失败时仍采用较早的有效响应', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const earlierLoad = deferred<Response>();
    const authFetchMock = vi.mocked(authFetch);
    authFetchMock
      .mockReturnValueOnce(earlierLoad.promise)
      .mockRejectedValueOnce(new Error('newer load failed'));

    let dispose!: () => void;
    const store = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createGroupStore();
    });

    const earlierRequest = store.loadGroups();
    await expect(store.loadGroups()).resolves.toBe(false);

    earlierLoad.resolve(makeJsonResponse({
      groups: [{ id: 'group-a', name: 'A', deviceIds: ['device-a'], sortOrder: 0 }],
    }));
    await expect(earlierRequest).resolves.toBe(true);
    expect(store.groups()[0].deviceIds).toEqual(['device-a']);
    dispose();
  });

  it('DELETE 失败时不修改本地成员', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(authFetch).mockRejectedValueOnce(new Error('delete failed'));

    let dispose!: () => void;
    const store = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createGroupStore();
    });
    store.setGroups([
      { id: 'group-a', name: 'A', deviceIds: ['device-a'], sortOrder: 0 },
    ]);

    await expect(store.removeDevicesFromGroup('group-a', ['device-a'])).resolves.toBe(false);
    expect(store.groups()[0].deviceIds).toEqual(['device-a']);
    dispose();
  });
});

describe('GroupStore exclusive devices mode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('开启独占模式遇到 409 冲突时打开冲突弹窗并保留关闭状态', async () => {
    const authFetchMock = vi.mocked(authFetch);
    const conflicts = [
      {
        deviceId: 'dev-1',
        deviceName: 'iPhone 1',
        missing: false,
        groups: [
          { groupId: 'g1', groupName: 'A' },
          { groupId: 'g2', groupName: 'B' },
        ],
      },
    ];
    authFetchMock.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: vi.fn().mockResolvedValue({
        error: 'Some devices belong to multiple groups',
        code: 'group_exclusive_conflict',
        enabled: false,
        conflicts,
      }),
    } as unknown as Response);

    let dispose!: () => void;
    const store = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createGroupStore();
    });

    const result = await store.requestToggleGroupExclusiveDevices(true);
    expect(result).toEqual({ ok: false, conflictModalOpened: true });
    expect(store.groupExclusiveDevices()).toBe(false);
    expect(store.groupExclusiveConflictModalOpen()).toBe(true);
    expect(store.groupExclusiveConflicts()).toEqual(conflicts);
    expect(authFetchMock).toHaveBeenCalledWith('/api/groups/exclusive', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    dispose();
  });

  it('提交冲突解决方案后原子开启独占模式并刷新分组', async () => {
    const authFetchMock = vi.mocked(authFetch);
    authFetchMock
      .mockResolvedValueOnce(makeJsonResponse({ success: true, enabled: true, conflicts: [] }))
      .mockResolvedValueOnce(makeJsonResponse({
        groups: [
          { id: 'g1', name: 'A', deviceIds: ['dev-1'], sortOrder: 0 },
          { id: 'g2', name: 'B', deviceIds: [], sortOrder: 1 },
        ],
      }));

    let dispose!: () => void;
    const store = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createGroupStore();
    });
    store.setGroupExclusiveConflictModalOpen(true);

    const result = await store.resolveAndEnableGroupExclusiveDevices([
      { deviceId: 'dev-1', keepGroupId: 'g1' },
    ]);
    expect(result).toEqual({ ok: true });
    expect(store.groupExclusiveDevices()).toBe(true);
    expect(store.groupExclusiveConflictModalOpen()).toBe(false);
    expect(store.groupExclusiveConflicts()).toEqual([]);
    expect(store.groups()[0].deviceIds).toEqual(['dev-1']);
    dispose();
  });

  it('addDevicesToGroupDetailed 透传 moveFromOtherGroups 并返回冲突与部分加入明细', async () => {
    const authFetchMock = vi.mocked(authFetch);
    authFetchMock
      .mockResolvedValueOnce(makeJsonResponse({
        success: true,
        addedDeviceIds: ['dev-3'],
        alreadyInGroup: ['dev-2'],
        conflicts: [{ deviceId: 'dev-1', groupId: 'g1', groupName: 'A', message: '该设备已经加入 A 分组' }],
        exclusiveEnabled: true,
      }))
      .mockResolvedValueOnce(makeJsonResponse({
        groups: [
          { id: 'g1', name: 'A', deviceIds: ['dev-1'], sortOrder: 0 },
          { id: 'g2', name: 'B', deviceIds: ['dev-2', 'dev-3'], sortOrder: 1 },
        ],
      }));

    let dispose!: () => void;
    const store = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createGroupStore();
    });

    const result = await store.addDevicesToGroupDetailed('g2', ['dev-1', 'dev-2', 'dev-3'], {
      moveFromOtherGroups: false,
    });
    expect(result?.addedDeviceIds).toEqual(['dev-3']);
    expect(result?.conflicts).toHaveLength(1);
    expect(store.groupExclusiveDevices()).toBe(true);
    expect(authFetchMock).toHaveBeenNthCalledWith(1, '/api/groups/g2/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceIds: ['dev-1', 'dev-2', 'dev-3'] }),
    });
    dispose();
  });

  it('loadGroupSettings 读取 groupExclusiveDevices 且不会覆盖更新中的开关状态', async () => {
    const authFetchMock = vi.mocked(authFetch);
    const pendingSettings = deferred<Response>();
    authFetchMock
      .mockReturnValueOnce(pendingSettings.promise)
      .mockResolvedValueOnce(makeJsonResponse({ success: true, enabled: true, conflicts: [] }));

    let dispose!: () => void;
    const store = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createGroupStore();
    });

    const loadPromise = store.loadGroupSettings();
    await expect(store.requestToggleGroupExclusiveDevices(true)).resolves.toEqual({ ok: true });
    pendingSettings.resolve(makeJsonResponse({
      groupMultiSelect: true,
      groupSortLocked: true,
      groupExclusiveDevices: false,
    }));
    await loadPromise;

    expect(store.groupMultiSelect()).toBe(true);
    expect(store.groupSortLocked()).toBe(true);
    expect(store.groupExclusiveDevices()).toBe(true);
    dispose();
  });
});
