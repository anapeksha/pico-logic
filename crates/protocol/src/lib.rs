#![no_std]
//! Allocation-free capture configuration and hardware-independent capture helpers.
use serde::{Deserialize, Serialize};

pub const MAX_SAMPLE_COUNT: usize = 131_072;
pub const SUPPORTED_SAMPLE_RATES: [u32; 6] = [
    100_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000,
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum TriggerMode {
    #[default]
    Immediate = 0,
    Rising = 1,
    Falling = 2,
    Level = 3,
    Pattern = 4,
}
impl TriggerMode {
    pub const fn from_code(code: u8) -> Option<Self> {
        match code {
            0 => Some(Self::Immediate),
            1 => Some(Self::Rising),
            2 => Some(Self::Falling),
            3 => Some(Self::Level),
            4 => Some(Self::Pattern),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Trigger {
    pub mode: TriggerMode,
    pub channel: u8,
    pub level: bool,
    pub value: u8,
    pub mask: u8,
    pub pretrigger_percent: u8,
    /// Zero means no timeout. Timing is supplied by the caller, not a clock in this crate.
    pub timeout_ms: u32,
}
impl Default for Trigger {
    fn default() -> Self {
        Self {
            mode: TriggerMode::Immediate,
            channel: 0,
            level: true,
            value: 0,
            mask: 0xff,
            pretrigger_percent: 0,
            timeout_ms: 0,
        }
    }
}
impl Trigger {
    /// Edges require a previous sample; an initial high/low is not itself an edge.
    pub fn matches(&self, previous: Option<u8>, current: u8) -> bool {
        match self.mode {
            TriggerMode::Immediate => true,
            TriggerMode::Pattern => current & self.mask == self.value & self.mask,
            _ => {
                let Some(bit) = 1u8.checked_shl(u32::from(self.channel)) else {
                    return false;
                };
                let high = current & bit != 0;
                match self.mode {
                    TriggerMode::Level => high == self.level,
                    TriggerMode::Rising => previous.is_some_and(|p| p & bit == 0) && high,
                    TriggerMode::Falling => previous.is_some_and(|p| p & bit != 0) && !high,
                    _ => false,
                }
            }
        }
    }
    pub fn timed_out(&self, elapsed_ms: u64) -> bool {
        self.timeout_ms != 0 && elapsed_ms >= u64::from(self.timeout_ms)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CaptureConfig {
    pub sample_rate: u32,
    pub sample_count: usize,
    pub channel_mask: u8,
    pub trigger: Trigger,
}
impl Default for CaptureConfig {
    fn default() -> Self {
        Self {
            sample_rate: 1_000_000,
            sample_count: 65_536,
            channel_mask: 0xff,
            trigger: Trigger::default(),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConfigError {
    UnsupportedSampleRate,
    InvalidSampleCount,
    EmptyChannelMask,
    InvalidTriggerChannel,
    TriggerChannelDisabled,
    EmptyTriggerMask,
    TriggerMaskDisabled,
    InvalidPretriggerPercent,
    UnsupportedPretrigger,
}
impl CaptureConfig {
    pub fn validate(&self) -> Result<(), ConfigError> {
        use ConfigError::*;
        if !SUPPORTED_SAMPLE_RATES.contains(&self.sample_rate) {
            return Err(UnsupportedSampleRate);
        }
        if self.sample_count == 0
            || self.sample_count > MAX_SAMPLE_COUNT
            || !self.sample_count.is_multiple_of(4)
        {
            return Err(InvalidSampleCount);
        }
        if self.channel_mask == 0 {
            return Err(EmptyChannelMask);
        }
        if self.trigger.pretrigger_percent > 100 {
            return Err(InvalidPretriggerPercent);
        }
        if self.trigger.pretrigger_percent != 0 {
            return Err(UnsupportedPretrigger);
        }
        match self.trigger.mode {
            TriggerMode::Immediate => (),
            TriggerMode::Pattern => {
                if self.trigger.mask == 0 {
                    return Err(EmptyTriggerMask);
                }
                if self.trigger.mask & !self.channel_mask != 0 {
                    return Err(TriggerMaskDisabled);
                }
            }
            _ => {
                if self.trigger.channel >= 8 {
                    return Err(InvalidTriggerChannel);
                }
                if self.channel_mask & (1 << self.trigger.channel) == 0 {
                    return Err(TriggerChannelDisabled);
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptureState {
    #[default]
    Idle,
    Configured,
    Armed,
    Triggered,
    Capturing,
    Complete,
    Aborted,
    TimedOut,
    Cancelled,
    Error,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CaptureEvent {
    Configure,
    BeginCapture,
    Fail,
    Cancel,
    Arm,
    Trigger,
    Finish,
    Abort,
    Timeout,
    Reset,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TransitionError {
    pub state: CaptureState,
    pub event: CaptureEvent,
}
impl CaptureState {
    /// Invalid events leave the state unchanged. Reset is allowed only when not active.
    /// `Configure` records caller-validated configuration; it does not validate a config.
    /// `Idle -> Armed` remains available for legacy callers, which must also validate
    /// before arming. `Trigger` now requires a subsequent `BeginCapture` event.
    pub fn transition(&mut self, event: CaptureEvent) -> Result<(), TransitionError> {
        use CaptureEvent::*;
        use CaptureState::*;
        let next = match (*self, event) {
            (Idle | Configured, Configure) => Configured,
            (Idle | Configured, Arm) => Armed,
            (Armed, Trigger) => Triggered,
            (Triggered, BeginCapture) => Capturing,
            (Capturing, Finish) => Complete,
            (Configured | Armed | Triggered | Capturing, Cancel) => Cancelled,
            (Configured | Armed | Triggered | Capturing, Fail) => Error,
            (Configured | Armed | Triggered | Capturing, Abort) => Aborted,
            (Armed, Timeout) => TimedOut,
            (Idle | Configured | Complete | Aborted | TimedOut | Cancelled | Error, Reset) => Idle,
            _ => {
                return Err(TransitionError {
                    state: *self,
                    event,
                });
            }
        };
        *self = next;
        Ok(())
    }
}

/// Map oldest-first logical positions into a circular buffer. `next_write` is
/// the next insertion index; partially filled buffers start at physical zero.
pub fn circular_index(
    capacity: usize,
    next_write: usize,
    len: usize,
    logical: usize,
) -> Option<usize> {
    if capacity == 0
        || next_write >= capacity
        || len > capacity
        || logical >= len
        || (len < capacity && next_write != len)
    {
        return None;
    }
    let start = if len == capacity { next_write } else { 0 };
    let remaining = capacity - start;
    Some(if logical >= remaining {
        logical - remaining
    } else {
        start + logical
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RateDivider {
    pub integer: u16,
    pub fractional: u8,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DividerError {
    ZeroInput,
    OutOfRange,
}
/// Nearest representable RP PIO 16.8 divider, for `cycles_per_sample`
/// instructions per sample. Integer zero encodes the hardware divisor 65536.
pub fn rate_divider(
    clock_hz: u32,
    sample_rate: u32,
    cycles_per_sample: u32,
) -> Result<RateDivider, DividerError> {
    if clock_hz == 0 || sample_rate == 0 || cycles_per_sample == 0 {
        return Err(DividerError::ZeroInput);
    }
    let denominator = u64::from(sample_rate) * u64::from(cycles_per_sample);
    let numerator = u64::from(clock_hz) * 256;
    if u64::from(clock_hz) < denominator {
        return Err(DividerError::OutOfRange);
    }
    let fixed = (numerator + denominator / 2) / denominator;
    if fixed > 65_536 * 256 {
        return Err(DividerError::OutOfRange);
    }
    Ok(RateDivider {
        integer: (fixed >> 8) as u16,
        fractional: fixed as u8,
    })
}

#[cfg(test)]
extern crate std;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn config_and_json() {
        let mut c = CaptureConfig::default();
        assert_eq!(c.validate(), Ok(()));
        let json = serde_json::to_string(&c).unwrap();
        assert!(json.contains("\"mode\":\"immediate\""));
        assert_eq!(serde_json::from_str::<CaptureConfig>(&json).unwrap(), c);
        for rate in SUPPORTED_SAMPLE_RATES {
            c.sample_rate = rate;
            assert!(c.validate().is_ok());
        }
        c.sample_rate = 42;
        assert_eq!(c.validate(), Err(ConfigError::UnsupportedSampleRate));
        c = CaptureConfig::default();
        for count in [0, 3, MAX_SAMPLE_COUNT + 4, usize::MAX] {
            c.sample_count = count;
            assert_eq!(c.validate(), Err(ConfigError::InvalidSampleCount));
        }
        c.sample_count = MAX_SAMPLE_COUNT;
        assert!(c.validate().is_ok());
        c.trigger.pretrigger_percent = 1;
        assert_eq!(c.validate(), Err(ConfigError::UnsupportedPretrigger));
        c.trigger.pretrigger_percent = 101;
        assert_eq!(c.validate(), Err(ConfigError::InvalidPretriggerPercent));
    }
    #[test]
    fn triggers() {
        let mut t = Trigger::default();
        assert!(t.matches(None, 0));
        t.mode = TriggerMode::Rising;
        assert!(!t.matches(None, 1));
        assert!(t.matches(Some(0), 1));
        assert!(!t.matches(Some(1), 1));
        t.mode = TriggerMode::Falling;
        assert!(t.matches(Some(1), 0));
        assert!(!t.matches(None, 0));
        t.mode = TriggerMode::Level;
        assert!(t.matches(None, 1));
        t.channel = 8;
        assert!(!t.matches(None, 1));
        t.mode = TriggerMode::Pattern;
        t.mask = 0x0f;
        t.value = 5;
        assert!(t.matches(None, 0xa5));
        assert!(!t.matches(None, 6));
        assert!(!t.timed_out(u64::MAX));
        t.timeout_ms = 10;
        assert!(!t.timed_out(9));
        assert!(t.timed_out(10));
    }
    #[test]
    fn validation_channels() {
        let mut c = CaptureConfig {
            channel_mask: 0,
            ..CaptureConfig::default()
        };
        assert_eq!(c.validate(), Err(ConfigError::EmptyChannelMask));
        c.channel_mask = 1;
        c.trigger.mode = TriggerMode::Rising;
        c.trigger.channel = 8;
        assert_eq!(c.validate(), Err(ConfigError::InvalidTriggerChannel));
        c.trigger.channel = 1;
        assert_eq!(c.validate(), Err(ConfigError::TriggerChannelDisabled));
        c.trigger.mode = TriggerMode::Pattern;
        c.trigger.mask = 0;
        assert_eq!(c.validate(), Err(ConfigError::EmptyTriggerMask));
        c.trigger.mask = 2;
        assert_eq!(c.validate(), Err(ConfigError::TriggerMaskDisabled));
    }
    #[test]
    fn states() {
        let mut s = CaptureState::Idle;
        assert!(s.transition(CaptureEvent::Finish).is_err());
        assert_eq!(s, CaptureState::Idle);
        for e in [
            CaptureEvent::Arm,
            CaptureEvent::Trigger,
            CaptureEvent::BeginCapture,
            CaptureEvent::Finish,
        ] {
            s.transition(e).unwrap();
        }
        assert_eq!(s, CaptureState::Complete);
        s.transition(CaptureEvent::Reset).unwrap();
        s.transition(CaptureEvent::Arm).unwrap();
        s.transition(CaptureEvent::Timeout).unwrap();
        assert_eq!(s, CaptureState::TimedOut);
        s.transition(CaptureEvent::Reset).unwrap();
        s.transition(CaptureEvent::Arm).unwrap();
        s.transition(CaptureEvent::Abort).unwrap();
        assert_eq!(s, CaptureState::Aborted);
    }
    #[test]
    fn explicit_lifecycle_and_active_exits() {
        use CaptureEvent::*;
        use CaptureState::*;
        let mut state = Idle;
        for (event, expected) in [
            (Configure, Configured),
            (Arm, Armed),
            (Trigger, Triggered),
            (BeginCapture, Capturing),
            (Finish, Complete),
            (Reset, Idle),
        ] {
            state.transition(event).unwrap();
            assert_eq!(state, expected);
        }
        for initial in [Configured, Armed, Triggered, Capturing] {
            for (event, expected) in [(Cancel, Cancelled), (Fail, Error), (Abort, Aborted)] {
                let mut state = initial;
                state.transition(event).unwrap();
                assert_eq!(state, expected);
                state.transition(Reset).unwrap();
                assert_eq!(state, Idle);
            }
        }
        for initial in [
            Idle, Configured, Armed, Triggered, Capturing, Complete, Aborted, TimedOut, Cancelled,
            Error,
        ] {
            for event in [
                Configure,
                Arm,
                Trigger,
                BeginCapture,
                Finish,
                Cancel,
                Fail,
                Abort,
                Timeout,
                Reset,
            ] {
                let valid = matches!(
                    (initial, event),
                    (Idle | Configured, Configure | Arm)
                        | (Armed, Trigger | Timeout)
                        | (Triggered, BeginCapture)
                        | (Capturing, Finish)
                        | (
                            Configured | Armed | Triggered | Capturing,
                            Cancel | Fail | Abort
                        )
                        | (
                            Idle | Configured | Complete | Aborted | TimedOut | Cancelled | Error,
                            Reset
                        )
                );
                let mut state = initial;
                let result = state.transition(event);
                assert_eq!(result.is_ok(), valid, "{initial:?} {event:?}");
                if !valid {
                    assert_eq!(
                        result,
                        Err(TransitionError {
                            state: initial,
                            event
                        })
                    );
                    assert_eq!(state, initial);
                }
            }
        }
    }
    #[test]
    fn wire_config_validation_is_explicit() {
        let config = CaptureConfig::default();
        assert_eq!(
            serde_json::to_value(config).unwrap(),
            serde_json::json!({
                "sample_rate": 1000000, "sample_count": 65536, "channel_mask": 255,
                "trigger": { "mode": "immediate", "channel": 0, "level": true,
                    "value": 0, "mask": 255, "pretrigger_percent": 0, "timeout_ms": 0 }
            })
        );
        let mut value = serde_json::to_value(config).unwrap();
        value["sample_count"] = serde_json::json!(5);
        let invalid: CaptureConfig = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(invalid.validate(), Err(ConfigError::InvalidSampleCount));
        value["trigger"]["mode"] = serde_json::json!("unknown");
        assert!(serde_json::from_value::<CaptureConfig>(value).is_err());
        assert!(serde_json::from_str::<CaptureConfig>("{}").is_err());
        for (state, wire) in [
            (CaptureState::Configured, "configured"),
            (CaptureState::Triggered, "triggered"),
            (CaptureState::Cancelled, "cancelled"),
            (CaptureState::Error, "error"),
        ] {
            let value = serde_json::to_value(state).unwrap();
            assert_eq!(value, wire);
            assert_eq!(
                serde_json::from_value::<CaptureState>(value).unwrap(),
                state
            );
        }
    }
    #[test]
    fn checked_helper_bounds() {
        for capacity in 1..16 {
            for next in 0..capacity {
                for logical in 0..capacity {
                    assert_eq!(
                        circular_index(capacity, next, capacity, logical),
                        Some((next + logical) % capacity)
                    );
                }
            }
            for len in 0..capacity {
                for logical in 0..=len {
                    assert_eq!(
                        circular_index(capacity, len, len, logical),
                        (logical < len).then_some(logical)
                    );
                }
            }
        }
        assert_eq!(
            circular_index(usize::MAX, usize::MAX - 1, usize::MAX, 1),
            Some(0)
        );
        assert_eq!(
            circular_index(usize::MAX, usize::MAX - 1, usize::MAX, usize::MAX - 1),
            Some(usize::MAX - 2)
        );
        assert_eq!(circular_index(usize::MAX, usize::MAX, usize::MAX, 0), None);
        assert_eq!(
            rate_divider(u32::MAX, u32::MAX, u32::MAX),
            Err(DividerError::OutOfRange)
        );
        assert_eq!(rate_divider(1, 0, 1), Err(DividerError::ZeroInput));
        assert_eq!(rate_divider(1, 1, 0), Err(DividerError::ZeroInput));
        assert_eq!(
            rate_divider(1, 1, 1),
            Ok(RateDivider {
                integer: 1,
                fractional: 0
            })
        );
    }
    #[test]
    fn ordering() {
        assert_eq!(
            (0..4)
                .map(|i| circular_index(4, 2, 4, i).unwrap())
                .collect::<std::vec::Vec<_>>(),
            [2, 3, 0, 1]
        );
        assert_eq!(circular_index(4, 2, 2, 1), Some(1));
        for args in [
            (0, 0, 0, 0),
            (4, 4, 4, 0),
            (4, 0, 5, 0),
            (4, 2, 2, 2),
            (4, 1, 2, 0),
        ] {
            assert_eq!(circular_index(args.0, args.1, args.2, args.3), None);
        }
    }
    #[test]
    fn dividers() {
        assert_eq!(
            rate_divider(150_000_000, 1_000_000, 1),
            Ok(RateDivider {
                integer: 150,
                fractional: 0
            })
        );
        assert_eq!(
            rate_divider(125_000_000, 10_000_000, 1),
            Ok(RateDivider {
                integer: 12,
                fractional: 128
            })
        );
        assert_eq!(
            rate_divider(65_536, 1, 1),
            Ok(RateDivider {
                integer: 0,
                fractional: 0
            })
        );
        assert_eq!(rate_divider(0, 1, 1), Err(DividerError::ZeroInput));
        assert_eq!(rate_divider(1, 2, 1), Err(DividerError::OutOfRange));
        assert_eq!(rate_divider(u32::MAX, 1, 1), Err(DividerError::OutOfRange));
    }
}
