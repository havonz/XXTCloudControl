package main

import (
	"cmp"
	"log"
	"net/http"
	"slices"
	"strings"

	"github.com/gin-gonic/gin"
)

type groupExclusiveConflictGroup struct {
	GroupID   string `json:"groupId"`
	GroupName string `json:"groupName"`
}

type groupExclusiveConflict struct {
	DeviceID   string                        `json:"deviceId"`
	DeviceName string                        `json:"deviceName"`
	IP         string                        `json:"ip"`
	Port       int                           `json:"port"`
	Missing    bool                          `json:"missing"`
	Groups     []groupExclusiveConflictGroup `json:"groups"`
}

type groupExclusiveResolution struct {
	DeviceID    string `json:"deviceId"`
	KeepGroupID string `json:"keepGroupId"`
}

func groupDeviceMemberships(groups []GroupInfo, requested map[string]struct{}) map[string][]int {
	order := make([]int, len(groups))
	for i := range groups {
		order[i] = i
	}
	slices.SortStableFunc(order, func(i, j int) int {
		return cmp.Compare(groups[i].SortOrder, groups[j].SortOrder)
	})

	memberships := make(map[string][]int)
	seenGroups := make(map[string]bool, len(groups))
	for _, i := range order {
		group := groups[i]
		repeatedGroupID := seenGroups[group.ID]
		seenGroups[group.ID] = true
		for _, deviceID := range group.DeviceIDs {
			if deviceID == "" {
				continue
			}
			if _, wanted := requested[deviceID]; requested != nil && !wanted {
				continue
			}
			indices := memberships[deviceID]
			if len(indices) > 0 && indices[len(indices)-1] == i {
				continue
			}
			if repeatedGroupID && slices.ContainsFunc(indices, func(j int) bool { return groups[j].ID == group.ID }) {
				continue
			}
			memberships[deviceID] = append(indices, i)
		}
	}
	return memberships
}

func findGroupExclusiveConflicts(groups []GroupInfo) []groupExclusiveConflict {
	conflicts := make([]groupExclusiveConflict, 0)
	for deviceID, indices := range groupDeviceMemberships(groups, nil) {
		if len(indices) < 2 {
			continue
		}
		conflict := groupExclusiveConflict{
			DeviceID: deviceID,
			Groups:   make([]groupExclusiveConflictGroup, 0, len(indices)),
		}
		for _, i := range indices {
			group := groups[i]
			conflict.Groups = append(conflict.Groups, groupExclusiveConflictGroup{GroupID: group.ID, GroupName: group.Name})
		}
		conflicts = append(conflicts, conflict)
	}
	return conflicts
}

func snapshotGroupConflictDeviceMetadata(conflicts []groupExclusiveConflict) {
	mu.RLock()
	defer mu.RUnlock()
	for i := range conflicts {
		conflict := &conflicts[i]
		device, present := deviceTable[conflict.DeviceID]
		conflict.Missing = !present
		state, _ := device.(map[string]interface{})
		system, _ := state["system"].(map[string]interface{})
		conflict.DeviceName, _ = toString(system["name"])
		conflict.IP, _ = toString(system["ip"])
		conflict.Port, _ = toInt(system["port"])
	}
}

func describeGroupExclusiveConflicts(conflicts []groupExclusiveConflict) {
	if len(conflicts) == 0 {
		return
	}
	snapshotGroupConflictDeviceMetadata(conflicts)
	slices.SortFunc(conflicts, func(a, b groupExclusiveConflict) int {
		if a.Missing != b.Missing {
			if a.Missing {
				return 1
			}
			return -1
		}
		aName := strings.ToLower(cmp.Or(a.DeviceName, a.DeviceID))
		bName := strings.ToLower(cmp.Or(b.DeviceName, b.DeviceID))
		return cmp.Or(cmp.Compare(aName, bName), cmp.Compare(a.DeviceID, b.DeviceID))
	})
}

func writeGroupExclusiveConflict(c *gin.Context, conflicts []groupExclusiveConflict) {
	describeGroupExclusiveConflicts(conflicts)
	payload := localizedErrorPayload(c, messageSpec{Code: "error.group.exclusive_conflict"})
	payload["code"] = "group_exclusive_conflict"
	payload["enabled"] = false
	payload["conflicts"] = conflicts
	c.JSON(http.StatusConflict, payload)
}

func groupsGetExclusiveHandler(c *gin.Context) {
	appSettingsMu.RLock()
	deviceGroupsMu.RLock()
	enabled := appSettings.GroupExclusiveDevices
	conflicts := findGroupExclusiveConflicts(deviceGroups)
	deviceGroupsMu.RUnlock()
	appSettingsMu.RUnlock()

	describeGroupExclusiveConflicts(conflicts)
	c.JSON(http.StatusOK, gin.H{"enabled": enabled, "conflicts": conflicts})
}

func applyGroupExclusiveResolutions(groups []GroupInfo, resolutions []groupExclusiveResolution) (changed, valid bool) {
	if len(resolutions) == 0 {
		return false, true
	}

	keepByDevice := make(map[string]string, len(resolutions))
	requested := make(map[string]struct{}, len(resolutions))
	for _, resolution := range resolutions {
		// Legacy IDs can contain whitespace. Trimming them can resolve a different device.
		keepByDevice[resolution.DeviceID] = strings.TrimSpace(resolution.KeepGroupID)
		requested[resolution.DeviceID] = struct{}{}
	}
	memberships := groupDeviceMemberships(groups, requested)
	for deviceID, keepGroupID := range keepByDevice {
		indices := memberships[deviceID]
		if strings.TrimSpace(deviceID) == "" && len(indices) < 2 {
			return false, false
		}
		if keepGroupID != "" && !slices.ContainsFunc(indices, func(i int) bool { return groups[i].ID == keepGroupID }) {
			return false, false
		}
	}

	kept := make(map[string]bool, len(resolutions))
	for i := range groups {
		group := &groups[i]
		before := len(group.DeviceIDs)
		group.DeviceIDs = slices.DeleteFunc(group.DeviceIDs, func(deviceID string) bool {
			keepGroupID, resolved := keepByDevice[deviceID]
			if !resolved {
				return false
			}
			if keepGroupID == "" || keepGroupID != group.ID || kept[deviceID] {
				return true
			}
			kept[deviceID] = true
			return false
		})
		changed = changed || len(group.DeviceIDs) != before
	}
	return changed, true
}

func groupsSetExclusiveHandler(c *gin.Context) {
	var req struct {
		Enabled     *bool                      `json:"enabled"`
		Resolutions []groupExclusiveResolution `json:"resolutions"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Enabled == nil {
		jsonError(c, http.StatusBadRequest, "Invalid request body")
		return
	}

	appSettingsMu.Lock()
	settings := appSettings
	settings.GroupExclusiveDevices = *req.Enabled
	if !settings.GroupExclusiveDevices {
		err := saveAppSettingsSnapshot(settings)
		if err == nil {
			appSettings = settings
		}
		appSettingsMu.Unlock()
		if err != nil {
			jsonErrorWithDetail(c, http.StatusInternalServerError, "error.app_settings.save_failed", err.Error())
			return
		}
		c.JSON(http.StatusOK, gin.H{"success": true, "enabled": false, "conflicts": []groupExclusiveConflict{}})
		return
	}

	deviceGroupsMu.Lock()
	backupGroups := deviceGroups
	workingGroups := cloneGroupInfos(backupGroups)
	changed, valid := applyGroupExclusiveResolutions(workingGroups, req.Resolutions)
	if !valid {
		deviceGroupsMu.Unlock()
		appSettingsMu.Unlock()
		jsonError(c, http.StatusBadRequest, "error.group.exclusive_resolution_invalid")
		return
	}
	conflicts := findGroupExclusiveConflicts(workingGroups)
	if len(conflicts) > 0 {
		deviceGroupsMu.Unlock()
		appSettingsMu.Unlock()
		writeGroupExclusiveConflict(c, conflicts)
		return
	}
	if changed {
		if err := saveGroupsSnapshot(workingGroups); err != nil {
			deviceGroupsMu.Unlock()
			appSettingsMu.Unlock()
			jsonErrorWithDetail(c, http.StatusInternalServerError, "error.group.save_failed", err.Error())
			return
		}
	}
	if err := saveAppSettingsSnapshot(settings); err != nil {
		if changed {
			if restoreErr := saveGroupsSnapshot(backupGroups); restoreErr != nil {
				log.Printf("Failed to restore groups after app settings save failed: %v", restoreErr)
			}
		}
		deviceGroupsMu.Unlock()
		appSettingsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.app_settings.save_failed", err.Error())
		return
	}
	deviceGroups = workingGroups
	appSettings = settings
	deviceGroupsMu.Unlock()
	appSettingsMu.Unlock()
	c.JSON(http.StatusOK, gin.H{"success": true, "enabled": true, "conflicts": conflicts})
}
