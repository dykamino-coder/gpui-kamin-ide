//! Finalize the paragraph once. The native line breaker reports offsets
//! including object slots and directional controls, unlike style_first_line.

use crate::text::inline::{self, Piece};

pub(super) fn finish(pieces: &mut [Piece]) {
    inline::collapse_across_pieces(pieces);
    inline::hyphenate_pieces(pieces);
    inline::space_transform_pieces(pieces);
}

pub(super) fn text_offset(pieces: &[Piece], mut cut: usize) -> usize {
    if cut == usize::MAX {
        return cut;
    }
    let mut styled = 0;
    for piece in pieces {
        if cut == 0 {
            break;
        }
        let len = match piece {
            Piece::Text { text, style } => {
                if !style.reset_context.inline_control {
                    styled += text.len().min(cut);
                }
                text.len()
            }
            Piece::Atom(_) => inline::SPACER.len(),
            Piece::Overlay(..) => continue,
        };
        cut = cut.saturating_sub(len);
    }
    styled
}

#[test]
fn atom_slots_do_not_consume_styled_text_bytes() {
    use gpui::IntoElement;
    let text = |value: &str| Piece::Text {
        text: value.into(),
        style: Default::default(),
    };
    let pieces = vec![
        text("é "),
        Piece::Atom(gpui::Empty.into_any_element()),
        Piece::Atom(gpui::Empty.into_any_element()),
        text(" 語"),
    ];
    let at = "é ".len();
    let end = at + 2 * inline::SPACER.len();
    for cut in [at, at + inline::SPACER.len(), end] {
        assert_eq!(text_offset(&pieces, cut), at);
    }
    assert_eq!(text_offset(&pieces, end + " 語".len()), "é  語".len());
}
