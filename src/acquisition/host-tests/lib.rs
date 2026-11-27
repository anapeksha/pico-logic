#![allow(dead_code)]
use pio as instructions;
#[path = "../program.rs"]
mod program;

#[cfg(test)]
mod tests {
    use super::program::program;
    use protocol::{Trigger, TriggerMode};

    fn pattern(mask: u8, value: u8) -> Trigger {
        Trigger {
            mode: TriggerMode::Pattern,
            mask,
            value,
            ..Trigger::default()
        }
    }

    // Small independent decoder for the emitted subset, using raw instruction
    // fields rather than the assembler's decoder. Models right OUT/IN shifts
    // and autopush32, not electrical synchronization or FIFO/DMA bus timing.
    #[derive(Default)]
    struct Machine {
        pc: usize,
        x: u32,
        y: u32,
        osr: u32,
        isr: u32,
        bits: u8,
        irq: bool,
        words: Vec<u32>,
        samples: usize,
    }
    impl Machine {
        fn step(&mut self, code: &[u16], pins: u32, count: u32) {
            let i = code[self.pc];
            assert_eq!(i & 0x1f00, 0, "no instruction delays/side-set");
            self.pc += 1;
            let operand = (i >> 5) & 7;
            match i >> 13 {
                0 => {
                    let take = match operand {
                        0 => true,
                        1 => self.x == 0,
                        4 => {
                            let old = self.y;
                            self.y = self.y.wrapping_sub(1);
                            old != 0
                        }
                        _ => panic!("unexpected branch {i:04x}"),
                    };
                    if take {
                        self.pc = (i & 31) as usize;
                    }
                }
                2 => {
                    assert_eq!(i, 0x4008); // IN PINS,8
                    self.isr = (self.isr >> 8) | ((pins & 255) << 24);
                    self.bits += 8;
                    self.samples += 1;
                    if self.bits == 32 {
                        self.words.push(self.isr);
                        self.bits = 0;
                    }
                }
                3 => {
                    assert_eq!(i & 31, 1);
                    let bit = self.osr & 1;
                    self.osr >>= 1;
                    match operand {
                        1 => self.x = bit,
                        3 => (),
                        _ => panic!("unexpected OUT"),
                    }
                }
                4 => {
                    assert_eq!(i, 0x80a0);
                    self.osr = count - 1;
                }
                5 => match i {
                    0xa047 => self.y = self.osr, // MOV Y,OSR
                    0xa0e0 => self.osr = pins,   // MOV OSR,PINS
                    _ => panic!("unexpected MOV {i:04x}"),
                },
                6 => {
                    assert_eq!(i, 0xc000);
                    self.irq = true;
                }
                _ => panic!("unexpected instruction {i:04x}"),
            }
        }
    }

    #[test]
    fn every_pattern_fits_and_preserves_capture_tail() {
        for mask in 1..=255u8 {
            for value in 0..=255u8 {
                let p = program(pattern(mask, value));
                let expected = 15 + mask.count_ones() + (mask & !value).count_ones();
                assert_eq!(p.code.len(), expected as usize);
                assert!(p.code.len() <= 31);
                assert_eq!(&p.code[..3], &[0x80a0, 0xa047, 0xa0e0]);
                let end = p.code.len();
                assert_eq!(p.code[end - 4], 0xc000);
                assert_eq!(p.code[end - 3], 0x4008);
                assert_eq!(p.code[end - 2], 0x0080 | (end - 3) as u16);
                assert_eq!(p.code[end - 1], (end - 1) as u16);
            }
        }
        assert_eq!(program(pattern(255, 0)).code.len(), 31);
    }

    #[test]
    fn exhaustive_mask_value_and_snapshot_matching() {
        for mask in 1..=255u8 {
            for value in 0..=255u8 {
                let p = program(pattern(mask, value));
                for pins in 0..=255u32 {
                    let mut m = Machine {
                        pc: 2,
                        y: 123,
                        ..Machine::default()
                    };
                    m.step(&p.code, pins, 4); // Snapshot once.
                    let mut cycles = 1;
                    while m.pc != 2 && !m.irq {
                        // All live pins change after MOV, which must not alter
                        // the decision about the captured snapshot.
                        m.step(&p.code, !pins, 4);
                        cycles += 1;
                        assert!(cycles <= 18);
                    }
                    assert_eq!(m.irq, (pins as u8 & mask) == (value & mask));
                    assert_eq!(m.y, 123, "matcher must preserve finite counter");
                }
            }
        }
    }

    #[test]
    fn mismatch_reloads_snapshot_and_matches_within_latency_bound() {
        let p = program(pattern(255, 0));
        let mut m = Machine::default();
        m.step(&p.code, 128, 4);
        m.step(&p.code, 128, 4);
        // Last bit mismatches: longest retry path, 18 cycles to next MOV.
        for _ in 0..18 {
            m.step(&p.code, 128, 4);
        }
        assert_eq!(m.pc, 2);
        assert!(!m.irq);
        m.step(&p.code, 0, 4);
        let mut cycles = 1;
        while m.samples == 0 {
            m.step(&p.code, 255, 4);
            cycles += 1;
            assert!(cycles <= 19); // Includes the first IN's execution cycle.
        }
        assert!(m.irq);
        assert_eq!(cycles, 19); // First IN starts 18 cycles after MOV starts.
    }

    #[test]
    fn finite_counter_and_chronological_little_endian_packing() {
        for trigger in [Trigger::default(), pattern(255, 0xa5), pattern(0x81, 0)] {
            let p = program(trigger);
            for count in [4, 8, 131072] {
                let mut m = Machine::default();
                let mut cycles = 0;
                while m.pc != p.code.len() - 1 {
                    let pins = if m.irq {
                        m.samples as u32 & 255
                    } else {
                        trigger.value as u32
                    };
                    m.step(&p.code, pins, count);
                    cycles += 1;
                    assert!(cycles <= count * 2 + 32);
                }
                for _ in 0..64 {
                    m.step(&p.code, 0, count);
                }
                assert_eq!(m.samples, count as usize);
                assert_eq!(m.bits, 0);
                let bytes: Vec<_> = m.words.iter().flat_map(|w| w.to_le_bytes()).collect();
                assert_eq!(bytes.len(), count as usize);
                for (i, byte) in bytes.iter().enumerate() {
                    assert_eq!(*byte, i as u8);
                }
            }
        }
    }
}
