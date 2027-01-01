//! Go to Symbol in Workspace (Ctrl+T): what the language servers know under a
//! name. Enter and a press open the file at it.

pub use crate::ui::ws_row::SymbolHit;

use crate::host_link::ShellEvent;
use crate::ui::pick_row::Place;
use crate::ui::picker_frame::{self, Picker};
use crate::ui::popover::menu::Menu;
use crate::ui::row_reveal::RowReveal;
use crate::ui::ws_row::{opens, symbol_row};
use gpui::{AnyElement, Entity};
use gpui_component::input::InputState;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) const MAX_ROWS: usize = 100;

/// The answer to one query: what was found, or why nothing could be searched.
pub type Found = Result<Vec<SymbolHit>, &'static str>;
pub const NOBODY_KNOWS: &str = "No installed extension can search symbols";
pub const NO_ANSWER: &str = "Symbols could not be searched";

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub fn workspace_symbols(
    results: &[SymbolHit],
    active: usize,
    says: Option<&'static str>,
    reveal: &RowReveal,
    input: &Entity<InputState>,
    viewport_h: f32,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let accept = results.get(active).map(opens).unwrap_or_default();
    let list = Menu::new("ws");
    let rows = results.iter().take(MAX_ROWS).enumerate().map(|(index, h)| {
        let at = Place {
            list,
            index,
            active: index == active,
            reveal,
        };
        symbol_row(at, h, tx)
    });
    let none = says.map(Into::into);
    let most = picker_frame::list_height(viewport_h);
    Picker {
        name: "ov-symbols",
        width: picker_frame::WIDTH,
        close: ShellEvent::CloseWorkspaceSymbols,
        beside: true,
        accept,
        tx,
        p,
    }
    .around([
        picker_frame::field(input, p),
        picker_frame::list(list, rows.collect(), none, most, reveal),
    ])
}
