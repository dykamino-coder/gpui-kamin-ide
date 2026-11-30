//! Явный курсор либо каретка готового редактируемого контекста auto.

use crate::style::computed::BoxStyle;
use gpui::CursorStyle;

pub fn box_cursor(style: &BoxStyle) -> Option<CursorStyle> {
    style
        .inh
        .ui
        .cursor
        .as_ref()
        .and_then(super::css_cursor)
        .or_else(|| {
            style
                .tree
                .selection
                .editable()
                .then_some(CursorStyle::IBeam)
        })
}
