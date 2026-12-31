//! The command palette: a field, the commands that match it and how many there
//! are. Enter runs the active row: the first one until the arrows or the mouse
//! move it.

pub use crate::ui::palette_filter::{CommandItem, palette_gate};

use crate::host_link::ShellEvent;
use crate::ui::palette_filter::MAX_ROWS;
use crate::ui::palette_row::command_row;
use crate::ui::picker_frame::{self, Picker};
use crate::ui::popover::menu::Menu;
use crate::ui::row_reveal::RowReveal;
use gpui::{AnyElement, Entity};
use gpui_component::input::InputState;
use kamin_theme::Palette;
use smol::channel::Sender;

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub fn command_palette(
    filtered: &[CommandItem],
    active: usize,
    reveal: &RowReveal,
    query: &str,
    input: &Entity<InputState>,
    viewport_h: f32,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let accept = (filtered.get(active))
        .map(|c| ShellEvent::RunCommand(c.id.clone()))
        .into_iter()
        .collect();
    let menu = Menu::new("palette");
    let rows = filtered.iter().take(MAX_ROWS).enumerate();
    let rows = rows.map(|(i, c)| command_row(menu, c, i, i == active, reveal, tx));
    let none = format!("No commands match \"{query}\"").into();
    let most = picker_frame::list_height(viewport_h);
    let s = if filtered.len() == 1 { "" } else { "s" };
    let count = format!("{} command{s} · Enter to run", filtered.len());
    Picker {
        name: "ov-palette",
        width: picker_frame::WIDTH,
        close: ShellEvent::ClosePalette,
        beside: true,
        accept,
        tx,
        p,
    }
    .around([
        picker_frame::field(input, p),
        picker_frame::list(menu, rows.collect(), Some(none), most, reveal),
        picker_frame::foot(count, p),
    ])
}

#[cfg(test)]
mod gate_tests {
    use super::{CommandItem, palette_gate};
    use crate::ui::palette_filter::filter_gated;

    fn cmd(id: &str) -> CommandItem {
        CommandItem {
            id: id.into(),
            title: id.into(),
            category: None,
        }
    }

    #[test]
    fn gate_matches_state_ts() {
        let mut ctx = crate::when::ContextValues::new();
        ctx.insert("isDev".into(), serde_json::json!(true));
        let entries = vec![
            // одна запись без `when` — всегда видна
            ("a.always".to_string(), String::new()),
            // `when` истинен
            ("b.dev".to_string(), "isDev".to_string()),
            // `when` ложен
            ("c.prod".to_string(), "!isDev".to_string()),
            // ДВЕ записи: хватает одной истинной
            ("d.any".to_string(), "!isDev".to_string()),
            ("d.any".to_string(), "isDev".to_string()),
        ];
        let gate = palette_gate(&entries, &ctx);
        let cmds = vec![
            cmd("a.always"),
            cmd("b.dev"),
            cmd("c.prod"),
            cmd("d.any"),
            // записи в палитре нет вовсе — видна по умолчанию
            cmd("e.free"),
        ];
        let ids: Vec<String> = filter_gated(&cmds, "", &gate)
            .into_iter()
            .map(|c| c.id)
            .collect();
        assert_eq!(ids, vec!["a.always", "b.dev", "d.any", "e.free"]);
    }
}
