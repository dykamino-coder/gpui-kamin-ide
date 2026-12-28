//! Строка результата поиска символов.

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::icon::codicon;
use crate::ui::pick_row::{Place, name_and_place, pick_row};
use gpui::AnyElement;
use gpui::prelude::*;
use smol::channel::Sender;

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
/// What opens it: its file at its line.
pub(crate) fn opens(h: &SymbolHit) -> Vec<ShellEvent> {
    let file = match h.line {
        Some(line) => EdEvent::OpenFileAt(h.uri.clone(), line),
        None => EdEvent::OpenFile(h.uri.clone()),
    };
    vec![
        ShellEvent::Ed(file),
        ShellEvent::Ed(EdEvent::SetFileMode("files")),
        ShellEvent::CloseWorkspaceSymbols,
    ]
}

pub(crate) fn symbol_row(at: Place, h: &SymbolHit, tx: &Sender<ShellEvent>) -> AnyElement {
    let (list, open) = (at.list, opens(h));
    let place = match &h.container {
        Some(c) if !c.is_empty() => format!("{c} · {}", basename(&h.uri)),
        _ => basename(&h.uri),
    };
    let id = format!("{}-{}", h.uri, h.name);
    pick_row(at, &id, tx, move |tx| {
        for event in &open {
            let _ = tx.try_send(event.clone());
        }
    })
    .child(
        codicon(kind_glyph(h.kind), 16.0)
            .flex_shrink_0()
            .text_color(rgba(list.p.glass.ink_3)),
    )
    .children(name_and_place(h.name.clone(), place, list))
    .into_any_element()
}
