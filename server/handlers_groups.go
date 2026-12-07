package main

import (
	"cmp"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// generateGroupID generates a unique group ID
func generateGroupID() string {
	return fmt.Sprintf("g%d", time.Now().UnixNano())
}

// groupsListHandler handles GET /api/groups
func groupsListHandler(c *gin.Context) {
	deviceGroupsMu.RLock()
	defer deviceGroupsMu.RUnlock()
	c.JSON(http.StatusOK, gin.H{"groups": deviceGroups})
}

// groupsCreateHandler handles POST /api/groups
func groupsCreateHandler(c *gin.Context) {
	var req struct {
		Name string `json:"name"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "Invalid request body")
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		jsonError(c, http.StatusBadRequest, "Group name cannot be empty")
		return
	}

	deviceGroupsMu.Lock()
	backupGroups := cloneGroupInfos(deviceGroups)

	newGroup := GroupInfo{
		ID:        generateGroupID(),
		Name:      name,
		DeviceIDs: []string{},
		SortOrder: len(deviceGroups),
	}
	deviceGroups = append(deviceGroups, newGroup)
	if err := saveGroupsSnapshot(deviceGroups); err != nil {
		deviceGroups = backupGroups
		deviceGroupsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.group.save_failed", err.Error())
		return
	}
	deviceGroupsMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"success": true, "group": newGroup})
}

// groupsUpdateHandler handles PUT /api/groups/:id
func groupsUpdateHandler(c *gin.Context) {
	groupID := c.Param("id")
	var req struct {
		Name string `json:"name"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "Invalid request body")
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		jsonError(c, http.StatusBadRequest, "Group name cannot be empty")
		return
	}

	deviceGroupsMu.Lock()
	backupGroups := cloneGroupInfos(deviceGroups)

	found := false
	for i := range deviceGroups {
		if deviceGroups[i].ID == groupID {
			deviceGroups[i].Name = name
			found = true
			break
		}
	}

	if !found {
		deviceGroupsMu.Unlock()
		jsonError(c, http.StatusNotFound, "Group not found")
		return
	}
	if err := saveGroupsSnapshot(deviceGroups); err != nil {
		deviceGroups = backupGroups
		deviceGroupsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.group.save_failed", err.Error())
		return
	}
	deviceGroupsMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// groupsDeleteHandler handles DELETE /api/groups/:id
func groupsDeleteHandler(c *gin.Context) {
	groupID := c.Param("id")

	deviceGroupsMu.Lock()
	backupGroups := cloneGroupInfos(deviceGroups)

	found := false
	newGroups := make([]GroupInfo, 0, len(deviceGroups))
	for _, g := range deviceGroups {
		if g.ID != groupID {
			newGroups = append(newGroups, g)
		} else {
			found = true
		}
	}

	if !found {
		deviceGroupsMu.Unlock()
		jsonError(c, http.StatusNotFound, "Group not found")
		return
	}

	deviceGroups = newGroups
	if err := saveGroupsSnapshot(deviceGroups); err != nil {
		deviceGroups = backupGroups
		deviceGroupsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.group.save_failed", err.Error())
		return
	}
	deviceGroupsMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// groupsReorderHandler handles PUT /api/groups/reorder
func groupsReorderHandler(c *gin.Context) {
	var req struct {
		Order []string `json:"order"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "Invalid request body")
		return
	}

	if len(req.Order) == 0 {
		jsonError(c, http.StatusBadRequest, "Order cannot be empty")
		return
	}

	deviceGroupsMu.Lock()
	if len(req.Order) != len(deviceGroups) {
		deviceGroupsMu.Unlock()
		jsonError(c, http.StatusBadRequest, "Order must include all groups")
		return
	}

	groupByID := make(map[string]GroupInfo, len(deviceGroups))
	for _, group := range deviceGroups {
		groupByID[group.ID] = group
	}
	seen := make(map[string]struct{}, len(req.Order))
	reorderedGroups := make([]GroupInfo, 0, len(req.Order))
	for i, id := range req.Order {
		if _, exists := seen[id]; exists {
			deviceGroupsMu.Unlock()
			jsonError(c, http.StatusBadRequest, "Order contains duplicate group IDs")
			return
		}
		group, ok := groupByID[id]
		if !ok {
			deviceGroupsMu.Unlock()
			jsonError(c, http.StatusBadRequest, "Order contains unknown group ID")
			return
		}
		seen[id] = struct{}{}
		group.SortOrder = i
		reorderedGroups = append(reorderedGroups, group)
	}

	backupGroups := cloneGroupInfos(deviceGroups)
	deviceGroups = reorderedGroups
	if err := saveGroupsSnapshot(deviceGroups); err != nil {
		deviceGroups = backupGroups
		deviceGroupsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.group.save_failed", err.Error())
		return
	}
	deviceGroupsMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"success": true})
}

type groupDeviceMembershipConflict struct {
	DeviceID  string `json:"deviceId"`
	GroupID   string `json:"groupId"`
	GroupName string `json:"groupName"`
	Message   string `json:"message"`
}

// groupsAddDevicesHandler handles POST /api/groups/:id/devices
func groupsAddDevicesHandler(c *gin.Context) {
	groupID := c.Param("id")
	var req struct {
		DeviceIDs           []string `json:"deviceIds"`
		MoveFromOtherGroups bool     `json:"moveFromOtherGroups"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "Invalid request body")
		return
	}

	requested := make(map[string]struct{}, len(req.DeviceIDs))
	deviceIDs := make([]string, 0, len(req.DeviceIDs))
	for _, deviceID := range req.DeviceIDs {
		deviceID = strings.TrimSpace(deviceID)
		if _, seen := requested[deviceID]; deviceID == "" || seen {
			continue
		}
		requested[deviceID] = struct{}{}
		deviceIDs = append(deviceIDs, deviceID)
	}

	appSettingsMu.RLock()
	deviceGroupsMu.Lock()
	target := slices.IndexFunc(deviceGroups, func(group GroupInfo) bool { return group.ID == groupID })
	if target < 0 {
		deviceGroupsMu.Unlock()
		appSettingsMu.RUnlock()
		jsonError(c, http.StatusNotFound, "Group not found")
		return
	}

	exclusive := appSettings.GroupExclusiveDevices
	inTarget := make(map[string]bool, len(deviceGroups[target].DeviceIDs))
	for _, deviceID := range deviceGroups[target].DeviceIDs {
		inTarget[deviceID] = true
	}
	var memberships map[string][]int
	if exclusive && len(deviceIDs) > 0 {
		memberships = groupDeviceMemberships(deviceGroups, requested)
	}

	added := make([]string, 0)
	alreadyInGroup := make([]string, 0)
	movedFromGroups := make(map[string]string)
	conflicts := make([]groupDeviceMembershipConflict, 0)
	tr := requestTranslator(c)
	for _, deviceID := range deviceIDs {
		indices := memberships[deviceID]
		other := slices.IndexFunc(indices, func(i int) bool { return deviceGroups[i].ID != groupID })
		if other >= 0 {
			firstOther := deviceGroups[indices[other]]
			if req.MoveFromOtherGroups {
				movedFromGroups[deviceID] = cmp.Or(firstOther.Name, firstOther.ID)
			} else if !inTarget[deviceID] {
				conflicts = append(conflicts, groupDeviceMembershipConflict{
					DeviceID:  deviceID,
					GroupID:   firstOther.ID,
					GroupName: firstOther.Name,
					Message:   tr.TRV("error.group.device_already_in_group", map[string]any{"group": cmp.Or(strings.TrimSpace(firstOther.Name), firstOther.ID)}),
				})
				continue
			}
		}
		if inTarget[deviceID] {
			alreadyInGroup = append(alreadyInGroup, deviceID)
		} else {
			added = append(added, deviceID)
		}
	}

	if len(added) > 0 || len(movedFromGroups) > 0 {
		workingGroups := cloneGroupInfos(deviceGroups)
		if len(movedFromGroups) > 0 {
			for i := range workingGroups {
				group := &workingGroups[i]
				if group.ID != groupID {
					group.DeviceIDs = slices.DeleteFunc(group.DeviceIDs, func(deviceID string) bool {
						_, moved := movedFromGroups[deviceID]
						return moved
					})
				}
			}
		}
		workingGroups[target].DeviceIDs = append(workingGroups[target].DeviceIDs, added...)
		if err := saveGroupsSnapshot(workingGroups); err != nil {
			deviceGroupsMu.Unlock()
			appSettingsMu.RUnlock()
			jsonErrorWithDetail(c, http.StatusInternalServerError, "error.group.save_failed", err.Error())
			return
		}
		deviceGroups = workingGroups
	}
	deviceGroupsMu.Unlock()
	appSettingsMu.RUnlock()

	result := gin.H{"success": true, "addedDeviceIds": added, "exclusiveEnabled": exclusive}
	if exclusive || len(alreadyInGroup) > 0 {
		result["alreadyInGroup"] = alreadyInGroup
	}
	if exclusive {
		result["movedFromGroups"] = movedFromGroups
		result["conflicts"] = conflicts
	}
	if len(conflicts) > 0 {
		c.Header("Content-Language", tr.Locale())
	}
	c.JSON(http.StatusOK, result)
}

// groupsRemoveDevicesHandler handles DELETE /api/groups/:id/devices
func groupsRemoveDevicesHandler(c *gin.Context) {
	groupID := c.Param("id")
	var req struct {
		DeviceIDs []string `json:"deviceIds"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "Invalid request body")
		return
	}

	deviceGroupsMu.Lock()
	backupGroups := cloneGroupInfos(deviceGroups)

	found := false
	for i := range deviceGroups {
		if deviceGroups[i].ID == groupID {
			toRemove := make(map[string]bool)
			for _, id := range req.DeviceIDs {
				toRemove[id] = true
			}
			newDeviceIDs := make([]string, 0)
			for _, id := range deviceGroups[i].DeviceIDs {
				if !toRemove[id] {
					newDeviceIDs = append(newDeviceIDs, id)
				}
			}
			deviceGroups[i].DeviceIDs = newDeviceIDs
			found = true
			break
		}
	}

	if !found {
		deviceGroupsMu.Unlock()
		jsonError(c, http.StatusNotFound, "Group not found")
		return
	}
	if err := saveGroupsSnapshot(deviceGroups); err != nil {
		deviceGroups = backupGroups
		deviceGroupsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.group.save_failed", err.Error())
		return
	}
	deviceGroupsMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// groupsBindScriptHandler handles PUT /api/groups/:id/script
func groupsBindScriptHandler(c *gin.Context) {
	groupID := c.Param("id")
	var req struct {
		ScriptPath string `json:"scriptPath"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}

	deviceGroupsMu.Lock()
	backupGroups := cloneGroupInfos(deviceGroups)

	found := false
	for i := range deviceGroups {
		if deviceGroups[i].ID == groupID {
			deviceGroups[i].ScriptPath = req.ScriptPath
			found = true
			break
		}
	}

	if !found {
		deviceGroupsMu.Unlock()
		jsonError(c, http.StatusNotFound, "Group not found")
		return
	}
	if err := saveGroupsSnapshot(deviceGroups); err != nil {
		deviceGroups = backupGroups
		deviceGroupsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.group.save_failed", err.Error())
		return
	}
	deviceGroupsMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// groupsGetScriptConfigHandler handles GET /api/groups/:id/script-config
func groupsGetScriptConfigHandler(c *gin.Context) {
	groupID := c.Param("id")
	scriptPath := c.Query("script")

	if scriptPath == "" {
		jsonError(c, http.StatusBadRequest, "script is required")
		return
	}

	groupScriptConfigsMu.RLock()
	defer groupScriptConfigsMu.RUnlock()

	if scripts, ok := groupScriptConfigs[groupID]; ok {
		if config, ok := scripts[scriptPath]; ok {
			c.JSON(http.StatusOK, config)
			return
		}
	}

	c.JSON(http.StatusOK, gin.H{})
}

// groupsSetScriptConfigHandler handles POST /api/groups/:id/script-config
func groupsSetScriptConfigHandler(c *gin.Context) {
	groupID := c.Param("id")
	var req struct {
		ScriptPath string                 `json:"scriptPath"`
		Config     map[string]interface{} `json:"config"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		jsonError(c, http.StatusBadRequest, "invalid request")
		return
	}

	groupScriptConfigsMu.Lock()
	previous, existed := groupScriptConfigs[groupID]
	scripts := make(map[string]map[string]interface{}, len(previous)+1)
	for name, config := range previous {
		scripts[name] = config
	}
	scripts[req.ScriptPath] = req.Config
	groupScriptConfigs[groupID] = scripts

	if err := saveGroupScriptConfigsLocked(); err != nil {
		if existed {
			groupScriptConfigs[groupID] = previous
		} else {
			delete(groupScriptConfigs, groupID)
		}
		groupScriptConfigsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.config.save_failed", err.Error())
		return
	}
	groupScriptConfigsMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// groupsDeleteScriptConfigHandler handles DELETE /api/groups/:id/script-config
func groupsDeleteScriptConfigHandler(c *gin.Context) {
	groupID := c.Param("id")
	scriptPath := c.Query("script")

	if scriptPath == "" {
		jsonError(c, http.StatusBadRequest, "script is required")
		return
	}

	groupScriptConfigsMu.Lock()
	previous, existed := groupScriptConfigs[groupID]
	if existed {
		scripts := make(map[string]map[string]interface{}, len(previous))
		for name, config := range previous {
			if name != scriptPath {
				scripts[name] = config
			}
		}
		if len(scripts) == 0 {
			delete(groupScriptConfigs, groupID)
		} else {
			groupScriptConfigs[groupID] = scripts
		}
	}

	if err := saveGroupScriptConfigsLocked(); err != nil {
		if existed {
			groupScriptConfigs[groupID] = previous
		}
		groupScriptConfigsMu.Unlock()
		jsonErrorWithDetail(c, http.StatusInternalServerError, "error.config.save_failed", err.Error())
		return
	}
	groupScriptConfigsMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"success": true})
}
