//! Wrapping positions count one slot per atomic inline. Styling counts only
//! text bytes, so translate once at the point where layout requests a cut.

use crate::text::inline::Piece;
use gpui::{AnyElement, App, AvailableSpace, LineFragment, Pixels, Window, size};

#[derive(Default)]
pub struct LineInput {
    text: String,
    atoms: Vec<(usize, AnyElement)>,
    widths: Vec<Pixels>,
}

impl LineInput {
    pub fn from_pieces(pieces: Vec<Piece>) -> Self {
        let mut input = Self::default();
        for piece in pieces {
            match piece {
                Piece::Text { text, style } if !style.reset_context.inline_control => {
                    input.text.push_str(&text);
                }
                Piece::Atom(el) => {
                    input.atoms.push((input.text.len(), el));
                    input.text.push('\0');
                }
                _ => {}
            }
        }
        input
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn first(&self) -> &str {
        self.text.split('\n').next().unwrap_or_default()
    }

    pub(super) fn measure_atoms(&mut self, window: &mut Window, cx: &mut App) {
        let max = AvailableSpace::MaxContent;
        for (_, atom) in &mut self.atoms {
            let bounds = atom.layout_as_root(size(max, max), window, cx);
            self.widths.push(bounds.width);
        }
    }

    pub(super) fn text_offset(&self, cut: usize) -> usize {
        cut - self.atoms.partition_point(|(at, _)| *at < cut)
    }

    pub(super) fn fragments(&self, start: usize, len: usize) -> Vec<LineFragment<'_>> {
        let mut fragments = Vec::new();
        let mut from = start;
        let first = self.atoms.partition_point(|(at, _)| *at < start);
        for (k, &(at, _)) in self.atoms.iter().enumerate().skip(first) {
            if at >= start + len {
                break;
            }
            if at > from {
                fragments.push(LineFragment::text(&self.text[from..at]));
            }
            fragments.push(LineFragment::element(self.widths[k], 1));
            from = at + 1;
        }
        if from < start + len {
            fragments.push(LineFragment::text(&self.text[from..start + len]));
        }
        fragments
    }
}

#[test]
fn atom_slots_do_not_consume_styled_text_bytes() {
    use gpui::IntoElement;
    let text = |value: &str| Piece::Text {
        text: value.into(),
        style: Default::default(),
    };
    let input = LineInput::from_pieces(vec![
        text("é "),
        Piece::Atom(gpui::Empty.into_any_element()),
        Piece::Atom(gpui::Empty.into_any_element()),
        text(" 語"),
    ]);
    assert_eq!(input.text_offset(3), 3);
    assert_eq!(input.text_offset(4), 3);
    assert_eq!(input.text_offset(5), 3);
    assert_eq!(input.text_offset(input.first().len()), "é  語".len());
}
