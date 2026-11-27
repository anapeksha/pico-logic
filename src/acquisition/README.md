# Acquisition handoff

`sampler` exclusively owns PIO0/SM0, DMA_CH0, GPIO0–7 and a lent aligned capture buffer. Main retains the sole static 131072-byte allocation; the task never duplicates it. Root `Irqs` already binds both DMA0 and Wi-Fi DMA1 to DMA_IRQ_0. No new interrupt bindings or core1 executor are introduced.

## Implemented

- Finite hardware sampling: IN PINS,8 / JMP Y--, two PIO cycles per sample, exactly the configured count, then a hardware self-loop with no further FIFO pushes.
- Right-shift/autopush32, four chronological sample bytes per little-endian u32, DMA byte swap disabled. All eight pins are physically sampled; channel_mask is selection metadata, not byte compaction.
- Immediate, rising (wait low then high), falling (wait high then low), and level triggers implemented with PIO WAIT GPIO. Pattern triggers use a simultaneous MOV OSR,PINS snapshot and masked bit comparisons in PIO (no CPU scan). Trigger IRQ0 transitions Armed through Triggered to Capturing; this is software-observed and may be brief or delayed by executor scheduling. No fabricated progress: captured_samples stays zero until full completion.
- Abort and timeout cover both armed and capturing phases. timeout_ms=0 waits indefinitely. Nonzero timeout is a whole-operation deadline, not only an arming timeout. Cancelled captures return no partial data.
- Before every capture: disable, restart, flush FIFOs, clear IRQs and sticky RXSTALL, reload program/counter and divider. DMA starts before synchronized clock-divider restart/SM enable. After every outcome: DMA future has completed/dropped, disable/restart/flush, release instruction memory, then return buffer and metadata.
- Embassy RP 0.10 Transfer::drop aborts DMA and synchronously waits for BUSY to clear, with compiler fences in the driver. No CPU polling of samples or trigger pins occurs. DMA cancellation has the driver's short hardware-stop busy wait.
- RXSTALL (autopush blocked by full FIFO) rejects the entire capture with Error. Finite PIO count prevents a normal end-of-transfer scheduling delay from causing false FIFO stalls. DMA bus errors use the driver's panic handler, not a recoverable API error.

## Clock

Runtime `clk_sys_freq()` and protocol::rate_divider(clock, rate, 2) determine the divider. Only exactly representable rates are accepted so existing API/header sample_rate remains truthful. Default Embassy RP235x crystal configuration is 150 MHz: divider values for 100 kHz, 500 kHz, 1 MHz, 2 MHz, 5 MHz, 10 MHz are respectively 750, 150, 75, 37.5, 15, 7.5. Two cycles per sample make half-integer dividers give integral sample intervals. Crystal tolerance, synchronizer latency, trigger latency and throughput under Wi-Fi contention have not been measured on hardware.

## Limitations

- Pretrigger is already rejected by protocol validation. Pattern is now a real hardware trigger, reported with the existing protocol::TriggerMode::Pattern wire value, not a postprocess kind.
- trigger_index=0 means first post-trigger sample. No pretrigger history or precise captured edge index is claimed. Trigger is observed at the divided PIO clock, through normal GPIO synchronization; short pulses can be missed. A falling/rising arm requires observing the opposite level first.
- The dashboard accepts all five trigger-mode codes (Immediate=0, Rising=1, Falling=2, Level=3, Pattern=4), enables advertised hardware triggers, and labels the marker as the first post-trigger sample. The byte is a mode, not a hardware/postprocessing category.
- Only compile/host validation performed; no attached-board capture, timing, contention, abort stress, or network-liveness measurement. Async sampling leaves core0 available to the network but real concurrent performance remains to be tested.

## Pattern implementation and latency

`program.rs` generates at most 31 instructions: 2 setup (PULL; MOV Y,OSR), 1 snapshot, up to 24 bit-check instructions, and 4 tail instructions (IRQ; IN; JMP Y--; done JMP). Unmasked bits use OUT NULL,1; masked bits use OUT X,1. Expected one branches back on !X; expected zero branches over a mismatch JMP on !X. Every mismatch returns to MOV OSR,PINS, so a fresh simultaneous snapshot is checked. Y preserves the sample counter for every trigger mode.

Embassy RP 0.10 ShiftDirection defaults to Right; acquisition explicitly sets shift_out Right, threshold32, auto_fill=false. This prevents snapshot replacement by autopull. MOV's input pin group uses IN_BASE=0; RP235x IN_COUNT configured by set_in_pins exposes GPIO0..7 in the low eight bits (the PAC documents this mask as applying to MOV x,PINS as well as IN). No comparisons read live pins after MOV.

Maximum snapshot-to-next-snapshot distance is 18 PIO cycles, including the longest mismatch path. For a matching snapshot, the first IN starts at most 18 cycles after MOV starts (1 MOV + 8 OUT + up to 8 conditional JMP + IRQ). Thus conservative elapsed bounds are 18*ceil(divider) system-clock periods, plus input synchronization latency. A stable pattern arriving just after a snapshot can take up to 36*ceil(divider) clocks to the first sample, plus synchronization. Actual check rate is not the configured sample rate, short patterns can be missed, and the matched snapshot is not inserted into the capture. trigger_index remains zero for the first subsequent IN sample.

## Validation

Run the acquisition-only standalone host harness without changing the firmware workspace:

```sh
cargo test --manifest-path src/acquisition/host-tests/Cargo.toml --target aarch64-apple-darwin --target-dir target/acquisition-host-tests --offline
```

All 4 tests pass: every mask/value instruction-count and tail encoding; exhaustive 255 masks × 256 values × 256 snapshots with live pins changing after MOV; mismatch snapshot refresh and 18-cycle bound; finite 4/8/131072-sample capture and chronological word packing. These decode emitted instruction words independently of the assembler decoder, but are not hardware/FIFO/DMA timing tests. Both firmware debug and release builds pass after adding pattern support. Cancellation/ownership code is unchanged.

## Previous baseline ELF measurement (before pattern support)

The following figures are historical baseline measurements, not sizes of the updated pattern-trigger firmware.

`cargo build` and `cargo build --release` pass. Existing host tests pass: `cargo test -p protocol -p capture-format --target aarch64-apple-darwin` (8 tests). Dependency proc-macro-error2 emits a future-compatibility warning.

ELF32 section measurements, including network/dashboard and the capture buffer:

| Profile |  .text | .rodata | .data |   .bss | .uninit | Static RAM total |
| ------- | -----: | ------: | ----: | -----: | ------: | ---------------: |
| Debug   | 291348 |  318228 |   132 | 217992 |    1024 |           219148 |
| Release | 269780 |  289852 |   132 | 217944 |    1024 |           219100 |

Flash-addressed allocated sections total 609872 debug / 559928 release bytes; add 132 bytes for the .data load image and linker padding. Static RAM total excludes runtime stack usage and alignment gaps; it is not peak measured RAM. Unstripped ELF file sizes (with debug information) are 14060472 / 7686708 bytes, not flash consumption.
