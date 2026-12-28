//! Go to Symbol in Workspace (Ctrl+T, WorkspaceSymbols 1:1): опрашивает
//! workspaceSymbol-провайдеры (kamin:lang:workspaceSymbol). Переиспользует
//! бокс QuickOpen: инпут + список (symbol-kind codicon + name + path справа
//! «container · basename»). Enter/клик → открыть файл. Esc/бэкдроп закрывают.

pub use crate::ui::ws_row::SymbolHit;

use crate::events::EdEvent;
use crate::ui::ws_row::symbol_row;
use gpui::{AnyElement, Entity};
use gpui_component::input::InputState;
use kamin_theme::Palette;

use crate::host_link::ShellEvent;
use crate::ui::search_panel::{self, SearchPanel};

pub(crate) const MAX_ROWS: usize = 100;

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
/// Рендер Go to Symbol. `input` — Entity<InputState> (в root.rs).
pub fn workspace_symbols(
    results: &[SymbolHit],
    active: usize,
    light: bool,
    query_len: usize,
    reveal: &crate::ui::row_reveal::RowReveal,
    input: &Entity<InputState>,
    viewport_w: f32,
    viewport_h: f32,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let accept = results
        .get(active)
        .map(|h| {
            vec![
                ShellEvent::Ed(match h.line {
                    Some(line) => EdEvent::OpenFileAt(h.uri.clone(), line),
                    None => EdEvent::OpenFile(h.uri.clone()),
                }),
                ShellEvent::Ed(EdEvent::SetFileMode("files")),
                ShellEvent::CloseWorkspaceSymbols,
            ]
        })
        .unwrap_or_default();

    let rows = results.iter().take(MAX_ROWS).enumerate();
    let rows = rows.map(|(i, h)| symbol_row(i, h, i == active, light, reveal, tx, p));
    let none = (query_len > 0).then_some("No symbols");
    SearchPanel {
        name: "ov-symbols",
        width: 640.0,
        height: search_panel::list_height(viewport_h) + 42.0,
        top: 0.12,
        close: ShellEvent::CloseWorkspaceSymbols,
        accept,
        input,
        viewport: [viewport_w, viewport_h],
        tx,
        p,
    }
    .around([search_panel::list(
        rows.collect(),
        none,
        viewport_h,
        reveal,
        p,
    )])
}
