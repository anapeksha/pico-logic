# Security policy

Pico Logic is an experimental bench instrument, not an authenticated multi-user service. Use it only on trusted networks. Its documented setup AP password is public and is not an authentication boundary.

## Report a vulnerability privately

If GitHub private vulnerability reporting is enabled, use **Security → Report a vulnerability**. Otherwise, use the support issue form only to request a private contact channel, without disclosing vulnerability details publicly.

A private report should include the affected revision, deployment mode, impact, reproduction steps, and any suggested mitigation. Redact private Wi-Fi credentials, tokens, unrelated network details, and captured data that you do not intend to disclose.

Runtime Wi-Fi credentials are not compiled into ordinary build ELF/UF2 artifacts. Device flash readbacks, including dumps packaged as firmware files, can contain plaintext credentials: do not publish or attach them. Do not exploit systems you do not own or have explicit permission to test.

## Network and credential boundaries

Provision only from the board’s direct `http://192.168.4.1/` setup/recovery AP page on a trusted bench. The public AP password does not make setup private. HTTP is plaintext; saved WPA2 Personal credentials are plaintext in the final 32 KiB of flash. Clearing credentials is logical removal, not secure erasure of previous records. Do not rely on clear to sanitize a board before sharing it.

Network configuration writes and explicit restart require AP mode, Host `192.168.4.1` (optional `:80`), `X-Pico-Setup: 1` and same-origin browser checks. No CORS is enabled. These are cross-origin/rebinding mitigations, not client authentication; local clients can supply the headers. Do not rewrite Origin headers in development proxies to bypass them. The development-only mock permits same-origin localhost setup but does not join networks.

Network GET responses expose sanitized connection/address/configured state, not SSID or password. Successful station mode exposes unauthenticated reads and capture controls on the LAN without a concurrent setup AP. Use only a trusted LAN; do not expose the instrument to the internet or add port forwarding. The setup AP provides no internet forwarding.

Saving or clearing credentials applies on next boot; restart is explicit. Capture-active guards and download borrowing prevent setup writes/explicit restart from racing acquisition or borrowed capture data. Recovery from an unhealthy radio can nevertheless reset the MCU, including during a capture. Authentication plus DHCP has a shared 30-second deadline; sustained station loss returns to AP, with an eight-second recovery deadline before reset. Radio initialization and executor hard hangs are not guaranteed bounded, and physical wireless recovery, persistence and power-loss behavior remain unqualified.

## Browser workers

Decoder analysis and exports require Web Workers. The bundled inline worker uses `blob:` URLs, so deployment CSP must allow them through `worker-src`. Unsupported or blocked workers fail explicitly rather than falling back to synchronous analysis. Do not weaken unrelated origin protections to enable workers.

There is no promised response time or production-security qualification. Fixes and affected versions should be documented when a report is resolved.
