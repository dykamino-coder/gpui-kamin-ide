//! Строка результата поиска символов.

use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::icon::codicon;
use crate::ui::pick_row::{Place, name_and_place, pick_row};
use gpui::prelude::*;
use gpui::{AnyElement, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Хит символа воркспейса.
#[derive(Clone)]
pub struct SymbolHit {
    pub name: String,
    pub kind: u32,
    pub container: Option<String>,
    pub uri: String,
    /// 1-based строка символа (range.startLine+1); None → просто открыть файл.
    pub line: Option<u32>,
}
use crate::file_names::base_name as basename;
/// SymbolKind (LSP) → codicon-глиф (WorkspaceSymbols.tsx:14-19 1:1).
fn kind_glyph(kind: u32) -> &'static str {
    match kind {
        1 | 2 => "\u{ea8b}",      // namespace/module
        4 => "\u{eb5b}",          // class
        5 | 8 | 11 => "\u{ea8c}", // method/ctor/function
        6 => "\u{eb65}",          // property
        7 => "\u{eb5f}",          // field
        9 => "\u{ea95}",          // enum
        10 => "\u{eb61}",         // interface
        12 => "\u{ea88}",         // variable
        13 => "\u{eb5d}",         // constant
        22 => "\u{ea91}",         // struct
        23 => "\u{ea86}",         // event
        _ => "\u{eb63}",          // misc
    }
}
pub(crate) fn symbol_row(
    row_index: usize,
    h: &SymbolHit,
    first: bool,
    light: bool,
    reveal: &crate::ui::row_reveal::RowReveal,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let [base, name_color, path_color] = crate::ui::search_panel::row_colors(first, light, p);
    let (uri, line) = (h.uri.clone(), h.line);
    let path_label = match &h.container {
        Some(c) if !c.is_empty() => format!("{c} · {}", basename(&h.uri)),
        _ => basename(&h.uri),
    };
    let at = Place {
        list: "ws",
        index: row_index,
        active: first,
        reveal,
    };
    pick_row(at, &format!("{}-{}", h.uri, h.name), tx, p, move |tx| {
        let open = match line {
            Some(l) => EdEvent::OpenFileAt(uri.clone(), l),
            None => EdEvent::OpenFile(uri.clone()),
        };
        let _ = tx.try_send(ShellEvent::Ed(open));
        let _ = tx.try_send(ShellEvent::Ed(EdEvent::SetFileMode("files")));
        let _ = tx.try_send(ShellEvent::CloseWorkspaceSymbols);
    })
    .items_baseline()
    .gap(px(m::SPACE_2))
    .bg(base)
    .child(
        codicon(kind_glyph(h.kind), 16.0)
            .flex_shrink_0()
            .text_color(name_color),
    )
    .children(name_and_place(
        h.name.clone(),
        path_label,
        [name_color, path_color],
    ))
    .into_any_element()
}
