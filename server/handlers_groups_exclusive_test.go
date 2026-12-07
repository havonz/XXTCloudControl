package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

const exclusiveGroupsPath = "/api/groups/exclusive"
const exclusiveSettingsPath = "/api/app-settings"

type exclusiveStatusResponse struct {
	Enabled   *bool                    `json:"enabled"`
	Success   bool                     `json:"success"`
	Code      string                   `json:"code"`
	Error     string                   `json:"error"`
	ErrorCode string                   `json:"errorCode"`
	Conflicts []groupExclusiveConflict `json:"conflicts"`
}

type exclusiveAddResponse struct {
	Success          bool                            `json:"success"`
	AddedDeviceIDs   []string                        `json:"addedDeviceIds"`
	AlreadyInGroup   []string                        `json:"alreadyInGroup"`
	MovedFromGroups  map[string]string               `json:"movedFromGroups"`
	Conflicts        []groupDeviceMembershipConflict `json:"conflicts"`
	ExclusiveEnabled *bool                           `json:"exclusiveEnabled"`
}

func setupExclusiveGroupsTest(t *testing.T, groups []GroupInfo, settings AppSettings) *gin.Engine {
	t.Helper()
	setupPersistenceWritableDataDir(t)

	appSettingsMu.Lock()
	deviceGroupsMu.Lock()
	oldSettings, oldGroups := appSettings, deviceGroups
	appSettings, deviceGroups = settings, cloneGroupInfos(groups)
	deviceGroupsMu.Unlock()
	appSettingsMu.Unlock()
	mu.Lock()
	oldDevices := deviceTable
	deviceTable = make(map[string]interface{})
	mu.Unlock()
	t.Cleanup(func() {
		appSettingsMu.Lock()
		deviceGroupsMu.Lock()
		appSettings, deviceGroups = oldSettings, oldGroups
		deviceGroupsMu.Unlock()
		appSettingsMu.Unlock()
		mu.Lock()
		deviceTable = oldDevices
		mu.Unlock()
	})

	if err := saveGroupsSnapshot(cloneGroupInfos(groups)); err != nil {
		t.Fatal(err)
	}
	if err := saveAppSettingsSnapshot(settings); err != nil {
		t.Fatal(err)
	}
	router := gin.New()
	router.GET(exclusiveGroupsPath, groupsGetExclusiveHandler)
	router.PUT(exclusiveGroupsPath, groupsSetExclusiveHandler)
	router.PUT("/api/groups/:id", groupsUpdateHandler)
	router.POST("/api/groups/:id/devices", groupsAddDevicesHandler)
	router.GET(exclusiveSettingsPath, getAppSettingsHandler)
	router.POST(exclusiveSettingsPath, setAppSettingsHandler)
	return router
}

func groupExclusiveRequest(router http.Handler, method, path, locale, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Accept-Language", locale)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	return w
}

func groupExclusiveResponse[T any](t *testing.T, w *httptest.ResponseRecorder, status int) T {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status = %d, want %d: %s", w.Code, status, w.Body)
	}
	var result T
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode response: %v, body = %s", err, w.Body)
	}
	return result
}

func readExclusiveTestFile(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func assertExclusiveMemory(t *testing.T, wantGroups []GroupInfo, wantSettings AppSettings) {
	t.Helper()
	appSettingsMu.RLock()
	deviceGroupsMu.RLock()
	gotGroups, gotSettings := cloneGroupInfos(deviceGroups), appSettings
	deviceGroupsMu.RUnlock()
	appSettingsMu.RUnlock()
	if !reflect.DeepEqual(gotGroups, wantGroups) || gotSettings != wantSettings {
		t.Fatalf("state = %+v, %+v; want %+v, %+v", gotGroups, gotSettings, wantGroups, wantSettings)
	}
}

func assertExclusivePersisted(t *testing.T, wantGroups []GroupInfo, wantSettings AppSettings) {
	t.Helper()
	var groups []GroupInfo
	if err := json.Unmarshal(readExclusiveTestFile(t, getGroupsFilePath()), &groups); err != nil {
		t.Fatal(err)
	}
	var settings AppSettings
	if err := json.Unmarshal(readExclusiveTestFile(t, getAppSettingsFilePath()), &settings); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(groups, wantGroups) || settings != wantSettings {
		t.Fatalf("persisted state = %+v, %+v; want %+v, %+v", groups, settings, wantGroups, wantSettings)
	}
}

func assertExclusiveStatus(t *testing.T, result exclusiveStatusResponse, enabled, success bool) {
	t.Helper()
	if result.Enabled == nil || *result.Enabled != enabled || result.Success != success || result.Conflicts == nil {
		t.Fatalf("unexpected exclusive status: %+v", result)
	}
}

func TestGroupExclusiveDefaultAndLegacySettings(t *testing.T) {
	router := setupExclusiveGroupsTest(t, nil, AppSettings{})
	if err := os.WriteFile(getAppSettingsFilePath(), []byte(`{"selectedScript":"old.lua","groupMultiSelect":true}`), 0644); err != nil {
		t.Fatal(err)
	}
	if err := loadAppSettings(); err != nil {
		t.Fatal(err)
	}
	w := groupExclusiveRequest(router, http.MethodGet, exclusiveSettingsPath, "en-US", "")
	settings := groupExclusiveResponse[map[string]any](t, w, http.StatusOK)
	if settings["groupExclusiveDevices"] != false || settings["selectedScript"] != "old.lua" || settings["groupMultiSelect"] != true {
		t.Fatalf("unexpected app settings: %v", settings)
	}
	w = groupExclusiveRequest(router, http.MethodGet, exclusiveGroupsPath, "en-US", "")
	result := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusOK)
	assertExclusiveStatus(t, result, false, false)
	if len(result.Conflicts) != 0 {
		t.Fatalf("unexpected conflicts: %v", result.Conflicts)
	}
}

func TestGroupExclusiveUpdatesThroughAppSettings(t *testing.T) {
	groups := []GroupInfo{{ID: "g1", DeviceIDs: []string{"d"}}}
	settings := AppSettings{SelectedScript: "old.lua"}
	router := setupExclusiveGroupsTest(t, groups, settings)
	for _, patch := range []struct {
		body string
		want AppSettings
	}{
		{`{"groupExclusiveDevices":true,"selectedScript":"new.lua"}`, AppSettings{GroupExclusiveDevices: true, SelectedScript: "new.lua"}},
		{`{"groupMultiSelect":true}`, AppSettings{GroupExclusiveDevices: true, SelectedScript: "new.lua", GroupMultiSelect: true}},
		{`{"groupExclusiveDevices":false}`, AppSettings{SelectedScript: "new.lua", GroupMultiSelect: true}},
	} {
		w := groupExclusiveRequest(router, http.MethodPost, exclusiveSettingsPath, "en-US", patch.body)
		result := groupExclusiveResponse[map[string]any](t, w, http.StatusOK)
		if result["success"] != true {
			t.Fatalf("unexpected settings response: %s", w.Body)
		}
		assertExclusiveMemory(t, groups, patch.want)
		assertExclusivePersisted(t, groups, patch.want)
	}
}

func TestGroupExclusiveConflictMetadataAndOrder(t *testing.T) {
	ids := []string{"online-z", "online-a", "beta", " offline ", " ", "aardvark", ""}
	groups := []GroupInfo{
		{ID: "g-z", Name: "Z", SortOrder: 4, DeviceIDs: append(slices.Clone(ids), "solo", "solo", "online-a")},
		{ID: "g-a", Name: "A", SortOrder: 4, DeviceIDs: []string{"online-a", "offline"}},
		{ID: "g-first", Name: "First", SortOrder: 1, DeviceIDs: slices.Clone(ids)},
		{ID: "g-z", Name: "Duplicate group ID", SortOrder: 5, DeviceIDs: []string{"solo", "online-a"}},
	}
	router := setupExclusiveGroupsTest(t, groups, AppSettings{})
	mu.Lock()
	deviceTable["online-a"] = map[string]any{"system": map[string]any{"name": "alPHA", "ip": "192.168.1.2", "port": "46952"}}
	deviceTable["online-z"] = map[string]any{"system": map[string]any{"name": "ALPHA", "ip": "192.168.1.3", "port": json.Number("46953")}}
	deviceTable["beta"] = nil
	mu.Unlock()

	w := groupExclusiveRequest(router, http.MethodGet, exclusiveGroupsPath, "en-US", "")
	result := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusOK)
	assertExclusiveStatus(t, result, false, false)
	twoGroups := []groupExclusiveConflictGroup{{GroupID: "g-first", GroupName: "First"}, {GroupID: "g-z", GroupName: "Z"}}
	want := []groupExclusiveConflict{
		{DeviceID: "online-a", DeviceName: "alPHA", IP: "192.168.1.2", Port: 46952, Groups: append(slices.Clone(twoGroups), groupExclusiveConflictGroup{GroupID: "g-a", GroupName: "A"})},
		{DeviceID: "online-z", DeviceName: "ALPHA", IP: "192.168.1.3", Port: 46953, Groups: twoGroups},
		{DeviceID: "beta", Groups: twoGroups},
		{DeviceID: " ", Missing: true, Groups: twoGroups},
		{DeviceID: " offline ", Missing: true, Groups: twoGroups},
		{DeviceID: "aardvark", Missing: true, Groups: twoGroups},
	}
	if !reflect.DeepEqual(result.Conflicts, want) {
		t.Fatalf("conflicts = %+v; want %+v", result.Conflicts, want)
	}
	if !bytes.Contains(w.Body.Bytes(), []byte(`"missing":false`)) {
		t.Fatalf("missing field omitted for online devices: %s", w.Body)
	}
}

func TestGroupExclusiveEnableRejectsConflictsWithoutMutation(t *testing.T) {
	groups := []GroupInfo{
		{ID: "g1", DeviceIDs: []string{"d1", "d2"}},
		{ID: "g2", DeviceIDs: []string{"d1", "d2"}},
	}
	settings := AppSettings{SelectedScript: "old.lua", GroupMultiSelect: true, GroupSortLocked: true}
	router := setupExclusiveGroupsTest(t, groups, settings)
	groupsFile := readExclusiveTestFile(t, getGroupsFilePath())
	settingsFile := readExclusiveTestFile(t, getAppSettingsFilePath())

	for _, tc := range []struct {
		name, method, path, body string
		wantDevices              []string
	}{
		{"PUT without resolutions", http.MethodPut, exclusiveGroupsPath, `{"enabled":true}`, []string{"d1", "d2"}},
		{"PUT with a partial resolution", http.MethodPut, exclusiveGroupsPath, `{"enabled":true,"resolutions":[{"deviceId":"d1","keepGroupId":"g1"}]}`, []string{"d2"}},
		{"POST settings", http.MethodPost, exclusiveSettingsPath, `{"groupExclusiveDevices":true,"selectedScript":"new.lua","groupMultiSelect":false,"groupSortLocked":false}`, []string{"d1", "d2"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := groupExclusiveRequest(router, tc.method, tc.path, "zh-CN", tc.body)
			result := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusConflict)
			assertExclusiveStatus(t, result, false, false)
			if result.ErrorCode != "error.group.exclusive_conflict" || result.Code != "group_exclusive_conflict" ||
				result.Error != "存在属于多个分组的设备，请先处理冲突后再启用分组独占设备" || w.Header().Get("Content-Language") != "zh-CN" {
				t.Fatalf("unexpected conflict response: %s", w.Body)
			}
			var devices []string
			for _, conflict := range result.Conflicts {
				devices = append(devices, conflict.DeviceID)
			}
			if !slices.Equal(devices, tc.wantDevices) {
				t.Fatalf("conflicting devices = %v, want %v", devices, tc.wantDevices)
			}
			assertExclusiveMemory(t, groups, settings)
			if !bytes.Equal(groupsFile, readExclusiveTestFile(t, getGroupsFilePath())) ||
				!bytes.Equal(settingsFile, readExclusiveTestFile(t, getAppSettingsFilePath())) {
				t.Fatal("conflicting request changed persistent state")
			}
		})
	}
}

func TestGroupExclusiveResolutionValidation(t *testing.T) {
	groups := []GroupInfo{{ID: "g1", DeviceIDs: []string{"d"}}, {ID: "g2", DeviceIDs: []string{}}}
	settings := AppSettings{}
	router := setupExclusiveGroupsTest(t, groups, settings)
	for _, tc := range []struct {
		name, body, code string
	}{
		{"missing enabled", `{}`, "error.invalid_request_body"},
		{"null enabled", `{"enabled":null}`, "error.invalid_request_body"},
		{"invalid enabled type", `{"enabled":"true"}`, "error.invalid_request_body"},
		{"empty device ID", `{"enabled":true,"resolutions":[{"deviceId":"","keepGroupId":""}]}`, "error.group.exclusive_resolution_invalid"},
		{"unknown whitespace ID", `{"enabled":true,"resolutions":[{"deviceId":" ","keepGroupId":""}]}`, "error.group.exclusive_resolution_invalid"},
		{"group is not a membership", `{"enabled":true,"resolutions":[{"deviceId":"d","keepGroupId":"g2"}]}`, "error.group.exclusive_resolution_invalid"},
		{"invalid final resolution", `{"enabled":true,"resolutions":[{"deviceId":"d","keepGroupId":"g1"},{"deviceId":"d","keepGroupId":"g2"}]}`, "error.group.exclusive_resolution_invalid"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := groupExclusiveRequest(router, http.MethodPut, exclusiveGroupsPath, "en-US", tc.body)
			result := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusBadRequest)
			if result.ErrorCode != tc.code || result.Error != NewTranslator("en-US").TR(tc.code) {
				t.Fatalf("unexpected validation error: %s", w.Body)
			}
			assertExclusiveMemory(t, groups, settings)
			assertExclusivePersisted(t, groups, settings)
		})
	}
}

func TestGroupExclusiveAppliesLastResolutionAndPreservesRawIDs(t *testing.T) {
	groups := []GroupInfo{
		{ID: "g1", DeviceIDs: []string{" d ", "d", " ", " d "}},
		{ID: "g2", DeviceIDs: []string{" d ", " "}},
		{ID: "g3", DeviceIDs: []string{}},
	}
	settings := AppSettings{SelectedScript: "script.lua", GroupMultiSelect: true}
	router := setupExclusiveGroupsTest(t, groups, settings)

	w := groupExclusiveRequest(router, http.MethodPut, exclusiveGroupsPath, "en-US", `{
		"enabled":true,
		"resolutions":[
			{"deviceId":" d ","keepGroupId":"g3"},
			{"deviceId":" ","keepGroupId":""},
			{"deviceId":" d ","keepGroupId":" g1 "}
		]
	}`)
	result := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusOK)
	assertExclusiveStatus(t, result, true, true)
	if len(result.Conflicts) != 0 {
		t.Fatalf("unexpected remaining conflicts: %v", result.Conflicts)
	}
	groups[0].DeviceIDs = []string{" d ", "d"}
	groups[1].DeviceIDs = []string{}
	settings.GroupExclusiveDevices = true
	assertExclusiveMemory(t, groups, settings)
	assertExclusivePersisted(t, groups, settings)
}

func blockExclusiveSnapshot(t *testing.T, path string) {
	t.Helper()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0755); err != nil {
		t.Fatal(err)
	}
}

func TestGroupExclusiveEnableRollsBackOnSaveFailure(t *testing.T) {
	for _, tc := range []struct {
		name, blockedFile, preservedFile, errorCode string
	}{
		{"groups save fails", "groups.json", "app_settings.json", "error.group.save_failed"},
		{"settings save fails", "app_settings.json", "groups.json", "error.app_settings.save_failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			groups := []GroupInfo{
				{ID: "g1", DeviceIDs: []string{"d"}},
				{ID: "g2", DeviceIDs: []string{"other", "d", "d"}},
				{ID: "g3", DeviceIDs: []string{}},
			}
			settings := AppSettings{SelectedScript: "original.lua"}
			router := setupExclusiveGroupsTest(t, groups, settings)
			preserved := filepath.Join(serverConfig.DataDir, tc.preservedFile)
			wantFile := readExclusiveTestFile(t, preserved)
			blockExclusiveSnapshot(t, filepath.Join(serverConfig.DataDir, tc.blockedFile))
			w := groupExclusiveRequest(router, http.MethodPut, exclusiveGroupsPath, "en-US",
				`{"enabled":true,"resolutions":[{"deviceId":"d","keepGroupId":"g1"}]}`)
			result := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusInternalServerError)
			if result.ErrorCode != tc.errorCode {
				t.Fatalf("error = %s, want %s", w.Body, tc.errorCode)
			}
			assertExclusiveMemory(t, groups, settings)
			if !bytes.Equal(readExclusiveTestFile(t, preserved), wantFile) {
				t.Fatalf("%s changed after failed enable", tc.preservedFile)
			}
			entries, err := os.ReadDir(serverConfig.DataDir)
			if err != nil || len(entries) != 2 {
				t.Fatalf("unexpected snapshot files after failed save: %v, %v", entries, err)
			}
		})
	}
}

func TestGroupExclusiveDisableRollsBackOnSaveFailure(t *testing.T) {
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodPut, exclusiveGroupsPath, `{"enabled":false}`},
		{http.MethodPost, exclusiveSettingsPath, `{"groupExclusiveDevices":false,"selectedScript":"changed.lua"}`},
	} {
		t.Run(tc.method, func(t *testing.T) {
			groups := []GroupInfo{{ID: "g1", DeviceIDs: []string{"d"}}}
			settings := AppSettings{GroupExclusiveDevices: true, SelectedScript: "original.lua"}
			router := setupExclusiveGroupsTest(t, groups, settings)
			blockExclusiveSnapshot(t, getAppSettingsFilePath())
			w := groupExclusiveRequest(router, tc.method, tc.path, "en-US", tc.body)
			result := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusInternalServerError)
			if result.ErrorCode != "error.app_settings.save_failed" {
				t.Fatalf("unexpected error: %s", w.Body)
			}
			assertExclusiveMemory(t, groups, settings)
		})
	}
}

func TestGroupExclusiveAddPartialMoveAndDisable(t *testing.T) {
	groups := []GroupInfo{
		{ID: "target", Name: "Target", SortOrder: 0, DeviceIDs: []string{"already", "both"}},
		{ID: "other", Name: "Other", SortOrder: 3, DeviceIDs: []string{"d1", "both"}},
		{ID: "first", Name: "  Group A  ", SortOrder: 1, DeviceIDs: []string{"d1", "d1"}},
		{ID: "unnamed", SortOrder: 2, DeviceIDs: []string{"unnamed-device"}},
	}
	settings := AppSettings{GroupExclusiveDevices: true}
	router := setupExclusiveGroupsTest(t, groups, settings)
	path := "/api/groups/target/devices"
	w := groupExclusiveRequest(router, http.MethodPost, path, "zh-CN",
		`{"deviceIds":[" d1 ","already"," new ","new","both","","  ","second","unnamed-device"]}`)
	result := groupExclusiveResponse[exclusiveAddResponse](t, w, http.StatusOK)
	wantConflicts := []groupDeviceMembershipConflict{
		{DeviceID: "d1", GroupID: "first", GroupName: "  Group A  ", Message: "该设备已经加入 Group A 分组"},
		{DeviceID: "unnamed-device", GroupID: "unnamed", Message: "该设备已经加入 unnamed 分组"},
	}
	if !result.Success || result.ExclusiveEnabled == nil || !*result.ExclusiveEnabled ||
		!slices.Equal(result.AddedDeviceIDs, []string{"new", "second"}) ||
		!slices.Equal(result.AlreadyInGroup, []string{"already", "both"}) ||
		!reflect.DeepEqual(result.MovedFromGroups, map[string]string{}) ||
		!reflect.DeepEqual(result.Conflicts, wantConflicts) || w.Header().Get("Content-Language") != "zh-CN" {
		t.Fatalf("unexpected partial result: %s", w.Body)
	}
	groups[0].DeviceIDs = []string{"already", "both", "new", "second"}
	assertExclusiveMemory(t, groups, settings)
	assertExclusivePersisted(t, groups, settings)

	w = groupExclusiveRequest(router, http.MethodPost, path, "en-US",
		`{"deviceIds":["d1","both","unnamed-device"],"moveFromOtherGroups":true}`)
	result = groupExclusiveResponse[exclusiveAddResponse](t, w, http.StatusOK)
	wantMoves := map[string]string{"d1": "  Group A  ", "both": "Other", "unnamed-device": "unnamed"}
	if !result.Success || result.ExclusiveEnabled == nil || !*result.ExclusiveEnabled ||
		!slices.Equal(result.AddedDeviceIDs, []string{"d1", "unnamed-device"}) ||
		!slices.Equal(result.AlreadyInGroup, []string{"both"}) ||
		!reflect.DeepEqual(result.MovedFromGroups, wantMoves) || result.Conflicts == nil || len(result.Conflicts) != 0 {
		t.Fatalf("unexpected move result: %s", w.Body)
	}
	groups[0].DeviceIDs = []string{"already", "both", "new", "second", "d1", "unnamed-device"}
	for i := 1; i < len(groups); i++ {
		groups[i].DeviceIDs = []string{}
	}
	assertExclusiveMemory(t, groups, settings)
	assertExclusivePersisted(t, groups, settings)

	w = groupExclusiveRequest(router, http.MethodPut, exclusiveGroupsPath, "en-US", `{"enabled":false}`)
	assertExclusiveStatus(t, groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusOK), false, true)
	w = groupExclusiveRequest(router, http.MethodPost, "/api/groups/other/devices", "en-US",
		`{"deviceIds":["d1"," d1 "],"moveFromOtherGroups":true}`)
	result = groupExclusiveResponse[exclusiveAddResponse](t, w, http.StatusOK)
	if !result.Success || result.ExclusiveEnabled == nil || *result.ExclusiveEnabled ||
		!slices.Equal(result.AddedDeviceIDs, []string{"d1"}) || result.AlreadyInGroup != nil ||
		result.MovedFromGroups != nil || result.Conflicts != nil {
		t.Fatalf("unexpected non-exclusive result: %s", w.Body)
	}
	groups[1].DeviceIDs = []string{"d1"}
	settings.GroupExclusiveDevices = false
	assertExclusiveMemory(t, groups, settings)
	assertExclusivePersisted(t, groups, settings)
}

func TestGroupExclusiveAddSaveFailureAndNoOp(t *testing.T) {
	groups := []GroupInfo{{ID: "target", DeviceIDs: []string{"already"}}, {ID: "other", DeviceIDs: []string{"d"}}}
	settings := AppSettings{GroupExclusiveDevices: true}
	router := setupExclusiveGroupsTest(t, groups, settings)
	blockExclusiveSnapshot(t, getGroupsFilePath())

	w := groupExclusiveRequest(router, http.MethodPost, "/api/groups/missing/devices", "en-US", `{"deviceIds":["d"]}`)
	notFound := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusNotFound)
	if notFound.ErrorCode != "error.group.not_found" || notFound.Error != "Group not found" {
		t.Fatalf("unexpected missing group error: %s", w.Body)
	}
	w = groupExclusiveRequest(router, http.MethodPost, "/api/groups/target/devices", "en-US", `{"deviceIds":["already","d"]}`)
	result := groupExclusiveResponse[exclusiveAddResponse](t, w, http.StatusOK)
	if result.AddedDeviceIDs == nil || len(result.AddedDeviceIDs) != 0 ||
		!slices.Equal(result.AlreadyInGroup, []string{"already"}) || len(result.Conflicts) != 1 ||
		result.Conflicts[0].Message != "This device is already in group other" {
		t.Fatalf("unexpected no-op result: %s", w.Body)
	}
	w = groupExclusiveRequest(router, http.MethodPost, "/api/groups/target/devices", "en-US",
		`{"deviceIds":["d","new"],"moveFromOtherGroups":true}`)
	failure := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusInternalServerError)
	if failure.ErrorCode != "error.group.save_failed" {
		t.Fatalf("unexpected save failure: %s", w.Body)
	}
	assertExclusiveMemory(t, groups, settings)
}

func TestGroupExclusiveConcurrentEnableAndAdd(t *testing.T) {
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodPut, exclusiveGroupsPath, `{"enabled":true}`},
		{http.MethodPost, exclusiveSettingsPath, `{"groupExclusiveDevices":true,"selectedScript":"active.lua"}`},
	} {
		t.Run(tc.method, func(t *testing.T) {
			router := setupExclusiveGroupsTest(t, []GroupInfo{{ID: "g1", DeviceIDs: []string{}}, {ID: "g2", DeviceIDs: []string{}}}, AppSettings{})
			start := make(chan struct{})
			responses := make(chan *httptest.ResponseRecorder, 3)
			for _, req := range []struct{ method, path, body string }{
				tc,
				{http.MethodPost, "/api/groups/g1/devices", `{"deviceIds":["d"]}`},
				{http.MethodPost, "/api/groups/g2/devices", `{"deviceIds":["d"]}`},
			} {
				go func() {
					<-start
					responses <- groupExclusiveRequest(router, req.method, req.path, "en-US", req.body)
				}()
			}
			close(start)
			conflictResponses := 0
			for range 3 {
				w := <-responses
				switch w.Code {
				case http.StatusOK:
				case http.StatusConflict:
					conflictResponses++
				default:
					t.Errorf("unexpected concurrent response: %d %s", w.Code, w.Body)
				}
			}
			w := groupExclusiveRequest(router, http.MethodGet, exclusiveGroupsPath, "en-US", "")
			result := groupExclusiveResponse[exclusiveStatusResponse](t, w, http.StatusOK)
			if result.Enabled == nil || (*result.Enabled && (len(result.Conflicts) != 0 || conflictResponses != 0)) ||
				(!*result.Enabled && (len(result.Conflicts) != 1 || conflictResponses != 1)) {
				t.Fatalf("unexpected final status: %s, 409 responses = %d", w.Body, conflictResponses)
			}
			if *result.Enabled && tc.method == http.MethodPost {
				w := groupExclusiveRequest(router, http.MethodGet, exclusiveSettingsPath, "en-US", "")
				settings := groupExclusiveResponse[AppSettings](t, w, http.StatusOK)
				if settings.SelectedScript != "active.lua" || !settings.GroupExclusiveDevices {
					t.Fatalf("concurrent POST failed to update all settings: %+v", settings)
				}
			}
		})
	}
}
