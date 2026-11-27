# CYW43439 radio assets

Downloaded from the official Embassy repository's `cyw43-firmware/` directory.
Upstream commit at retrieval: `2436d8e028692f2addb372bee693e3aa76207fb5`.
Source: https://github.com/embassy-rs/embassy/tree/2436d8e028692f2addb372bee693e3aa76207fb5/cyw43-firmware

Redistribution terms are included verbatim in
`LICENSE-permissive-binary-license-1.0.txt`; these binary assets are not covered
by the application's MIT/Apache license. `nvram_rp2040.bin` is Embassy's Pico W
board configuration, also used for the CYW43439 on Pico 2 W.

SHA-256 checksums:

```text
5555e0261da2610a500d68c18d895cace0152bbefbf76f4aa683ebce77e3d7eb  43439A0.bin
e712b3d218e8b1e2747b092e03b8b0afcb8c8c8e355d2a4a0d47b493800f3f89  43439A0_clm.bin
4904bdbb0c937bd0ac2eb2a1d62f2da4dd90e32082384e02874e8d671b0f330d  nvram_rp2040.bin
5f65b8a496ac27afda41917c18cb6e690b4a022df1f5a12ea823eb38a287f50e  LICENSE-permissive-binary-license-1.0.txt
```

Firmware/CLM/NVRAM are compiled into flash. Building does not download anything.
The application enables WPA2-AES-PSK AP mode, without internet routing or DNS.
