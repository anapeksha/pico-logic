//! PIO program generation, kept independent of the HAL for host encoding tests.
use super::instructions::*;
use protocol::{Trigger, TriggerMode};

pub(super) fn program(trigger: Trigger) -> Program<32> {
    let mut a = Assembler::<32>::new();
    a.pull(false, true);
    // Pattern checks consume X and OSR; Y remains the finite sample counter.
    a.mov(MovDestination::Y, MovOperation::None, MovSource::OSR);
    match trigger.mode {
        TriggerMode::Rising | TriggerMode::Falling => {
            let high = u8::from(trigger.mode == TriggerMode::Rising);
            a.wait(1 - high, WaitSource::GPIO, trigger.channel, false);
            a.wait(high, WaitSource::GPIO, trigger.channel, false);
        }
        TriggerMode::Level => a.wait(
            u8::from(trigger.level),
            WaitSource::GPIO,
            trigger.channel,
            false,
        ),
        TriggerMode::Pattern => {
            let mut snapshot = a.label();
            a.bind(&mut snapshot);
            // MOV PINS takes one simultaneous, synchronized input snapshot.
            // IN_BASE=0 maps its low bits to GPIO0..7. OUT shifts right with
            // autopull disabled, so later pin changes cannot mix snapshots.
            a.mov(MovDestination::OSR, MovOperation::None, MovSource::PINS);
            for bit in 0..8 {
                if trigger.mask & (1 << bit) == 0 {
                    a.out(OutDestination::NULL, 1);
                } else {
                    a.out(OutDestination::X, 1);
                    if trigger.value & (1 << bit) != 0 {
                        a.jmp(JmpCondition::XIsZero, &mut snapshot);
                    } else {
                        let mut next = a.label();
                        a.jmp(JmpCondition::XIsZero, &mut next);
                        a.jmp(JmpCondition::Always, &mut snapshot);
                        a.bind(&mut next);
                    }
                }
            }
            // Worst case: 2 setup + 1 snapshot + 8*3 checks + 4 tail = 31
            // instructions. All paths compare this OSR, never live pin bits.
        }
        TriggerMode::Immediate => (),
    }
    a.irq(false, false, 0, IrqIndexMode::DIRECT);
    let mut sample = a.label();
    a.bind(&mut sample);
    a.r#in(InSource::PINS, 8);
    a.jmp(JmpCondition::YDecNonZero, &mut sample);
    let mut done = a.label();
    a.bind(&mut done);
    a.jmp(JmpCondition::Always, &mut done);
    a.assemble_program()
}
