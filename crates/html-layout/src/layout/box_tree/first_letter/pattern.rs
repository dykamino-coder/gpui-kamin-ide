//! CSS Pseudo 4 first-letter pattern across text node boundaries.

fn is_punct(c: char) -> bool {
    use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};
    c.general_category_group() == GeneralCategoryGroup::Punctuation
}

fn open_or_dash(c: char) -> bool {
    use unicode_properties::{GeneralCategory, UnicodeGeneralCategory};
    matches!(
        c.general_category(),
        GeneralCategory::OpenPunctuation | GeneralCategory::DashPunctuation
    )
}

fn typographic_space(c: char) -> bool {
    matches!(
        c,
        ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{202F}' | '\u{205F}'
    )
}

fn brahmic_offset(c: char) -> Option<u32> {
    let u = c as u32;
    (0x0900..=0x0D7F).contains(&u).then_some(u & 0x7F)
}

fn joins_letter(c: char) -> bool {
    matches!(
        c as u32,
        0x300..=0x36F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE00..=0xFE0F
            | 0xFE20..=0xFE2F | 0x200D
    ) || brahmic_offset(c).is_some_and(
        |o| matches!(o, 0x00..=0x03 | 0x3A..=0x3C | 0x3E..=0x4F | 0x51..=0x57 | 0x62..=0x63),
    )
}

/// Byte offsets of the core unit and the end including trailing punctuation.
/// Stop on the first ordinary character after the unit.
pub(super) fn first_letter_end(
    chars: impl Iterator<Item = (usize, char)>,
) -> Option<(usize, usize)> {
    let mut chars = chars.peekable();
    while chars
        .next_if(|(_, c)| is_punct(*c) || typographic_space(*c))
        .is_some()
    {}
    let (core, mut prev) = chars.next()?;
    if prev.is_whitespace() {
        return None;
    }
    let mut end = core + prev.len_utf8();
    while let Some(&(at, c)) = chars.peek() {
        let conjunct = brahmic_offset(prev) == Some(0x4d)
            && brahmic_offset(c).is_some_and(|o| (0x15..=0x39).contains(&o));
        if !joins_letter(c) && !conjunct && prev != '\u{200d}' {
            break;
        }
        end = at + c.len_utf8();
        prev = c;
        chars.next();
    }
    for (at, c) in chars {
        if is_punct(c) && !open_or_dash(c) {
            end = at + c.len_utf8();
        } else if !typographic_space(c) || matches!(c, ' ' | '\u{a0}') {
            break;
        }
    }
    Some((core, end))
}
