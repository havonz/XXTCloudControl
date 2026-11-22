# vpnconf.create

`vpnconf.create(config)` submits a VPN configuration for the device to save. For IKEv2, set `VPNType = "IKEv2"` and always supply `VPNRemoteIdentifier` explicitly, even when it equals `server`. Use the connection address for `server` and the remote ID configured on the VPN server for `VPNRemoteIdentifier`.

```lua
local accepted = vpnconf.create{
    dispName = "Work IKEv2",
    VPNType = "IKEv2",
    server = "192.0.2.10",
    VPNRemoteIdentifier = "vpn.example.com",
    authorization = "your_account",
    password = "your_password",
}
```
