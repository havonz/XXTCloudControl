import { batch, createSignal, createMemo, Accessor, Setter } from 'solid-js';
import type {
  AddDevicesToGroupResult,
  GroupExclusiveConflict,
  GroupExclusiveResolution,
  GroupInfo,
} from '../types';
import { authFetch } from './httpAuth';
import { getCurrentLocale, translate } from '../i18n';
import { localizeApiError } from '../utils/apiError';

class ApiRequestError extends Error {
  status: number;
  payload: unknown;

  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.payload = payload;
  }
}

// API functions for group operations
const api = async (url: string, options?: RequestInit) => {
  const response = await authFetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const message = localizeApiError(
      data,
      (key, vars) => translate(getCurrentLocale(), key, vars),
      `Request failed: ${response.status}`,
    ).message;
    throw new ApiRequestError(message, response.status, data);
  }
  return response.json();
};

function extractExclusiveConflictsFromError(error: unknown): GroupExclusiveConflict[] | null {
  if (!(error instanceof ApiRequestError) || error.status !== 409) return null;
  if (!error.payload || typeof error.payload !== 'object') return null;
  const payload = error.payload as Record<string, unknown>;
  if (payload.code !== 'group_exclusive_conflict' || !Array.isArray(payload.conflicts)) {
    return null;
  }
  return payload.conflicts as GroupExclusiveConflict[];
}

export interface ToggleGroupExclusiveResult {
  ok: boolean;
  conflictModalOpened?: boolean;
  error?: string;
}

export interface ResolveGroupExclusiveResult {
  ok: boolean;
  refreshedConflicts?: GroupExclusiveConflict[];
  error?: string;
}

export interface GroupStoreState {
  groups: Accessor<GroupInfo[]>;
  setGroups: Setter<GroupInfo[]>;
  checkedGroups: Accessor<Set<string>>;
  setCheckedGroups: Setter<Set<string>>;
  groupMultiSelect: Accessor<boolean>;
  setGroupMultiSelect: (value: boolean) => void;
  visibleDeviceIds: Accessor<Set<string> | null>;
  
  // Drag-sort state
  draggingGroupId: Accessor<string>;
  setDraggingGroupId: Setter<string>;
  dragOverGroupId: Accessor<string>;
  setDragOverGroupId: Setter<string>;
  dragOverListEnd: Accessor<boolean>;
  setDragOverListEnd: Setter<boolean>;
  groupSortLocked: Accessor<boolean>;
  setGroupSortLocked: (value: boolean) => void;
  groupExclusiveDevices: Accessor<boolean>;
  groupExclusiveBusy: Accessor<boolean>;
  groupExclusiveConflicts: Accessor<GroupExclusiveConflict[]>;
  groupExclusiveConflictModalOpen: Accessor<boolean>;
  setGroupExclusiveConflictModalOpen: Setter<boolean>;
  requestToggleGroupExclusiveDevices: (nextEnabled: boolean) => Promise<ToggleGroupExclusiveResult>;
  resolveAndEnableGroupExclusiveDevices: (resolutions: GroupExclusiveResolution[]) => Promise<ResolveGroupExclusiveResult>;
  
  // Actions
  loadGroups: () => Promise<boolean>;
  loadGroupSettings: () => Promise<void>;
  createGroup: (name: string) => Promise<boolean>;
  renameGroup: (groupId: string, name: string) => Promise<boolean>;
  deleteGroup: (groupId: string) => Promise<boolean>;
  addDevicesToGroup: (groupId: string, deviceIds: string[], options?: { moveFromOtherGroups?: boolean }) => Promise<boolean>;
  addDevicesToGroupDetailed: (groupId: string, deviceIds: string[], options?: { moveFromOtherGroups?: boolean }) => Promise<AddDevicesToGroupResult | null>;
  removeDevicesFromGroup: (groupId: string, deviceIds: string[]) => Promise<boolean>;
  toggleGroupChecked: (groupId: string) => void;
  bindScriptToGroup: (groupId: string, scriptPath: string) => Promise<boolean>;
  reorderGroups: (order: string[]) => Promise<boolean>;
  // 获取选中分组的绑定脚本信息
  getPreferredGroupScript: () => { scriptPath: string; groupId: string } | null;
  // 返回需要选中的设备ID列表
  getDevicesForCheckedGroups: (allDeviceIds: string[]) => Set<string>;
  // 获取按分组分配的设备列表（用于分组启动）
  getGroupedDevicesForLaunch: (selectedDeviceIds: string[]) => GroupLaunchInfo[];
}

// 分组启动信息
export type GroupLaunchInfo = {
  groupId: string;
  groupName: string;
  scriptPath: string | undefined;
  deviceIds: string[];
};

export function createGroupStore(): GroupStoreState {
  let confirmedRemovalRevision = 0;
  let nextGroupLoadRequest = 0;
  let lastAppliedGroupLoadRequest = 0;
  let exclusiveRevision = 0;
  const activeGroupLoads = new Map<number, number>();
  const confirmedRemovalRevisions = new Map<string, Map<string, number>>();
  const [groups, setGroups] = createSignal<GroupInfo[]>([]);
  const [checkedGroups, setCheckedGroups] = createSignal<Set<string>>(new Set(['__all__']));
  const [groupMultiSelect, setGroupMultiSelectVal] = createSignal(false); // Default: 不允许多选分组
  
  // Drag-sort state signals
  const [draggingGroupId, setDraggingGroupId] = createSignal<string>('');
  const [dragOverGroupId, setDragOverGroupId] = createSignal<string>('');
  const [dragOverListEnd, setDragOverListEnd] = createSignal(false);
  const [groupSortLocked, setGroupSortLocked] = createSignal(false); // Default: 不锁定排序

  // Exclusive device-group mode signals
  const [groupExclusiveDevices, setGroupExclusiveDevices] = createSignal(false);
  const [groupExclusiveBusy, setGroupExclusiveBusy] = createSignal(false);
  const [groupExclusiveConflicts, setGroupExclusiveConflicts] = createSignal<GroupExclusiveConflict[]>([]);
  const [groupExclusiveConflictModalOpen, setGroupExclusiveConflictModalOpen] = createSignal(false);

  const groupById = createMemo(() => {
    const map = new Map<string, GroupInfo>();
    for (const group of groups()) {
      map.set(group.id, group);
    }
    return map;
  });

  // Compute visible device IDs based on checked groups
  const visibleDeviceIds = createMemo<Set<string> | null>(() => {
    const checked = checkedGroups();
    if (checked.has('__all__')) return null; // Show all devices
    
    const result = new Set<string>();
    const map = groupById();
    
    for (const gid of checked) {
      const group = map.get(gid);
      if (group?.deviceIds) {
        for (const deviceId of group.deviceIds) {
          if (deviceId) result.add(deviceId);
        }
      }
    }
    return result;
  });

  // Get devices that should be selected based on checked groups
  // Parameters:
  // - allDeviceIds: list of all available device IDs
  // - isMultiSelect: whether multi-select mode is enabled
  // - changedGroupId: the group that was just toggled (optional, for incremental updates)
  const getDevicesForCheckedGroups = (allDeviceIds: string[]): Set<string> => {
    const checked = checkedGroups();
    const isMultiSelect = groupMultiSelect();
    const result = new Set<string>();
    
    if (isMultiSelect) {
      // Multi-select mode:
      // - "所有设备" doesn't affect selection at all
      // - Only specific groups affect selection
      const map = groupById();
      
      for (const gid of checked) {
        if (gid === '__all__') continue; // Skip "所有设备" - it doesn't affect selection in multi-select mode
        const group = map.get(gid);
        if (group?.deviceIds) {
          for (const deviceId of group.deviceIds) {
            if (deviceId) result.add(deviceId);
          }
        }
      }
    } else {
      // Single-select mode:
      // - Selecting any group shows and selects ALL devices in that group
      if (checked.has('__all__')) {
        // "所有设备" is selected - select all devices
        for (const id of allDeviceIds) {
          result.add(id);
        }
      } else {
        // A specific group is selected - select all its devices
        const map = groupById();
        for (const gid of checked) {
          const group = map.get(gid);
          if (group?.deviceIds) {
            for (const deviceId of group.deviceIds) {
              if (deviceId) result.add(deviceId);
            }
          }
        }
      }
    }
    return result;
  };

  // Get the first checked group's bound script (by sortOrder)
  const getPreferredGroupScript = (): { scriptPath: string; groupId: string } | null => {
    const checked = checkedGroups();
    if (checked.has('__all__')) return null;
    
    // Groups are already sorted by sortOrder
    const groupList = groups();
    for (const group of groupList) {
      if (checked.has(group.id) && group.scriptPath?.trim()) {
        return { scriptPath: group.scriptPath.trim(), groupId: group.id };
      }
    }
    return null;
  };

  // 获取按分组分配的设备列表（用于分组启动）
  // 规则：
  // 1. 如果选中“所有设备”，返回空数组（使用全局配置）
  // 2. 按分组 sortOrder 排序，每个设备只分配给第一个包含它的被选中分组
  // 3. 返回每个分组及其分配到的设备列表
  const getGroupedDevicesForLaunch = (selectedDeviceIds: string[]): GroupLaunchInfo[] => {
    const checked = checkedGroups();
    if (checked.has('__all__')) return []; // 使用全局配置
    
    const selectedSet = new Set(selectedDeviceIds);
    const assignedDevices = new Set<string>(); // 跟踪已分配设备
    const result: GroupLaunchInfo[] = [];
    
    // 分组已按 sortOrder 排序
    const groupList = groups();
    
    for (const group of groupList) {
      if (!checked.has(group.id)) continue;
      
      // 收集属于该分组且未被分配的设备
      const groupDevices: string[] = [];
      for (const deviceId of group.deviceIds || []) {
        if (deviceId && selectedSet.has(deviceId) && !assignedDevices.has(deviceId)) {
          groupDevices.push(deviceId);
          assignedDevices.add(deviceId);
        }
      }
      
      // 只有有设备成员才加入结果
      if (groupDevices.length > 0) {
        result.push({
          groupId: group.id,
          groupName: group.name,
          scriptPath: group.scriptPath?.trim() || undefined,
          deviceIds: groupDevices
        });
      }
    }
    
    return result;
  };

  // Load groups from server
  const loadGroups = async (): Promise<boolean> => {
    const requestRevision = ++nextGroupLoadRequest;
    const removalRevisionAtStart = confirmedRemovalRevision;
    activeGroupLoads.set(requestRevision, removalRevisionAtStart);

    try {
      const data = await api('/api/groups');
      if (!Array.isArray(data.groups)) return false;

      // 只拒绝已经被更新响应取代的结果；后发请求失败时，较早的有效响应仍可使用。
      if (requestRevision < lastAppliedGroupLoadRequest) return false;

      // 请求发出后确认的删除必须覆盖该请求携带的旧成员快照。
      const loadedGroups = (data.groups as GroupInfo[]).map((group) => {
        const groupRemovals = confirmedRemovalRevisions.get(group.id);
        if (!groupRemovals) return group;

        const deviceIds = (group.deviceIds || []).filter((deviceId) => (
          (groupRemovals.get(deviceId) || 0) <= removalRevisionAtStart
        ));
        return deviceIds.length === (group.deviceIds?.length || 0) ? group : { ...group, deviceIds };
      });

      setGroups(loadedGroups);
      lastAppliedGroupLoadRequest = requestRevision;
      return true;
    } catch (error) {
      console.error('Failed to load groups:', error);
      return false;
    } finally {
      activeGroupLoads.delete(requestRevision);
      const activeStartRevisions = Array.from(activeGroupLoads.values());
      const oldestActiveStartRevision = activeStartRevisions.length > 0
        ? Math.min(...activeStartRevisions)
        : Number.POSITIVE_INFINITY;
      for (const [groupId, groupRemovals] of confirmedRemovalRevisions) {
        for (const [deviceId, revision] of groupRemovals) {
          if (oldestActiveStartRevision >= revision) groupRemovals.delete(deviceId);
        }
        if (groupRemovals.size === 0) confirmedRemovalRevisions.delete(groupId);
      }
    }
  };

  // Create a new group
  const createGroup = async (name: string): Promise<boolean> => {
    try {
      const data = await api('/api/groups', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      if (data.success) {
        await loadGroups();
        return true;
      }
      return false;
    } catch (error) {
      console.error('Failed to create group:', error);
      return false;
    }
  };

  // Rename a group
  const renameGroup = async (groupId: string, name: string): Promise<boolean> => {
    try {
      const data = await api(`/api/groups/${groupId}`, {
        method: 'PUT',
        body: JSON.stringify({ name }),
      });
      if (data.success) {
        await loadGroups();
        return true;
      }
      return false;
    } catch (error) {
      console.error('Failed to rename group:', error);
      return false;
    }
  };

  // Delete a group
  const deleteGroup = async (groupId: string): Promise<boolean> => {
    try {
      const data = await api(`/api/groups/${groupId}`, {
        method: 'DELETE',
      });
      if (data.success) {
        // Remove from checked groups if needed
        const newChecked = new Set(checkedGroups());
        newChecked.delete(groupId);
        if (newChecked.size === 0) newChecked.add('__all__');
        setCheckedGroups(newChecked);
        await loadGroups();
        return true;
      }
      return false;
    } catch (error) {
      console.error('Failed to delete group:', error);
      return false;
    }
  };

  // Add devices to a group (detailed result for exclusive-mode conflict reporting)
  const addDevicesToGroupDetailed = async (
    groupId: string,
    deviceIds: string[],
    options?: { moveFromOtherGroups?: boolean },
  ): Promise<AddDevicesToGroupResult | null> => {
    try {
      const payload: { deviceIds: string[]; moveFromOtherGroups?: boolean } = { deviceIds };
      if (options?.moveFromOtherGroups) {
        payload.moveFromOtherGroups = true;
      }
      const data = await api(`/api/groups/${groupId}/devices`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (data && data.success !== false) {
        await loadGroups();
        const result: AddDevicesToGroupResult = {
          success: true,
          addedDeviceIds: Array.isArray(data.addedDeviceIds) ? data.addedDeviceIds : [],
          alreadyInGroup: Array.isArray(data.alreadyInGroup) ? data.alreadyInGroup : undefined,
          movedFromGroups: data.movedFromGroups && typeof data.movedFromGroups === 'object' ? data.movedFromGroups : undefined,
          conflicts: Array.isArray(data.conflicts) ? data.conflicts : undefined,
          exclusiveEnabled: typeof data.exclusiveEnabled === 'boolean' ? data.exclusiveEnabled : groupExclusiveDevices(),
        };
        if (typeof data.exclusiveEnabled === 'boolean' && data.exclusiveEnabled !== groupExclusiveDevices()) {
          exclusiveRevision++;
          setGroupExclusiveDevices(data.exclusiveEnabled);
        }
        return result;
      }
      return null;
    } catch (error) {
      console.error('Failed to add devices to group:', error);
      return null;
    }
  };

  // Add devices to a group
  const addDevicesToGroup = async (
    groupId: string,
    deviceIds: string[],
    options?: { moveFromOtherGroups?: boolean },
  ): Promise<boolean> => {
    const result = await addDevicesToGroupDetailed(groupId, deviceIds, options);
    return result !== null;
  };

  // Remove devices from a group
  const removeDevicesFromGroup = async (groupId: string, deviceIds: string[]): Promise<boolean> => {
    try {
      const data = await api(`/api/groups/${groupId}/devices`, {
        method: 'DELETE',
        body: JSON.stringify({ deviceIds }),
      });
      if (data.success) {
        const removalRevision = ++confirmedRemovalRevision;
        const removedDeviceIds = new Set(deviceIds);
        const hasOlderActiveLoad = Array.from(activeGroupLoads.values()).some((startRevision) => (
          startRevision < removalRevision
        ));
        if (hasOlderActiveLoad) {
          let groupRemovals = confirmedRemovalRevisions.get(groupId);
          if (!groupRemovals) {
            groupRemovals = new Map<string, number>();
            confirmedRemovalRevisions.set(groupId, groupRemovals);
          }
          for (const deviceId of removedDeviceIds) {
            groupRemovals.set(deviceId, removalRevision);
          }
        }
        setGroups((currentGroups) => currentGroups.map((group) => (
          group.id === groupId
            ? { ...group, deviceIds: (group.deviceIds || []).filter((id) => !removedDeviceIds.has(id)) }
            : group
        )));
        return true;
      }
      return false;
    } catch (error) {
      console.error('Failed to remove devices from group:', error);
      return false;
    }
  };

  // Toggle group checked state
  const toggleGroupChecked = (groupId: string) => {
    const prev = new Set(checkedGroups());
    let next: Set<string>;

    if (groupMultiSelect()) {
      next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      // If unchecking all groups, default to __all__
      if (next.size === 0) next.add('__all__');
      // Allow __all__ to coexist with other groups in multi-select mode
    } else {
      // Single select mode
      if (groupId === '__all__') {
        next = new Set(['__all__']);
      } else {
        const onlyThisSelected = prev.size === 1 && prev.has(groupId);
        next = onlyThisSelected ? new Set(['__all__']) : new Set([groupId]);
      }
    }
    setCheckedGroups(next);
  };

  const setGroupMultiSelect = (value: boolean) => {
    const prev = groupMultiSelect();
    if (prev === value) return;
    
    setGroupMultiSelectVal(value);
    
    // If disabling multi-select, reset to __all__ if multiple selected
    if (!value) {
      const checked = Array.from(checkedGroups()).filter(id => id !== '__all__');
      if (checked.length > 1) {
        setCheckedGroups(new Set(['__all__']));
      } else if (checked.length === 1) {
        setCheckedGroups(new Set([checked[0]]));
      } else {
        setCheckedGroups(new Set(['__all__']));
      }
    }
    
    // Save to backend
    saveGroupSettings({ groupMultiSelect: value });
  };

  const setGroupSortLockedWithSave = (value: boolean) => {
    setGroupSortLocked(value);
    // Save to backend
    saveGroupSettings({ groupSortLocked: value });
  };

  // Save group settings to backend
  const saveGroupSettings = async (settings: { groupMultiSelect?: boolean; groupSortLocked?: boolean }) => {
    try {
      await api('/api/app-settings', {
        method: 'POST',
        body: JSON.stringify(settings),
      });
    } catch (error) {
      console.error('Failed to save group settings:', error);
    }
  };

  const requestToggleGroupExclusiveDevices = async (nextEnabled: boolean): Promise<ToggleGroupExclusiveResult> => {
    if (groupExclusiveBusy()) return { ok: false };
    setGroupExclusiveBusy(true);
    try {
      const data = await api('/api/groups/exclusive', {
        method: 'PUT',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      exclusiveRevision++;
      batch(() => {
        setGroupExclusiveDevices(Boolean(data.enabled));
        setGroupExclusiveConflicts([]);
        setGroupExclusiveConflictModalOpen(false);
      });
      return { ok: true };
    } catch (error) {
      const conflicts = extractExclusiveConflictsFromError(error);
      if (nextEnabled && conflicts && conflicts.length > 0) {
        batch(() => {
          setGroupExclusiveConflicts(conflicts);
          setGroupExclusiveConflictModalOpen(true);
        });
        return { ok: false, conflictModalOpened: true };
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to update group exclusive mode:', error);
      return { ok: false, error: message };
    } finally {
      setGroupExclusiveBusy(false);
    }
  };

  const resolveAndEnableGroupExclusiveDevices = async (
    resolutions: GroupExclusiveResolution[],
  ): Promise<ResolveGroupExclusiveResult> => {
    if (groupExclusiveBusy()) return { ok: false };
    setGroupExclusiveBusy(true);
    try {
      const data = await api('/api/groups/exclusive', {
        method: 'PUT',
        body: JSON.stringify({ enabled: true, resolutions }),
      });
      exclusiveRevision++;
      await loadGroups();
      batch(() => {
        setGroupExclusiveDevices(Boolean(data.enabled));
        setGroupExclusiveConflicts([]);
        setGroupExclusiveConflictModalOpen(false);
      });
      return { ok: true };
    } catch (error) {
      const conflicts = extractExclusiveConflictsFromError(error);
      if (conflicts && conflicts.length > 0) {
        setGroupExclusiveConflicts(conflicts);
        void loadGroups();
        return { ok: false, refreshedConflicts: conflicts };
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to resolve group exclusive conflicts:', error);
      return { ok: false, error: message };
    } finally {
      setGroupExclusiveBusy(false);
    }
  };

  // Load group settings from backend
  const loadGroupSettings = async () => {
    const exclusiveAtStart = exclusiveRevision;
    try {
      const data = await api('/api/app-settings');
      if (typeof data.groupMultiSelect === 'boolean') {
        setGroupMultiSelectVal(data.groupMultiSelect);
      }
      if (typeof data.groupSortLocked === 'boolean') {
        setGroupSortLocked(data.groupSortLocked);
      }
      if (typeof data.groupExclusiveDevices === 'boolean' && exclusiveAtStart === exclusiveRevision) {
        setGroupExclusiveDevices(data.groupExclusiveDevices);
      }
    } catch (error) {
      console.error('Failed to load group settings:', error);
    }
  };

  const bindScriptToGroup = async (groupId: string, scriptPath: string): Promise<boolean> => {
    try {
      const data = await api(`/api/groups/${groupId}/script`, {
        method: 'PUT',
        body: JSON.stringify({ scriptPath }),
      });
      if (data.success) {
        await loadGroups();
        return true;
      }
      return false;
    } catch (error) {
      console.error('Failed to bind script to group:', error);
      return false;
    }
  };

  const reorderGroups = async (order: string[]): Promise<boolean> => {
    try {
      const data = await api('/api/groups/reorder', {
        method: 'PUT',
        body: JSON.stringify({ order }),
      });
      return data.success === true;
    } catch (error) {
      console.error('Failed to reorder groups:', error);
      return false;
    }
  };

  return {
    groups,
    setGroups,
    checkedGroups,
    setCheckedGroups,
    groupMultiSelect,
    setGroupMultiSelect,
    visibleDeviceIds,
    draggingGroupId,
    setDraggingGroupId,
    dragOverGroupId,
    setDragOverGroupId,
    dragOverListEnd,
    setDragOverListEnd,
    groupSortLocked,
    setGroupSortLocked: setGroupSortLockedWithSave,
    groupExclusiveDevices,
    groupExclusiveBusy,
    groupExclusiveConflicts,
    groupExclusiveConflictModalOpen,
    setGroupExclusiveConflictModalOpen,
    requestToggleGroupExclusiveDevices,
    resolveAndEnableGroupExclusiveDevices,
    loadGroups,
    loadGroupSettings,
    createGroup,
    renameGroup,
    deleteGroup,
    addDevicesToGroup,
    addDevicesToGroupDetailed,
    removeDevicesFromGroup,
    toggleGroupChecked,
    bindScriptToGroup,
    reorderGroups,
    getPreferredGroupScript,
    getDevicesForCheckedGroups,
    getGroupedDevicesForLaunch,
  };
}
