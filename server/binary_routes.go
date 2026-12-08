package main

import (
	"sync/atomic"
	"time"
)

type BinaryRoute struct {
	Controller *SafeConn
	Devices    []string
	idleLimit  time.Duration
	lastActive atomic.Int64
	timer      *time.Timer // guarded by mu
}

type binaryRouteIndex struct {
	byRequest    map[string]*BinaryRoute
	byController map[*SafeConn]map[string]*BinaryRoute
	// Requests address devices by UDID, even when their connection changes.
	// Only the current connection can remove its UDID's routes on disconnect.
	byDevice map[string]map[string]*BinaryRoute
}

var binaryRoutes = newBinaryRouteIndex()
var binaryRouteClockStart = time.Now()

func newBinaryRouteIndex() *binaryRouteIndex {
	return &binaryRouteIndex{
		byRequest:    make(map[string]*BinaryRoute),
		byController: make(map[*SafeConn]map[string]*BinaryRoute),
		byDevice:     make(map[string]map[string]*BinaryRoute),
	}
}

// Keep the route through the device's HTTP deadline and allow time for queued
// request and response chunks. Active streams extend the idle deadline.
func binaryHTTPRouteIdleLimit(timeoutMs int) time.Duration {
	const maxTimeoutMs = int64((time.Duration(1<<63-1) - time.Minute) / time.Millisecond)
	requested := time.Duration(min(max(int64(timeoutMs), 0), maxTimeoutMs)) * time.Millisecond
	return max(5*time.Minute, requested+time.Minute)
}

func (route *BinaryRoute) touch() {
	if route.idleLimit > 0 {
		route.lastActive.Store(int64(time.Since(binaryRouteClockStart)))
	}
}

func (routes *binaryRouteIndex) registerLocked(id string, route *BinaryRoute) {
	routes.removeLocked(id, routes.byRequest[id])
	routes.byRequest[id] = route
	if routes.byController[route.Controller] == nil {
		routes.byController[route.Controller] = make(map[string]*BinaryRoute)
	}
	routes.byController[route.Controller][id] = route
	for _, udid := range route.Devices {
		if routes.byDevice[udid] == nil {
			routes.byDevice[udid] = make(map[string]*BinaryRoute)
		}
		routes.byDevice[udid][id] = route
	}
	if route.idleLimit > 0 {
		route.touch()
		route.timer = time.AfterFunc(route.idleLimit, func() {
			mu.Lock()
			defer mu.Unlock()
			if routes.byRequest[id] != route {
				return
			}
			idle := time.Since(binaryRouteClockStart) - time.Duration(route.lastActive.Load())
			remaining := route.idleLimit - idle
			if remaining > 0 {
				route.timer.Reset(remaining)
				return
			}
			routes.removeLocked(id, route)
		})
	}
}

func (routes *binaryRouteIndex) removeLocked(id string, route *BinaryRoute) {
	if route == nil || routes.byRequest[id] != route {
		return
	}
	delete(routes.byRequest, id)
	if route.timer != nil {
		route.timer.Stop()
	}
	controllerRoutes := routes.byController[route.Controller]
	delete(controllerRoutes, id)
	if len(controllerRoutes) == 0 {
		delete(routes.byController, route.Controller)
	}
	for _, udid := range route.Devices {
		deviceRoutes := routes.byDevice[udid]
		delete(deviceRoutes, id)
		if len(deviceRoutes) == 0 {
			delete(routes.byDevice, udid)
		}
	}
}

func (routes *binaryRouteIndex) removeControllerLocked(conn *SafeConn) {
	for id, route := range routes.byController[conn] {
		routes.removeLocked(id, route)
	}
}

func (routes *binaryRouteIndex) removeDeviceLocked(udid string) {
	for id, route := range routes.byDevice[udid] {
		routes.removeLocked(id, route)
	}
}
