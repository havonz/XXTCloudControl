package main

import (
	"strings"
	"testing"
)

func TestMCPUIFeaturesFollowConnectionLifetime(t *testing.T) {
	capabilityCalls, operationCalls := 0, 0
	device := mockMCPDevice(t, "ui-device", func(path string, _ []byte) []byte {
		if path == "/api/capabilities" {
			capabilityCalls++
			return []byte(`{"code":0,"data":{"features":{"uiElementOpenAPI":true,"uiElementInspector":true}}}`)
		}
		operationCalls++
		return []byte(`{"code":0}`)
	})
	ops := map[string]mcpOperation{}
	for _, op := range deviceMCPOperations() {
		ops[op.name] = op
	}
	for _, kind := range []string{"query", "snapshot", "action"} {
		_, err := ops["device_ui_element_"+kind].run(t.Context(), toolArgs{"udid": device.udid})
		if err != nil {
			t.Fatal(err)
		}
	}
	errors := make(chan error, 8)
	for i := 0; i < cap(errors); i++ {
		go func() {
			_, err := ops["device_ui_element_query"].run(t.Context(), toolArgs{"udid": device.udid})
			errors <- err
		}()
	}
	for i := 0; i < cap(errors); i++ {
		if err := <-errors; err != nil {
			t.Fatal(err)
		}
	}
	if capabilityCalls != 1 || operationCalls != 11 {
		t.Fatalf("repeated UI operations made %d capability calls and %d operation calls", capabilityCalls, operationCalls)
	}

	mockMCPDevice(t, device.udid, func(path string, _ []byte) []byte {
		if path != "/api/capabilities" {
			t.Errorf("unsupported replacement device received %s", path)
		}
		capabilityCalls++
		return []byte(`{"code":0,"data":{"features":{}}}`)
	})
	if _, err := ops["device_ui_element_query"].run(t.Context(), toolArgs{"udid": device.udid}); err == nil {
		t.Fatal("replacement connection inherited the previous device's capabilities")
	}
	if capabilityCalls != 2 {
		t.Fatalf("replacement device was not probed: %d capability calls", capabilityCalls)
	}
}

func TestMCPUIFailedCapabilityChecksCanRecover(t *testing.T) {
	for _, response := range []string{
		`{`,
		`{"code":1,"message":"temporarily unavailable"}`,
		`{"code":0,"data":{"features":{}}}`,
		`{"code":0,"data":{"features":{"uiElementOpenAPI":"true"}}}`,
	} {
		t.Run(response, func(t *testing.T) {
			capabilityCalls, operationCalls := 0, 0
			mockMCPDevice(t, "ui-device", func(path string, _ []byte) []byte {
				if path == "/api/capabilities" {
					capabilityCalls++
					if capabilityCalls == 1 {
						return []byte(response)
					}
					return []byte(`{"code":0,"data":{"features":{"uiElementOpenAPI":true}}}`)
				}
				operationCalls++
				return []byte(`{"code":0}`)
			})
			for _, op := range deviceMCPOperations() {
				if op.name != "device_ui_element_action" {
					continue
				}
				if _, err := op.run(t.Context(), toolArgs{"udid": "ui-device"}); err == nil || operationCalls != 0 {
					t.Fatal("unconfirmed capability allowed an action")
				}
				for i := 0; i < 2; i++ {
					if _, err := op.run(t.Context(), toolArgs{"udid": "ui-device"}); err != nil {
						t.Fatalf("retry did not recover: %v", err)
					}
				}
			}
			if capabilityCalls != 2 || operationCalls != 2 {
				t.Fatalf("unexpected retry behavior: capability=%d operation=%d", capabilityCalls, operationCalls)
			}
		})
	}
}

func TestMCPUIOperationFailureInvalidatesSupportWithoutReplay(t *testing.T) {
	capabilityCalls, operationCalls := 0, 0
	mockMCPDevice(t, "ui-device", func(path string, _ []byte) []byte {
		if path == "/api/capabilities" {
			capabilityCalls++
			return []byte(`{"code":0,"data":{"features":{"uiElementOpenAPI":true}}}`)
		}
		operationCalls++
		return []byte(`{"code":1,"message":"action failed"}`)
	})
	for _, op := range deviceMCPOperations() {
		if op.name != "device_ui_element_action" {
			continue
		}
		for i := 1; i <= 2; i++ {
			_, err := op.run(t.Context(), toolArgs{"udid": "ui-device"})
			if err == nil || !strings.Contains(err.Error(), "action failed") {
				t.Fatalf("action error was lost: %v", err)
			}
			if capabilityCalls != i || operationCalls != i {
				t.Fatalf("action %d was replayed or capabilities were not refreshed: %d/%d", i, capabilityCalls, operationCalls)
			}
		}
	}
}
