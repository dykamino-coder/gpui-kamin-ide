//! Find in Files (Ctrl+Shift+F): the lines with a text in the files of the
//! project, each with the name of its file and the text marked.

pub use crate::ui::fif_row::TextHit;

use crate::host_link::ShellEvent;
use crate::ui::fif_row::hit_row;
use crate::ui::pick_row::Place;
use crate::ui::picker_frame::{self, Picker};
use crate::ui::popover::menu::Menu;
use crate::ui::row_reveal::RowReveal;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, px};
use gpui_component::input::InputState;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) const MAX_ROWS: usize = 200;
/// A line of code needs more room than a name.
const WIDTH: f32 = 720.0;

#[allow(clippy::too_many_arguments)]
pub fn find_in_files(
    results: &[TextHit],
    active: usize,
    query_len: usize,
    busy: bool,
    generation: u64,
    summary: &str,
    reveal: &RowReveal,
    input: &Entity<InputState>,
    viewport_h: f32,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let accept = if !busy && active < results.len() {
        vec![ShellEvent::ActivateFindHit(generation, active)]
    } else {
        vec![]
    };
    let status = if busy {
        "Searching…".to_string()
    } else if query_len < 2 {
        "Type at least 2 chars".to_string()
    } else {
        summary.to_string()
    };
    let list = Menu::new("fif");
    let rows = results.iter().take(MAX_ROWS).enumerate().map(|(index, h)| {
        let at = Place {
            list,
            index,
            active: index == active,
            reveal,
        };
        hit_row(at, h, generation, tx)
    });
    let rows: Vec<_> = rows.collect();
    let found = !rows.is_empty();
    let most = 0.62 * viewport_h;
    let rows = found.then(|| picker_frame::list(list, rows, None, most, reveal));
    let status = picker_frame::words(status, p).when(found, |line| line.mb(px(-6.0)));
    Picker {
        name: "ov-fif",
        width: WIDTH,
        close: ShellEvent::CloseFindInFiles,
        beside: true,
        accept,
        tx,
        p,
    }
    .around(
        [picker_frame::field(input, p), status.into_any_element()]
            .into_iter()
            .chain(rows),
    )
}

#[derive(Clone, serde::Deserialize)]
pub struct Report {
    pub hits: Vec<TextHit>,
    skipped: usize,
    limit: Limit,
}

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Limit {
    None,
    Hits,
    Time,
    Cancelled,
}

impl Report {
    pub fn summary(&self) -> String {
        let mut notes = Vec::new();
        if self.skipped > 0 {
            let files = count(self.skipped, "file");
            notes.push(format!("{files} could not be read"));
        }
        match self.limit {
            Limit::None => {}
            Limit::Hits => notes.push("there are more".into()),
            Limit::Time => notes.push("the search took too long".into()),
            Limit::Cancelled => return "Search interrupted. Try again.".into(),
        }
        if notes.is_empty() {
            count(self.hits.len(), "hit")
        } else {
            let hits = count(self.hits.len(), "hit");
            format!("Partial results ({hits}) · {}", notes.join(", "))
        }
    }
}

fn count(n: usize, noun: &str) -> String {
    format!("{n} {noun}{}", if n == 1 { "" } else { "s" })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_is_never_a_complete_miss() {
        assert!(serde_json::from_str::<Report>("[]").is_err());
        let mut r = Report {
            hits: vec![],
            skipped: 0,
            limit: Limit::None,
        };
        assert_eq!(r.summary(), "0 hits");
        r.skipped = 1;
        assert!(r.summary().contains("1 file could not be read"));
        r.skipped = 0;
        r.limit = Limit::Time;
        assert!(r.summary().contains("too long"));
    }
}
