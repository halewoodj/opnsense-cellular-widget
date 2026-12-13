# OPNsense plugin catalogue

The standalone package is distributed through GitHub releases. If OPNsense accepts the plugin into its collection, users can install and update it through **System → Firmware → Plugins**. [OPNsense plugin collection](https://github.com/opnsense/plugins) · [Firmware documentation](https://docs.opnsense.org/manual/firmware.html)

## Submission path

1. Open a new-plugin issue in `opnsense/plugins` and give the maintainers time to discuss scope and placement.
2. Decide on a licence before submitting code. The upstream contribution guide requires BSD-2-Clause for pull requests and disclosure of AI tool use, including name and model.
3. If the maintainers invite a PR, adapt the existing runtime files to the upstream plugin layout with a plugin Makefile, `pkg-descr` and a `src/` tree. Use the category they recommend. Submit source through the upstream build system and record the actual test coverage. Identify a maintainer before committing to ongoing support.

[Upstream contribution guide](https://github.com/opnsense/plugins/blob/master/CONTRIBUTING.md) · [OPNsense plugin packaging example](https://docs.opnsense.org/development/examples/helloworld.html)

## Draft proposal

**New plugin proposal for read-only cellular modem telemetry**

OPNsense can use a cellular modem as an ordinary WAN interface, but the dashboard does not show the modem’s registration, radio signal or carrier details. Would the project consider a small community plugin that adds this status to the dashboard?

The widget reports the state of an assigned OPNsense interface and reads diagnostics from a dedicated serial AT port. The collector avoids serial ports configured for PPP. The widget does not configure the modem, change routes or manage failover. It uses Python’s standard library and OPNsense’s existing widget, ACL and configd facilities.

The standalone preview was verified on OPNsense 26.7.11p1 with a Quectel RM502Q-AE and an existing PPP session. USB Ethernet and MBIM interface detection are covered by simulated tests. The [project README](https://github.com/halewoodj/opnsense-cellular-widget) lists the current test coverage.

Would you prefer that we propose this as a standalone plugin, or integrate the dashboard display with an existing OPNsense facility? The standalone repository’s licence decision is pending. We understand that a code submission must comply with BSD-2-Clause.

OpenAI Codex (GPT-6) assisted with the implementation, testing, documentation and this draft.
