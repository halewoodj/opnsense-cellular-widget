# Cellular widget for OPNsense

A read-only dashboard widget for a cellular modem and its assigned WAN. It shows registration and SIM state, serving and secondary carriers, antenna readings, modem and USB mode details, and the age of the last successful modem reading.

## Transport support

The widget follows a logical OPNsense interface when its assigned device changes. It checks IPv4 and IPv6 addresses and default routes on that device. **Active WAN** means that the interface holds at least one system default route. **WAN standby** means it has an address and another interface holds the default route for that address family. **WAN connected** means it has an address while that address family has no system default route. Gateway monitoring and policy routing are managed separately in OPNsense.

| OPNsense data path | Widget data-link label |
| --- | --- |
| Serial PPP using the assigned PPP device | PPP over USB serial |
| ECM, NCM or RNDIS presented as a USB Ethernet device | USB Ethernet |
| FreeBSD MBIM device, typically `umb0` | MBIM |
| An exposed QMI or RmNet device or a generic WWAN interface | QMI (RmNet) or Mobile broadband |
| Another assigned device with an IP address | Network interface |

The configured USB mode is displayed separately from the data-link label. Quectel modem replies for QMI/RmNet, ECM, MBIM, RNDIS and NCM are decoded. Unknown numeric replies are displayed as reported. The host must expose a usable data interface for the selected mode and OPNsense must be configured to bring the link up.

The modem reader is independent of the WAN interface. If the AT port disappears, the widget keeps the last successful radio sample with a stale warning and continues showing the current WAN state. Radio telemetry uses Quectel AT commands and has been verified on an RM502Q-AE. Other firmwares may return a subset of the readings.

## Install

Download the package from the [latest GitHub release](https://github.com/halewoodj/opnsense-cellular-widget/releases/latest). It was built and verified on OPNsense 26.7.11p1 on FreeBSD 15.1, amd64. Build and validate the package on the intended OPNsense release for other targets.

1. Install the package from a root shell with `pkg add ./os-cellular-widget-3.0.1-freebsd15-amd64.pkg` for the pre-built release, or use the filename created by the local build.
2. On a first installation, run `service configd restart` to register the status action.
3. The collector runs every minute. To populate the first sample immediately, run `/usr/local/bin/python3 /usr/local/opnsense/scripts/cellular-widget/read_status.py --collect`.
4. Add **Cellular** from the Lobby dashboard’s widget picker. The **Lobby: Cellular widget** privilege grants access to the status endpoint for delegated users.

To upgrade, install the newer package with `pkg add ./<new-package-filename>` and reload the dashboard. After an OPNsense upgrade, check that the package is still installed and that the collector still reports the expected interface. If the FreeBSD package ABI changes, build a package on the new target release.

To uninstall, remove **Cellular** from the dashboard and run `pkg delete os-cellular-widget` followed by `service configd restart`. The optional local settings file is kept for reuse. Remove it separately if you want to discard those settings.

## Configure

The optional local settings file is `/usr/local/etc/cellular-widget.json`. It is separate from the package and persists across package upgrades. Set its owner to root and permissions to `0644`. Edit the values in `cellular-widget.example.json` for your installation before copying it to that path.

- **interface** is the OPNsense logical name, such as `opt7`, `wan` or `lan`. Use the name in the **Identifier** column in **Interfaces → Assignments**. The widget follows that assignment across device changes. When this is omitted, it selects a uniquely identifiable cellular assignment. Set the identifier explicitly when multiple candidates are present or when a USB Ethernet interface lacks a cellular description.
- **at_port** is the modem’s dedicated AT callout device. Confirm the port against the adapter documentation and the router’s device listing. When this is omitted, discovery uses FreeBSD’s serial inventory and the two documented AT-capable positions on an unambiguous four-port Quectel RM5xx/RG5xx layout. For a different port layout or an ambiguous multi-modem installation, supply the dedicated AT port explicitly.
- **network_aliases** is an optional map of PLMNs to reported-name and display-name pairs. Matching uses the modem’s reported name and PLMN.

The collector checks serial devices against every configured PPP port and checks for other processes using the AT port before opening it. It sends diagnostic queries and leaves USB mode, dialling, APN configuration and routing to the modem and OPNsense. A PPP APN is shown when it belongs to the selected PPP profile.

Run `configctl cellularwidget read` to inspect the local, cached status, including the WAN interface, transport, sample timestamps and any modem reading error.
If the local settings file contains invalid JSON or an unsupported field value, the widget retains its last available reading and flags the settings file.

## Troubleshoot

| What the widget shows | What to check |
| --- | --- |
| Cellular interface not found | Confirm the logical identifier under **Interfaces → Assignments**. Set `interface` explicitly if discovery is ambiguous. |
| No modem reading or stale radio data | Confirm that the dedicated AT callout device exists and is idle. Set `at_port` explicitly if your modem exposes a different serial layout. |
| No fresh samples after installation | Check `configctl cellularwidget read` from a root shell. Restart `configd` if the action is missing, then run the collector once to get the first sample. |
| WAN standby despite cellular traffic | Check the system default route and the firewall’s gateway rules. Policy-routed traffic can use cellular while the system default route stays on another WAN. |

## Build and test

From an OPNsense build host with Python and FreeBSD `pkg`, run `python3 build-package.py --output dist`. The build recalculates package file hashes from `root/`. The package contains the widget, its status endpoint and the collector.

- Backend tests use the Python standard library. Run `python3 -B tests/test_status.py`.
- Browser rendering and interaction logic can be tested with the mock DOM suite. Run `npm ci --prefix tests --ignore-scripts` and then `npm test --prefix tests`. Node and the test dependencies are only needed for development.

The tests exercise PPP, MBIM, the USB Ethernet paths and alternative interface names with sample addresses and routes. Validate disconnect, reconnect and boot behaviour on the intended modem and firmware before using a new data path for production failover.

## Licence

The project licence is pending.
