#![no_std]
//! PLOG v2: standard Postcard Packet encoding, with one byte per sample.
//! Offsets and lengths are measured in samples (equivalently payload bytes).
use protocol::TriggerMode;
use serde::{Deserialize, Serialize};
pub const MAX_HEADER_LEN: usize = 64;
pub const VERSION: u8 = 2;
pub const MAGIC: [u8; 4] = *b"PLOG";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Header {
    pub id: u32,
    pub sample_rate: u32,
    pub total: u32,
    pub channel_mask: u8,
    pub trigger_kind: TriggerMode,
    /// Absolute sample index in the complete capture, not relative to this chunk.
    pub trigger_index: Option<u32>,
    pub offset: u32,
    pub payload_len: u32,
    pub generation: u32,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Packet<'a> {
    pub magic: [u8; 4],
    pub version: u8,
    pub header: Header,
    #[serde(borrow)]
    pub samples: &'a [u8],
}

// A u32 varint length is identical to the slice length for our bounded payloads.
#[derive(Serialize, Deserialize)]
struct Prefix {
    magic: [u8; 4],
    version: u8,
    header: Header,
    sample_len: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    BufferTooShort,
    BadMagic,
    UnsupportedVersion,
    InvalidEncoding,
    InvalidSampleRate,
    InvalidTotal,
    EmptyChannelMask,
    InvalidTriggerIndex,
    ChunkOutOfBounds,
    PayloadLengthMismatch,
}

fn envelope(input: &[u8]) -> Result<(), Error> {
    if input.get(..4).ok_or(Error::BufferTooShort)? != MAGIC {
        return Err(Error::BadMagic);
    }
    if *input.get(4).ok_or(Error::BufferTooShort)? != VERSION {
        return Err(Error::UnsupportedVersion);
    }
    Ok(())
}

fn decode_error(error: postcard::Error) -> Error {
    match error {
        postcard::Error::DeserializeUnexpectedEnd => Error::BufferTooShort,
        _ => Error::InvalidEncoding,
    }
}

impl Header {
    pub fn validate(&self) -> Result<(), Error> {
        if !protocol::SUPPORTED_SAMPLE_RATES.contains(&self.sample_rate) {
            return Err(Error::InvalidSampleRate);
        }
        if self.total == 0
            || self.total > protocol::MAX_SAMPLE_COUNT as u32
            || !self.total.is_multiple_of(4)
        {
            return Err(Error::InvalidTotal);
        }
        if self.channel_mask == 0 {
            return Err(Error::EmptyChannelMask);
        }
        if self.trigger_index.is_some_and(|i| i >= self.total) {
            return Err(Error::InvalidTriggerIndex);
        }
        if self
            .offset
            .checked_add(self.payload_len)
            .is_none_or(|end| end > self.total)
        {
            return Err(Error::ChunkOutOfBounds);
        }
        Ok(())
    }
    /// Serializes only the Packet prefix; spare output capacity is untouched.
    /// Append exactly `payload_len` raw sample bytes to form a standard Postcard
    /// Packet without staging the payload in this output buffer.
    pub fn encode(&self, output: &mut [u8]) -> Result<usize, Error> {
        self.validate()?;
        postcard::to_slice(
            &Prefix {
                magic: MAGIC,
                version: VERSION,
                header: *self,
                sample_len: self.payload_len,
            },
            output,
        )
        .map(|bytes| bytes.len())
        .map_err(|_| Error::BufferTooShort)
    }

    /// Parses and validates the prefix only, returning its variable byte length.
    pub fn decode(input: &[u8]) -> Result<(Self, usize), Error> {
        envelope(input)?;
        let (prefix, rest) = postcard::take_from_bytes::<Prefix>(input).map_err(decode_error)?;
        prefix.header.validate()?;
        if prefix.sample_len != prefix.header.payload_len {
            return Err(Error::PayloadLengthMismatch);
        }
        Ok((prefix.header, input.len() - rest.len()))
    }
}

/// Writes the prefix followed by a single copy of the raw samples.
pub fn encode_chunk(header: &Header, payload: &[u8], output: &mut [u8]) -> Result<usize, Error> {
    header.validate()?;
    if payload.len() != header.payload_len as usize {
        return Err(Error::PayloadLengthMismatch);
    }
    let prefix_len = header.encode(output)?;
    let len = prefix_len
        .checked_add(payload.len())
        .ok_or(Error::BufferTooShort)?;
    output
        .get_mut(prefix_len..len)
        .ok_or(Error::BufferTooShort)?
        .copy_from_slice(payload);
    Ok(len)
}

/// Borrows samples from exactly one validated Packet; rejects trailing bytes.
pub fn decode_chunk(input: &[u8]) -> Result<(Header, &[u8]), Error> {
    envelope(input)?;
    let (packet, rest) = postcard::take_from_bytes::<Packet<'_>>(input).map_err(decode_error)?;
    packet.header.validate()?;
    if !rest.is_empty() || packet.samples.len() != packet.header.payload_len as usize {
        return Err(Error::PayloadLengthMismatch);
    }
    Ok((packet.header, packet.samples))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn header() -> Header {
        Header {
            id: 0x12345678,
            sample_rate: 1_000_000,
            total: 8,
            channel_mask: 0xa5,
            trigger_kind: TriggerMode::Rising,
            trigger_index: Some(3),
            offset: 4,
            payload_len: 4,
            generation: 0xabcdef01,
        }
    }
    #[test]
    fn exact_layout() {
        let h = header();
        let payload = [1, 2, 3, 4];
        let golden = [
            0x50, 0x4c, 0x4f, 0x47, 2, 0xf8, 0xac, 0xd1, 0x91, 1, 0xc0, 0x84, 0x3d, 8, 0xa5, 1, 1,
            3, 4, 4, 0x81, 0xde, 0xb7, 0xde, 0x0a, 4, 1, 2, 3, 4,
        ];
        let mut bytes = [0xff; MAX_HEADER_LEN + 4];
        let len = encode_chunk(&h, &payload, &mut bytes).unwrap();
        assert_eq!(&bytes[..len], &golden);
        assert_eq!(bytes[len], 0xff);
        assert_eq!(Header::decode(&bytes).unwrap(), (h, 26));
        let packet = Packet {
            magic: MAGIC,
            version: VERSION,
            header: h,
            samples: &payload,
        };
        let mut standard = [0; MAX_HEADER_LEN + 4];
        assert_eq!(postcard::to_slice(&packet, &mut standard).unwrap(), golden);
        assert_eq!(postcard::from_bytes::<Packet<'_>>(&golden).unwrap(), packet);
        let (_, samples) = decode_chunk(&bytes[..len]).unwrap();
        assert_eq!(samples.as_ptr(), bytes[26..].as_ptr());

        let edge = Header {
            id: u32::MAX,
            total: 131072,
            trigger_kind: TriggerMode::Pattern,
            trigger_index: None,
            offset: 127,
            payload_len: 128,
            generation: 128,
            ..h
        };
        let expected = [
            80, 76, 79, 71, 2, 255, 255, 255, 255, 15, 192, 132, 61, 128, 128, 8, 165, 4, 0, 127,
            128, 1, 128, 1, 128, 1,
        ];
        let len = edge.encode(&mut bytes).unwrap();
        assert_eq!(&bytes[..len], &expected);
        assert_eq!(Header::decode(&expected).unwrap(), (edge, expected.len()));
        for mode in [
            TriggerMode::Immediate,
            TriggerMode::Rising,
            TriggerMode::Falling,
            TriggerMode::Level,
            TriggerMode::Pattern,
        ] {
            let mut value = edge;
            value.trigger_kind = mode;
            value.encode(&mut bytes).unwrap();
            assert_eq!(bytes[17], mode as u8);
        }
    }
    #[test]
    fn framing_and_bounds() {
        let h = header();
        let mut bytes = [0; MAX_HEADER_LEN + 5];
        let len = encode_chunk(&h, &[1, 2, 3, 4], &mut bytes).unwrap();
        assert_eq!(decode_chunk(&bytes[..len]), Ok((h, &[1, 2, 3, 4][..])));
        for n in 0..26 {
            assert!(Header::decode(&bytes[..n]).is_err());
        }
        assert!(decode_chunk(&bytes[..len - 1]).is_err());
        assert_eq!(
            decode_chunk(&bytes[..len + 1]),
            Err(Error::PayloadLengthMismatch)
        );
        assert_eq!(
            encode_chunk(&h, &[0; 3], &mut bytes),
            Err(Error::PayloadLengthMismatch)
        );
        assert_eq!(
            encode_chunk(&h, &[0; 4], &mut bytes[..len - 1]),
            Err(Error::BufferTooShort)
        );
        for (index, value, error) in [
            (0, 0, Error::BadMagic),
            (4, 1, Error::UnsupportedVersion),
            (15, 5, Error::InvalidEncoding),
            (25, 3, Error::PayloadLengthMismatch),
        ] {
            let mut bad = bytes;
            bad[index] = value;
            assert_eq!(Header::decode(&bad), Err(error));
            assert!(decode_chunk(&bad[..len]).is_err());
        }
        for (bad, error) in [
            (
                Header {
                    offset: u32::MAX,
                    ..h
                },
                Error::ChunkOutOfBounds,
            ),
            (
                Header {
                    payload_len: 5,
                    ..h
                },
                Error::ChunkOutOfBounds,
            ),
            (
                Header {
                    trigger_index: Some(8),
                    ..h
                },
                Error::InvalidTriggerIndex,
            ),
            (Header { total: 0, ..h }, Error::InvalidTotal),
            (Header { total: 7, ..h }, Error::InvalidTotal),
            (Header { total: 131076, ..h }, Error::InvalidTotal),
            (
                Header {
                    sample_rate: 123,
                    ..h
                },
                Error::InvalidSampleRate,
            ),
            (
                Header {
                    channel_mask: 0,
                    ..h
                },
                Error::EmptyChannelMask,
            ),
        ] {
            assert_eq!(bad.validate(), Err(error));
        }
    }
}
