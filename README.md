# Cellular widget for OPNsense

A read-only dashboard widget for a cellular modem and its assigned WAN. It shows registration and SIM state, serving and secondary carriers, antenna readings, modem and USB mode details, and the age of the last successful modem reading.

<!-- The preview uses synthetic modem readings. -->
![Cellular widget showing an LTE anchor, a 5G carrier, signal measurements and modem details](docs/cellular-preview.png)

## Compatibility

| OPNsense / platform | Modem | Data link | Verification |
| --- | --- | --- | --- |
| 26.7.11p1 / FreeBSD 15.1 amd64 | Quectel RM502Q-AE, `RM502QAEAAR13A04M4G_01.200.01.200` | PPP | v3.0.1 verified on hardware with an existing PPP session |
| FreeBSD 15.1 amd64 build VM | None | — | Release workflow installs the package, checks file integrity and removes the package |
| Simulated OPNsense interfaces | Test fixtures | PPP, USB Ethernet, MBIM, QMI/RmNet and other WWAN paths | Transport, route state and stale-reading tests |
| OPNsense on physical hardware | Quectel RM502Q-AE or RM520N-GL | ECM or MBIM | Hardware verification pending |

Quectel USB mode detection covers ECM, NCM, RNDIS, MBIM and QMI replies. Modem firmware, serial layout and FreeBSD driver support affect which readings and interfaces are available.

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

From a root shell, check the package ABI with `pkg config ABI`. The [prebuilt package](https://github.com/halewoodj/opnsense-cellular-widget/releases) targets `FreeBSD:15:amd64`. Build and validate on the intended OPNsense release for other targets.

Download the package and `SHA256SUMS` from the same release. On the OPNsense host, compare the output of `sha256 -q os-cellular-widget-3.1.0-freebsd15-amd64.pkg` with the hash in `SHA256SUMS`. For CI-built packages, you can also verify provenance from a workstation with the GitHub CLI.

```sh
gh attestation verify os-cellular-widget-3.1.0-freebsd15-amd64.pkg --repo halewoodj/opnsense-cellular-widget
```

1. Run `pkg add ./os-cellular-widget-3.1.0-freebsd15-amd64.pkg` from a root shell, using the actual filename if building locally.
2. Run `service configd restart` to register the status action.
3. Run the preflight check below. When it reports `"ready": true`, the collector has an interface assignment and an available AT candidate.
4. Wait for the minute-based collector or run the same script with `--collect` for the first reading. `configctl cellularwidget read` should return JSON with `"ok": true`, a modem sample timestamp and a `link` object.
5. Add **Cellular** from the Lobby dashboard’s widget picker and save the layout. Give delegated users the **Lobby: Cellular widget** privilege.

```sh
/usr/local/bin/python3 /usr/local/opnsense/scripts/cellular-widget/read_status.py --preflight
```

### Upgrade, rollback and uninstall

- **Upgrade.** Install the newer package with `pkg add`, restart `configd`, run preflight and reload the dashboard. After an OPNsense upgrade, verify that the package is still installed and its ABI still matches.
- **Rollback.** Keep a verified copy of the previous package. Run `pkg delete os-cellular-widget`, install the previous package with `pkg add`, restart `configd` and reload the dashboard.
- **Uninstall.** Remove **Cellular** from the dashboard, run `pkg delete os-cellular-widget` and restart `configd`. The optional local settings and runtime cache can be deleted separately at `/usr/local/etc/cellular-widget.json` and `/var/run/cellular-widget-status.json` if you want to clear saved data.

## Configure

The optional local settings file is `/usr/local/etc/cellular-widget.json`. It is separate from the package and persists across package upgrades. Set its owner to root and permissions to `0644`. Edit the values in `cellular-widget.example.json` for your installation before copying it to that path.

- **interface** is the OPNsense logical name, such as `opt7`, `wan` or `lan`. Use the name in the **Identifier** column in **Interfaces → Assignments**. The widget follows that assignment across device changes. When this is omitted, it selects a uniquely identifiable cellular assignment. Set the identifier explicitly when multiple candidates are present or when a USB Ethernet interface lacks a cellular description.
- **at_port** is the modem’s dedicated AT callout device. Confirm the port against the adapter documentation and the router’s device listing. When this is omitted, discovery uses FreeBSD’s serial inventory and the two documented AT-capable positions on an unambiguous four-port Quectel RM5xx/RG5xx layout. For a different port layout or an ambiguous multi-modem installation, supply the dedicated AT port explicitly.
- **network_aliases** is an optional map of PLMNs to reported-name and display-name pairs. Matching uses the modem’s reported name and PLMN.

The collector checks serial devices against every configured PPP port and checks for other processes using the AT port before opening it. It sends diagnostic queries and leaves USB mode, dialling, APN configuration and routing to the modem and OPNsense. A PPP APN is shown when it belongs to the selected PPP profile.

Run `configctl cellularwidget read` to inspect the local, cached status, including the WAN interface, transport, sample timestamps and any modem reading error.
If the local settings file contains invalid JSON or an unsupported field value, the widget retains its last available reading and flags the settings file.

Preflight checks the assignments, serial inventory and port availability. It reports the selected interface and AT candidate, or a reason such as `selectInterface`, `busyPort` or `reservedPort`. It sends no AT commands. When it reports an available port, run the collector to verify that the modem replies.

## Troubleshoot

| What the widget shows | What to check |
| --- | --- |
| Cellular interface not found | Confirm the logical identifier under **Interfaces → Assignments**. Set `interface` explicitly if discovery is ambiguous. |
| No modem reading or stale radio data | Confirm that the dedicated AT callout device exists and is idle. Set `at_port` explicitly if your modem exposes a different serial layout. |
| No fresh samples after installation | Check `configctl cellularwidget read` from a root shell. Restart `configd` if the action is missing, then run the collector once to get the first sample. |
| WAN standby despite cellular traffic | Check the system default route and the firewall’s gateway rules. Policy-routed traffic can use cellular while the system default route stays on another WAN. |

For a public bug report, use **Copy diagnostics** in the widget and review the text before sharing. It includes versions, transport and collector status. Site-specific addresses, operator names, serial paths, APNs and cell details are omitted.

## Build and test

From an OPNsense build host with Python and FreeBSD `pkg`, run `python3 build-package.py --output dist`. The build recalculates package file hashes from `root/`. The package contains the widget, its status endpoint and the collector.

- Backend tests use the Python standard library. Run `python3 -B tests/test_status.py`.
- Browser rendering and interaction logic can be tested with the mock DOM suite. Run `npm ci --prefix tests --ignore-scripts` and then `npm test --prefix tests`. Node and the test dependencies are only needed for development.

The tests exercise PPP, MBIM, the USB Ethernet paths and alternative interface names with sample addresses and routes. Validate disconnect, reconnect and boot behaviour on the intended modem and firmware before using a new data path for production failover.

Version tags trigger the [release build](.github/workflows/release.yml) on a clean FreeBSD VM. The workflow records a SHA-256 checksum and publishes a signed build attestation for the package. The VM checks the package lifecycle. Physical modem and OPNsense dashboard tests are recorded separately in the compatibility table.

## OPNsense plugin catalogue

This is a standalone package. The [catalogue submission notes](docs/catalogue.md) describe the upstream proposal and review path.

## Licence

The project licence is pending.
