//! Project the first Taffy line onto the paragraph's UTF-8 byte stream.

use crate::hooks::{IntoHooked, Wrap};
use crate::text::inline::{Piece, SPACER};
use crate::text::paragraph::FirstLineBreak;
use gpui::{AnyElement, App, Div, LayoutId, ParentElement, Window};
use std::{cell::Cell, rc::Rc};

pub(super) fn bytes(piece: &Piece) -> usize {
    match piece {
        Piece::Text { text, .. } => text.len(),
        Piece::Atom(_) => SPACER.len(),
        Piece::Overlay(..) => 0,
    }
}

struct Anchor {
    child: AnyElement,
    id: Rc<Cell<Option<LayoutId>>>,
}

impl Wrap for Anchor {
    fn paint_boundary(&self) -> bool {
        false
    }
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }
    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        let id = self.child.request_layout(window, cx);
        self.id.set(Some(id));
        id
    }
}

pub(super) struct Items<'a> {
    report: Option<&'a FirstLineBreak>,
    anchor: Option<Rc<Cell<Option<LayoutId>>>>,
    ends: Vec<usize>,
    at: usize,
    cut: Option<usize>,
}

impl<'a> Items<'a> {
    pub(super) fn new(report: Option<&'a FirstLineBreak>, indent: bool) -> Self {
        let cut = report.and_then(FirstLineBreak::row_cut);
        let report = report.filter(|r| r.probing());
        let mut ends = vec![];
        if indent && report.is_some() {
            ends.push(0);
        }
        Self {
            report,
            anchor: None,
            ends,
            at: 0,
            cut,
        }
    }

    pub(super) fn add(&mut self, mut row: Div, mut child: AnyElement, len: usize) -> Div {
        if self.report.is_some() {
            self.ends.push(self.at + len);
            if self.anchor.is_none() {
                let id = Rc::default();
                child = Anchor {
                    child,
                    id: Rc::clone(&id),
                }
                .hooked();
                self.anchor = Some(id);
            }
        }
        if self.cut == Some(self.at) && len > 0 {
            self.cut = None;
            row = row.child(super::line_break());
        }
        self.at += len;
        row.child(child)
    }

    pub(super) fn hard_break(&mut self, row: Div, child: AnyElement) -> Div {
        self.cut = None;
        self.add(row, child, 1)
    }

    pub(super) fn finish(self) {
        if let (Some(report), Some(anchor)) = (self.report, self.anchor) {
            report.record_row(anchor, self.ends);
        }
    }
}
