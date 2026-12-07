// Device grouping types

export interface GroupInfo {
  id: string;
  name: string;
  deviceIds: string[];
  sortOrder: number;
  scriptPath?: string;
}

export interface GroupExclusiveConflictGroup {
  groupId: string;
  groupName: string;
}

export interface GroupExclusiveConflict {
  deviceId: string;
  deviceName?: string;
  ip?: string;
  port?: number;
  missing?: boolean;
  groups: GroupExclusiveConflictGroup[];
}

export interface GroupExclusiveResolution {
  deviceId: string;
  keepGroupId: string;
}

export interface GroupExclusiveStatusResponse {
  enabled: boolean;
  conflicts: GroupExclusiveConflict[];
}

export interface GroupDeviceMembershipConflict {
  deviceId: string;
  groupId: string;
  groupName: string;
  message?: string;
}

export interface AddDevicesToGroupResult {
  success?: boolean;
  addedDeviceIds: string[];
  alreadyInGroup?: string[];
  movedFromGroups?: Record<string, string>;
  conflicts?: GroupDeviceMembershipConflict[];
  exclusiveEnabled: boolean;
}
