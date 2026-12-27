//! Find in Files (Ctrl+Shift+F, FindInFiles 1:1): подстрочный поиск по индексу
//! (kamin:index:findInFiles). Бокс w720 max-h 76vh, инпут (border-b) + status
//! («Searching…»/«Type at least 2 chars»/«N hits») + список: заголовок (rel +
//! :line мут) + сниппет (моно, совпадение подсвечено accent-orange 35%).

pub use crate::ui::fif_row::TextHit;

use crate::ui::fif_row::hit_row;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, div, px};
use gpui_component::Sizable as _;
use gpui_component::input::{Input, InputState};
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::picker_frame::{self, Style};

const BOX_W: f32 = 720.0;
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
    let tx_close = tx.clone();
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

    picker_frame::keys(
        picker_frame::backdrop(Style::Soft),
        tx,
        ShellEvent::CloseFindInFiles,
        accept,
    )
    .flex()
    .justify_center()
    .items_start()
    // 10vh реального вьюпорта БЕЗ клампа 600
    .pt(px(0.10 * viewport_h))
    // Клик мимо коробки: ловим на СВОЁМ абсолютном слое, а не на скриме
    // (mouse-down скрима до него не доходил, баг найден юзером).
    .child(
        div()
            .absolute()
            .inset_0()
            // Закрываем на ОТПУСКАНИИ и только если обе точки вне коробки
            // — то же правило `target === currentTarget`, что у модалки.
            // Коробка гасит своё mouse-down, поэтому «нажал внутри,
            // отпустил снаружи» сюда не доходит вовсе
            .on_mouse_up(
                gpui::MouseButton::Left,
                move |ev: &gpui::MouseUpEvent, _, _| {
                    let inside = crate::probe::registry::bounds_of("fif-box").is_some_and(
                        |[x, y, bw, bh]| {
                            let (ux, uy) = (f32::from(ev.position.x), f32::from(ev.position.y));
                            ux >= x && ux <= x + bw && uy >= y && uy <= y + bh
                        },
                    );
                    if !inside {
                        let _ = tx_close.try_send(ShellEvent::CloseFindInFiles);
                    }
                },
            ),
    )
    .child(
        picker_frame::panel(Style::Soft, p)
            .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation())
            // Измеряемый бокс: без него закрытие по клику мимо
            // невозможно проверить кадром (приём с модалки)
            .child(crate::probe::registry::probe_area("fif-box"))
            .id("findfiles-panel")
            .map(|panel| {
                picker_frame::placement(
                    [viewport_w, viewport_h],
                    BOX_W,
                    0.76 * viewport_h,
                    0.10 * viewport_h,
                )
                .apply(panel, [0.0; 2])
            })
            .child(crate::probe::registry::probe_area("ov-fif"))
            .child(
                div()
                    .w_full()
                    .px(px(14.0))
                    .h(px(40.0))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .border_b_1()
                    .border_color(tint(rgba(p.bg_surface), 0.5))
                    .child(
                        Input::new(input)
                            .appearance(false)
                            // `--fs-md` 13 и НУЛЕВОЙ собственный бокс: свои
                            // `px 8 / py 2 / h 24` Input ставит до
                            // `refine_style`, отступы даёт ряд
                            .with_size(gpui_component::Size::Size(px(m::FS_MD / 0.875)))
                            .px_0()
                            .py_0()
                            .h_full(),
                    ),
            )
            .child(
                div()
                    .px(px(14.0))
                    .py(px(6.0))
                    .text_size(px(m::FS_XS))
                    .text_color(rgba(p.text_muted))
                    .child(status),
            )
            .child(list),
    )
    .into_any_element()
}

#[derive(Clone, serde::Deserialize)]
pub struct Report {
    pub hits: Vec<TextHit>,
    indexed: bool,
    pending: Option<u64>,
    skipped: usize,
    limit: Limit,
}

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Limit {
    None,
    Files,
    Hits,
    Cancelled,
}

impl Report {
    pub(crate) fn pending_walk(&self) -> Option<u64> {
        if self.indexed || matches!(self.limit, Limit::Cancelled) {
            None
        } else {
            self.pending
        }
    }

    pub fn summary(&self) -> String {
        let mut notes = Vec::new();
        if !self.indexed {
            notes.push("index not ready".to_string());
        }
        if self.skipped > 0 {
            let noun = if self.skipped == 1 { "file" } else { "files" };
            notes.push(format!(
                "{} {noun} skipped (size or read error)",
                self.skipped
            ));
        }
        match self.limit {
            Limit::None => {}
            Limit::Files => notes.push("file limit reached".into()),
            Limit::Hits => notes.push("hit limit reached".into()),
            Limit::Cancelled => return "Search interrupted. Try again.".into(),
        }
        let count = match self.hits.len() {
            1 => "1 hit".to_string(),
            n => format!("{n} hits"),
        };
        if notes.is_empty() {
            count
        } else {
            format!("Partial results ({count}) · {}", notes.join(", "))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_is_never_a_complete_miss() {
        assert!(serde_json::from_str::<Report>("[]").is_err());
        let mut r = Report {
            hits: vec![],
            indexed: true,
            pending: None,
            skipped: 0,
            limit: Limit::None,
        };
        assert_eq!(r.summary(), "0 hits");
        let hit = TextHit {
            rel: "file".into(),
            abs: "file".into(),
            line: 1,
            match_start: 0,
            match_end: 1,
            snippet: "x".into(),
        };
        r.hits.push(hit.clone());
        assert_eq!(r.summary(), "1 hit");
        r.skipped = 1;
        assert_eq!(
            r.summary(),
            "Partial results (1 hit) · 1 file skipped (size or read error)"
        );
        r.hits.push(hit);
        r.skipped = 2;
        assert_eq!(
            r.summary(),
            "Partial results (2 hits) · 2 files skipped (size or read error)"
        );
        r.skipped = 0;
        assert_eq!(r.summary(), "2 hits");
        r.limit = Limit::Files;
        assert!(r.summary().contains("file limit"));
    }
}
