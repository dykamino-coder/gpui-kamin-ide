//! The axes of a variable font (OpenType `fvar`).

use crate::font_facts::axes::{Axis, axis};
use std::sync::Arc;

const AXIS_RECORD: usize = 20;

/// The axes of the font in `bytes`; none for a static or malformed one.
pub(super) fn read(bytes: &[u8]) -> Arc<[Axis]> {
    axes(bytes).unwrap_or_default().into()
}

fn axes(bytes: &[u8]) -> Option<Vec<Axis>> {
    let be16 = |at: usize| {
        let two = bytes.get(at..at + 2)?;
        Some(usize::from(u16::from_be_bytes(two.try_into().ok()?)))
    };
    let four = |at: usize| -> Option<[u8; 4]> { bytes.get(at..at + 4)?.try_into().ok() };
    let table = (0..be16(4)?).find_map(|i| {
        let record = 12 + i * 16;
        (four(record)? == *b"fvar").then(|| Some(u32::from_be_bytes(four(record + 8)?) as usize))?
    })?;
    let (first, count, size) = (be16(table + 4)?, be16(table + 8)?, be16(table + 10)?);
    if size < AXIS_RECORD {
        return None;
    }
    let fixed = |at: usize| Some(i32::from_be_bytes(four(at)?) as f32 / 65536.0);
    (0..count)
        .map(|i| {
            let at = table + first + i * size;
            let (min, default, max) = (fixed(at + 4)?, fixed(at + 8)?, fixed(at + 12)?);
            (min <= max).then_some(Axis {
                tag: four(at)?,
                min,
                default,
                max,
            })
        })
        .collect()
}

/// The range of a descriptor: a font whose descriptor is absent or `auto`
/// answers with its axis (css-fonts-4 section 4.4).
pub(super) fn or_axis(
    declared: Option<&str>,
    range: (f32, f32),
    axes: &[Axis],
    tag: &[u8; 4],
) -> (f32, f32) {
    let auto = declared.is_none_or(|value| value.trim().eq_ignore_ascii_case("auto"));
    match axis(axes, *tag) {
        Some(own) if auto => (own.min, own.max),
        _ => range,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn font() -> Vec<u8> {
        let mut font = vec![0; 12];
        font[4..6].copy_from_slice(&1u16.to_be_bytes());
        font.extend(b"fvar");
        font.extend([0; 4]);
        font.extend(28u32.to_be_bytes());
        font.extend([0; 4]);
        for half in [1u16, 0, 16, 2, 1, 20, 0, 0] {
            font.extend(half.to_be_bytes());
        }
        font.extend(b"wght");
        for value in [100i32, 400, 900] {
            font.extend((value << 16).to_be_bytes());
        }
        font.extend([0; 4]);
        font
    }

    #[test]
    fn the_axis_records_are_read() {
        let wght = Axis {
            tag: *b"wght",
            min: 100.0,
            default: 400.0,
            max: 900.0,
        };
        assert_eq!(*read(&font()), [wght]);
        assert!(read(&font()[..50]).is_empty());
        assert!(read(b"").is_empty());
    }

    #[test]
    fn only_an_absent_descriptor_takes_the_range_of_the_axis() {
        let axes = read(&font());
        let own = (400.0, 400.0);
        assert_eq!(or_axis(None, own, &axes, b"wght"), (100.0, 900.0));
        assert_eq!(or_axis(Some("auto"), own, &axes, b"wght"), (100.0, 900.0));
        assert_eq!(or_axis(Some("400"), own, &axes, b"wght"), own);
        assert_eq!(or_axis(None, own, &axes, b"wdth"), own);
    }
}
