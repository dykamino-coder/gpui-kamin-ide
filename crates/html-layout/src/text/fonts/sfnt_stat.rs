//! The `STAT` table of a web font, kept from naming the platform family.
//!
//! DirectWrite groups faces by weight, stretch and style. A style name on any
//! other axis ("Text" at an optical size of 14) goes into the family name, so
//! the face is filed as "family Text" and a search for the family misses it.
//! An axis value whose name is elidable adds nothing to a name (OpenType
//! `STAT`, flag 0x0002); the values themselves still pick the weights.

const ELIDABLE_AXIS_VALUE_NAME: u16 = 0x0002;
/// The axes a family is a set of.
const FAMILY_AXES: [&[u8]; 4] = [b"wght", b"wdth", b"ital", b"slnt"];

/// Marks the names of every other axis elidable; a malformed table keeps its bytes.
pub(super) fn elide_other_axes(table: &mut [u8]) {
    let values = other_axis_values(table).unwrap_or_default();
    for at in values {
        let flags = u16::from_be_bytes([table[at + 4], table[at + 5]]);
        table[at + 4..at + 6].copy_from_slice(&(flags | ELIDABLE_AXIS_VALUE_NAME).to_be_bytes());
    }
}

/// Offsets of the axis value tables that name a place on another axis.
fn other_axis_values(table: &[u8]) -> Option<Vec<usize>> {
    let be16 =
        |at: usize| Some(u16::from_be_bytes(table.get(at..at + 2)?.try_into().ok()?) as usize);
    let be32 =
        |at: usize| Some(u32::from_be_bytes(table.get(at..at + 4)?.try_into().ok()?) as usize);
    let (axis_size, axes) = (be16(4)?, be32(8)?);
    let of_family = |index: usize| {
        let at = axes + index * axis_size;
        Some(FAMILY_AXES.contains(&table.get(at..at + 4)?))
    };
    let (count, offsets) = (be16(12)?, be32(14)?);
    let mut found = Vec::new();
    for i in 0..count {
        let at = offsets + be16(offsets + i * 2)?;
        table.get(at..at + 8)?;
        // Format 4 names a combination: a count of axes, then index and value of each.
        let other = if be16(at)? == 4 {
            let mut other = false;
            for axis in 0..be16(at + 2)? {
                other |= !of_family(be16(at + 8 + axis * 6)?)?;
            }
            other
        } else {
            !of_family(be16(at + 2)?)?
        };
        if other {
            found.push(at);
        }
    }
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::elide_other_axes;

    fn words(values: &[u16]) -> Vec<u8> {
        values.iter().flat_map(|v| v.to_be_bytes()).collect()
    }

    /// Axes `opsz` and `wght`; the values are one of `opsz`, one of `wght`, one of both.
    fn stat() -> Vec<u8> {
        let mut table = words(&[1, 1, 8, 2, 0, 20, 3, 0, 36, 0]);
        table.extend(b"opsz\0\0\0\0wght\0\0\0\0");
        table.extend(words(&[6, 18, 30]));
        table.extend(words(&[1, 0, 0, 256, 14, 0]));
        table.extend(words(&[1, 1, 0, 257, 700, 0]));
        table.extend(words(&[4, 2, 0, 258, 1, 700, 0, 0, 14, 0]));
        table
    }

    #[test]
    fn only_the_names_of_other_axes_become_elidable() {
        let mut table = stat();
        elide_other_axes(&mut table);
        let mut expected = stat();
        for value in [42, 66] {
            expected[value + 5] = 2;
        }
        assert_eq!(table, expected);
        for len in 0..stat().len() {
            let mut cut = stat()[..len].to_vec();
            elide_other_axes(&mut cut);
        }
    }
}
