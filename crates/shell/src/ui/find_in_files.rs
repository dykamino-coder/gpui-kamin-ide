//! Find in Files (Ctrl+Shift+F, FindInFiles 1:1): поиск текста по файлам
//! (kamin:index:findInFiles). Бокс w720 max-h 76vh, инпут (border-b) + status
//! («Searching…»/«Type at least 2 chars»/«N hits») + список: заголовок (rel +
//! :line мут) + сниппет (моно, совпадение подсвечено accent-orange 35%).

pub use crate::ui::fif_row::TextHit;

use crate::ui::fif_row::hit_row;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, div, px};
use gpui_component::input::InputState;
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::search_panel::SearchPanel;

pub(crate) const MAX_ROWS: usize = 200;

/// Рендер Find in Files. `input` — Entity<InputState> (в root.rs).
#[allow(clippy::too_many_arguments)]
pub fn find_in_files(
    results: &[TextHit],
    active: usize,
    query_len: usize,
    busy: bool,
    generation: u64,
    summary: &str,
    reveal: &crate::ui::row_reveal::RowReveal,
    input: &Entity<InputState>,
    viewport_w: f32,
    viewport_h: f32,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &Palette,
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

    let mut list = div()
        .flex()
        .flex_col()
        .pb(px(m::SPACE_2))
        .overflow_y_scrollbar_with(&reveal.scroll);
    for (i, h) in results.iter().take(MAX_ROWS).enumerate() {
        list = list.child(hit_row(generation, i, h, i == active, reveal, tx, p));
    }

    let status = div()
        .px(px(14.0))
        .py(px(6.0))
        .text_size(px(m::FS_XS))
        .text_color(rgba(p.text_muted))
        .child(status);
    SearchPanel {
        name: "ov-fif",
        width: 720.0,
        height: 0.76 * viewport_h,
        top: 0.10,
        close: ShellEvent::CloseFindInFiles,
        accept,
        input,
        viewport: [viewport_w, viewport_h],
        tx,
        p,
    }
    .around([status.into_any_element(), list.into_any_element()])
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
