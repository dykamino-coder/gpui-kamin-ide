//! Lower text with its original style. Resolve segment breaks once nested
//! pieces are in paragraph order, before case conversion and break insertion.

use crate::style::computed::BoxStyle;
use crate::text::inline::{
    Piece, SPACER,
    normalization::{self, Normalizer, Transform},
};

pub(super) fn collect_text(
    t: &str,
    inherited: &BoxStyle,
    runs: Option<&mut super::retained::Runs>,
    out: &mut Vec<Piece>,
) {
    if t.is_empty() {
        return;
    }
    let text = if let Some(runs) = runs {
        runs.next(t, inherited).unwrap_or_default().to_owned()
    } else {
        normalization::source(t, inherited, inherited.tree.ruby_suppress_breaks)
    };
    if !text.is_empty() {
        out.push(Piece::Text {
            text,
            style: inherited.clone(),
        });
    }
}

pub(super) fn normalize(pieces: &mut Vec<Piece>, edges: &super::boundary_spacing::Edges) {
    // Synthetic box-edge markers can be empty on entry. Only erase a run
    // emptied by normalization, exactly as the retained adapter does.
    let mut flow = Normalizer::default();
    for piece in &mut *pieces {
        match piece {
            Piece::Atom(_) => flow.atom(),
            Piece::Text { text, style } if !text.is_empty() && text != SPACER => {
                flow.text(text, style.inh.text_flow.keep_spaces == Some(true));
            }
            _ => {}
        }
    }
    flow.finish();
    let mut transform = Transform::default();
    for piece in &mut *pieces {
        match piece {
            Piece::Atom(_) => transform.boundary(),
            Piece::Text { text, .. } if text == "\n" => transform.boundary(),
            Piece::Text { text, style }
                if !text.is_empty() && text != SPACER && !style.reset_context.inline_control =>
            {
                *text = transform.text(text, style);
            }
            _ => {}
        }
    }
    // Transformations can erase the last text in an inline, e.g. hyphens:none.
    // Keep indices stable until all enclosing boundaries have been resolved.
    edges.apply(pieces);
}
