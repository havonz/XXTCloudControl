// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import type { GroupExclusiveConflict, GroupInfo } from '../../types';
import { ToastProvider } from '../ToastContext';
import GroupExclusiveConflictModal from '../GroupExclusiveConflictModal';
import AddToGroupModal from '../AddToGroupModal';

vi.mock('../../i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('GroupExclusiveConflictModal & AddToGroupModal exclusive flow', () => {
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.innerHTML = '';
  });

  it('冲突处理弹窗支持单选保留分组、一键移出离线设备并原子提交', async () => {
    const conflicts: GroupExclusiveConflict[] = [
      {
        deviceId: 'dev-1',
        deviceName: 'iPhone A',
        ip: '192.168.1.10',
        port: 46952,
        missing: false,
        groups: [
          { groupId: 'g1', groupName: '分组A' },
          { groupId: 'g2', groupName: '分组B' },
        ],
      },
      {
        deviceId: 'dev-offline',
        missing: true,
        groups: [
          { groupId: 'g1', groupName: '分组A' },
          { groupId: 'g3', groupName: '分组C' },
        ],
      },
    ];
    const [open, setOpen] = createSignal(true);
    const [conflictSignal] = createSignal(conflicts);
    const [busy] = createSignal(false);
    const resolveAndEnable = vi.fn().mockResolvedValue({ ok: true });

    const container = document.createElement('div');
    document.body.appendChild(container);
    dispose = render(() => (
      <ToastProvider>
        <GroupExclusiveConflictModal
          open={open()}
          onOpenChange={setOpen}
          groupStore={{
            groupExclusiveConflicts: conflictSignal,
            groupExclusiveBusy: busy,
            resolveAndEnableGroupExclusiveDevices: resolveAndEnable,
          }}
        />
      </ToastProvider>
    ), container);
    await flush();

    // 渲染离线设备标签，且未全部处理完前确认按钮不可点
    expect(container.textContent).toContain('group.exclusive.missing_device_tag');
    const applyButton = Array.from(container.querySelectorAll('button')).find(
      btn => btn.textContent?.includes('group.exclusive.apply_and_enable'),
    ) as HTMLButtonElement;
    expect(applyButton).toBeTruthy();
    expect(applyButton.disabled).toBe(true);

    // 为 dev-1 点选「分组B」
    const dev1GroupBChip = Array.from(container.querySelectorAll('button[role="radio"]')).find(
      btn => btn.textContent?.includes('分组B'),
    ) as HTMLButtonElement;
    dev1GroupBChip.click();
    await flush();
    expect(applyButton.disabled).toBe(true);

    // 一键移出离线设备
    const cleanMissingBtn = Array.from(container.querySelectorAll('button')).find(
      btn => btn.textContent?.includes('group.exclusive.action_clean_missing'),
    ) as HTMLButtonElement;
    cleanMissingBtn.click();
    await flush();
    expect(applyButton.disabled).toBe(false);

    // 提交后应传递两台设备的完整决策
    applyButton.click();
    await flush();
    expect(resolveAndEnable).toHaveBeenCalledWith([
      { deviceId: 'dev-1', keepGroupId: 'g2' },
      { deviceId: 'dev-offline', keepGroupId: '' },
    ]);
  });

  it('冲突处理弹窗支持自定义多分组优先级排序、实时预览与仅处理待选择项', async () => {
    const conflicts: GroupExclusiveConflict[] = [
      {
        deviceId: 'dev-1',
        deviceName: 'Phone 1',
        groups: [
          { groupId: 'g1', groupName: '分组A' },
          { groupId: 'g2', groupName: '分组B' },
        ],
      },
      {
        deviceId: 'dev-2',
        deviceName: 'Phone 2',
        groups: [
          { groupId: 'g1', groupName: '分组A' },
          { groupId: 'g3', groupName: '分组C' },
        ],
      },
      {
        deviceId: 'dev-3',
        deviceName: 'Phone 3',
        groups: [
          { groupId: 'g2', groupName: '分组B' },
          { groupId: 'g3', groupName: '分组C' },
        ],
      },
    ];
    const [open, setOpen] = createSignal(true);
    const [conflictSignal] = createSignal(conflicts);
    const [busy] = createSignal(false);
    const [groups] = createSignal<GroupInfo[]>([
      { id: 'g1', name: '分组A', deviceIds: ['dev-1', 'dev-2'], sortOrder: 0 },
      { id: 'g2', name: '分组B', deviceIds: ['dev-1', 'dev-3'], sortOrder: 1 },
      { id: 'g3', name: '分组C', deviceIds: ['dev-2', 'dev-3'], sortOrder: 2 },
    ]);
    const resolveAndEnable = vi.fn().mockResolvedValue({ ok: true });

    const container = document.createElement('div');
    document.body.appendChild(container);
    dispose = render(() => (
      <ToastProvider>
        <GroupExclusiveConflictModal
          open={open()}
          onOpenChange={setOpen}
          groupStore={{
            groups,
            groupExclusiveConflicts: conflictSignal,
            groupExclusiveBusy: busy,
            resolveAndEnableGroupExclusiveDevices: resolveAndEnable,
          }}
        />
      </ToastProvider>
    ), container);
    await flush();

    // 展开自定义分组优先级面板
    const priorityTrigger = Array.from(container.querySelectorAll('button')).find(
      btn => btn.textContent?.includes('group.exclusive.action_priority_order'),
    ) as HTMLButtonElement;
    expect(priorityTrigger).toBeTruthy();
    priorityTrigger.click();
    await flush();

    const readPriorityItems = () => Array.from(container.querySelectorAll('[role="listitem"]'));
    expect(readPriorityItems().map(el => el.textContent)).toEqual([
      expect.stringContaining('分组A'),
      expect.stringContaining('分组B'),
      expect.stringContaining('分组C'),
    ]);

    // 将第 3 项「分组C」置顶 -> 顺序变为 C > A > B
    const moveTopButtons = Array.from(
      container.querySelectorAll('button[aria-label="group.exclusive.priority_move_top"]'),
    ) as HTMLButtonElement[];
    moveTopButtons[2].click();
    await flush();

    const itemsAfterTop = readPriorityItems();
    expect(itemsAfterTop[0].textContent).toContain('分组C');
    expect(itemsAfterTop[0].textContent).toContain('group.exclusive.priority_preview_keep:{"n":2}');
    expect(itemsAfterTop[1].textContent).toContain('分组A');
    expect(itemsAfterTop[1].textContent).toContain('group.exclusive.priority_preview_keep:{"n":1}');

    // 先手动决定 dev-1 保留分组B，再勾选“仅应用于待处理设备”
    const dev1GroupBChip = Array.from(container.querySelectorAll('button[role="radio"]')).find(
      btn => btn.textContent?.includes('分组B'),
    ) as HTMLButtonElement;
    dev1GroupBChip.click();
    await flush();

    const onlyPendingCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    onlyPendingCheckbox.checked = true;
    onlyPendingCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    const applyPriorityBtn = Array.from(container.querySelectorAll('button')).find(
      btn => btn.textContent?.includes('group.exclusive.priority_apply:{"n":2}'),
    ) as HTMLButtonElement;
    expect(applyPriorityBtn).toBeTruthy();
    applyPriorityBtn.click();
    await flush();

    const applyButton = Array.from(container.querySelectorAll('button')).find(
      btn => btn.textContent?.includes('group.exclusive.apply_and_enable'),
    ) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(false);
    applyButton.click();
    await flush();

    expect(resolveAndEnable).toHaveBeenCalledWith([
      { deviceId: 'dev-1', keepGroupId: 'g2' },
      { deviceId: 'dev-2', keepGroupId: 'g3' },
      { deviceId: 'dev-3', keepGroupId: 'g3' },
    ]);
  });

  it('AddToGroupModal 在独占模式下支持移动勾选与目标变更重置', async () => {
    const [open, setOpen] = createSignal(true);
    const [groups, setGroups] = createSignal<GroupInfo[]>([
      { id: 'g1', name: '分组A', deviceIds: ['dev-1'], sortOrder: 0 },
      { id: 'g2', name: '分组B', deviceIds: ['dev-2'], sortOrder: 1 },
    ]);
    const onAddToGroup = vi.fn().mockResolvedValue(true);

    const container = document.createElement('div');
    document.body.appendChild(container);
    dispose = render(() => (
      <AddToGroupModal
        open={open()}
        onClose={() => setOpen(false)}
        groups={groups()}
        selectedDeviceCount={2}
        selectedDeviceIds={['dev-1', 'dev-2']}
        groupExclusiveDevices={true}
        onAddToGroup={onAddToGroup}
      />
    ), container);
    await flush();

    // 默认选中 g1 时，dev-2 在 g2 中，应提示 1 台冲突
    expect(container.textContent).toContain('group.exclusive.skip_hint:{"n":1}');

    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(container.textContent).toContain('group.exclusive.move_hint:{"n":1}');

    // 当同目标仍存在且只是成员刷新时，不重置移动勾选
    setGroups([
      { id: 'g1', name: '分组A', deviceIds: ['dev-1', 'dev-3'], sortOrder: 0 },
      { id: 'g2', name: '分组B', deviceIds: ['dev-2'], sortOrder: 1 },
    ]);
    await flush();
    expect(checkbox.checked).toBe(true);

    // 当原目标分组消失导致自动改选其它分组时，必须重置移动勾选
    setGroups([
      { id: 'g2', name: '分组B', deviceIds: ['dev-2'], sortOrder: 0 },
    ]);
    await flush();
    expect(checkbox.checked).toBe(false);

    // 重新勾选后提交，应携带 moveFromOtherGroups: true
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    const submitBtn = Array.from(container.querySelectorAll('button')).find(
      btn => btn.textContent?.trim() === 'common.add',
    ) as HTMLButtonElement;
    submitBtn.click();
    await flush();

    expect(onAddToGroup).toHaveBeenCalledWith('g2', { moveFromOtherGroups: true });
  });
});
