package main

import (
	"fmt"
	"testing"
	"time"
)

func TestBinaryRouteIndexesOnCompletionAndTimeout(t *testing.T) {
	writes := make(chan recordedWebSocketWrite, 3)
	controller := &SafeConn{writeMessageHook: func(kind int, payload []byte) error {
		writes <- recordedWebSocketWrite{messageType: kind, data: payload}
		return nil
	}}
	device := &SafeConn{}
	setupHTTPBinProxyTestState(t, controller, device)
	const udid = "device-http-bin"
	const emptyID = "11111111111111111111111111111111"
	const chunkID = "22222222222222222222222222222222"
	const timedOutID = "33333333333333333333333333333333"
	const debugID = "44444444444444444444444444444444"
	mu.Lock()
	deviceLinksMap[device] = udid
	controllers[controller] = true
	binaryRoutes.registerLocked(emptyID, &BinaryRoute{Controller: controller, Devices: []string{udid}})
	binaryRoutes.registerLocked(chunkID, &BinaryRoute{Controller: controller, Devices: []string{udid}})
	binaryRoutes.registerLocked(timedOutID, &BinaryRoute{Controller: controller, Devices: []string{udid}, idleLimit: 20 * time.Millisecond})
	binaryRoutes.registerLocked(debugID, &BinaryRoute{Controller: controller, Devices: []string{udid}})
	mu.Unlock()

	if err := handleMessage(device, Message{Type: "http/response-bin", Body: map[string]any{"requestId": emptyID, "bodySize": 0}}); err != nil {
		t.Fatal(err)
	}
	handleBinaryMessage(device, buildTestHTTPBinFrame(t, chunkID, 0, 1, []byte("reply")))
	if err := handleMessage(device, Message{Type: "debug-tunnel/close", Body: map[string]any{"requestId": debugID}}); err != nil {
		t.Fatal(err)
	}
	for range 3 {
		receiveWebSocketWrite(t, writes)
	}
	mu.RLock()
	for _, id := range []string{emptyID, chunkID, debugID} {
		if binaryRoutes.byRequest[id] != nil || binaryRoutes.byController[controller][id] != nil || binaryRoutes.byDevice[udid][id] != nil {
			mu.RUnlock()
			t.Fatalf("completed route %s retained in an index", id)
		}
	}
	mu.RUnlock()
	waitForWebSocketCondition(t, func() bool {
		mu.RLock()
		defer mu.RUnlock()
		return len(binaryRoutes.byRequest) == 0 && len(binaryRoutes.byController) == 0 && len(binaryRoutes.byDevice) == 0
	})
}

func TestBinaryRouteIndexesCleanUpOnlyDisconnectingPeer(t *testing.T) {
	departingPanel, otherPanel, device, replacedDevice := &SafeConn{}, &SafeConn{}, &SafeConn{}, &SafeConn{}
	setupHTTPBinProxyTestState(t, departingPanel, device)
	setupSnapshotBatchDeviceState(t,
		map[string]*SafeConn{"current": device}, nil,
		map[*SafeConn]string{device: "current", replacedDevice: "current"},
	)
	mu.Lock()
	controllers[departingPanel] = true
	binaryRoutes.registerLocked("panel-only", &BinaryRoute{Controller: departingPanel, Devices: []string{"offline"}})
	binaryRoutes.registerLocked("active-device", &BinaryRoute{Controller: otherPanel, Devices: []string{"current", "offline"}})
	binaryRoutes.registerLocked("unrelated", &BinaryRoute{Controller: otherPanel, Devices: []string{"offline"}})
	mu.Unlock()

	handleDisconnection(departingPanel)
	handleDisconnection(replacedDevice)
	mu.RLock()
	if binaryRoutes.byRequest["panel-only"] != nil || binaryRoutes.byController[departingPanel] != nil || binaryRoutes.byDevice["offline"]["panel-only"] != nil ||
		binaryRoutes.byDevice["current"]["active-device"] == nil {
		mu.RUnlock()
		t.Fatal("panel or replacement cleanup affected the wrong routes")
	}
	mu.RUnlock()
	handleDisconnection(device)
	mu.RLock()
	defer mu.RUnlock()
	if len(binaryRoutes.byRequest) != 1 || binaryRoutes.byRequest["unrelated"] == nil ||
		len(binaryRoutes.byController[otherPanel]) != 1 || binaryRoutes.byDevice["current"] != nil ||
		len(binaryRoutes.byDevice["offline"]) != 1 {
		t.Fatal("device cleanup left stale indexes or removed an unrelated route")
	}
}

func BenchmarkBinaryRouteDisconnection(b *testing.B) {
	for _, peer := range []string{"controller", "device"} {
		b.Run(peer+"/indexed", func(b *testing.B) {
			routes, conn, target := benchmarkBinaryRoutes()
			controllerRoutes := routes.byController[conn]
			deviceRoutes := routes.byDevice["departing"]
			for b.Loop() {
				mu.Lock()
				if peer == "controller" {
					routes.removeControllerLocked(conn)
				} else {
					routes.removeDeviceLocked("departing")
				}
				controllerRoutes["target"], deviceRoutes["target"] = target, target
				routes.byController[conn], routes.byDevice["departing"] = controllerRoutes, deviceRoutes
				routes.byRequest["target"] = target
				mu.Unlock()
			}
		})
		b.Run(peer+"/scan", func(b *testing.B) {
			routes, conn, target := benchmarkBinaryRoutes()
			for b.Loop() {
				mu.Lock()
				for id, route := range routes.byRequest {
					if peer == "controller" {
						if route.Controller == conn {
							delete(routes.byRequest, id)
						}
						continue
					}
					for _, udid := range route.Devices {
						if udid == "departing" {
							delete(routes.byRequest, id)
							break
						}
					}
				}
				routes.byRequest["target"] = target
				mu.Unlock()
			}
		})
	}
}

func benchmarkBinaryRoutes() (*binaryRouteIndex, *SafeConn, *BinaryRoute) {
	routes := newBinaryRouteIndex()
	conn, other := &SafeConn{}, &SafeConn{}
	target := &BinaryRoute{Controller: conn, Devices: []string{"departing"}}
	routes.registerLocked("target", target)
	for i := range 999 {
		routes.registerLocked(fmt.Sprintf("request-%d", i), &BinaryRoute{Controller: other, Devices: []string{"another-device"}})
	}
	return routes, conn, target
}
