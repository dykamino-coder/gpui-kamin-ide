//! A snapshot of manual testing kept separate from the reference runs.

use super::readout as view;
use crate::events::{CzEvent, ShellEvent};
use crate::measurements::{Action, Reading, Report};
use crate::ui::activate::Activate;
use crate::ui::design_samples::{DesignAction, DsBtn, ds_btn};
use crate::ui::time_fmt::utc_day;
use gpui::{AnyElement, Div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(super) fn time(row: &Reading, max: f32, p: &Palette) -> Div {
    let goal = super::overview::TARGET[usize::from(crate::web::software_render())];
    let slow = match row.slow {
        Some(ms) => format!("{ms} ms at the slow end"),
        None if row.count == 1 => "One observation only".into(),
        None => "Slowest 5% after 20 tries".into(),
    };
    let tries = if row.count == 1 { "try" } else { "tries" };
    view::column()
        .child(view::note(p).child(format!("This PC · {} {tries}", row.count)))
        .child(view::latency(row.usual as f32, max, goal, p))
        .child(view::note(p).child(slow))
}

fn dates(a: u32, b: u32) -> String {
    if a == b {
        utc_day(a)
    } else {
        format!("{} – {}", utc_day(a), utc_day(b))
    }
}

pub(super) fn detail(row: &Reading, p: &Palette) -> Div {
    let gap = row.gap.map_or_else(
        || "No interval between opening steps was measured".into(),
        |n| format!("Longest pause between opening steps {n} ms"),
    );
    view::stack()
        .child(view::label(p).child("On this computer"))
        .child(view::note(p).child(format!(
            "{} UTC · {} of {} responses took at least 250 ms",
            dates(row.days.0, row.days.1),
            row.holds,
            row.count
        )))
        .child(view::note(p).child(gap))
}

pub(super) fn chat(row: &Reading) -> bool {
    row.kind == Action::ChatReady
}

fn readiness(row: &Reading, open: bool, p: &Palette) -> Div {
    let noun = if row.count == 1 { "switch" } else { "switches" };
    view::stack()
        .child(view::line()
            .child(view::label(p).child(row.kind.title()))
            .child(view::label(p).child(format!("{} ms", row.usual)))
            .child(view::note(p).child(format!("{} {noun}", row.count)))
            .when_some(row.slow, |line, ms| line.child(view::note(p).child(format!("{ms} ms at the slow end")))))
        .child(view::note(p).child("From the switch in KaminADE until the page confirms the first messages are ready. They may appear on screen later."))
        .when(open, |el| el.child(view::note(p).child(format!(
            "{} UTC · {} took at least 250 ms. Only separate switches in the ordinary view count. Empty chats, Zen and background checks are excluded.",
            dates(row.days.0, row.days.1), row.holds
        ))))
}

pub(super) fn header(
    report: Option<&Report>,
    open: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Div {
    let button = |id: &'static str, title: &'static str, action: DesignAction| {
        let tx = tx.clone();
        ds_btn(DsBtn::Quiet, id, title, p).on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(action.clone())));
        })
    };
    let mut panel = view::panel(p).child(
        view::line()
            .child(view::label(p).child("On this computer").flex_grow(1.))
            .child(button(
                "refresh-times",
                "Refresh",
                DesignAction::RefreshMeasurements,
            ))
            .child(button(
                "clear-times",
                "Clear",
                DesignAction::ClearMeasurements,
            )),
    );
    if let Some(report) = report {
        let count = report.readings.iter().map(|r| r.count).sum::<usize>();
        let holds = report.readings.iter().map(|r| r.holds).sum::<usize>();
        let mode = if report.software {
            "Software"
        } else {
            "Graphics card"
        };
        if let (Some(a), Some(b)) = (
            report.readings.iter().map(|r| r.days.0).min(),
            report.readings.iter().map(|r| r.days.1).max(),
        ) {
            panel = panel
                .child(
                    view::line()
                        .child(view::label(p).child(if count == 1 {
                            "1 response".into()
                        } else {
                            format!("{count} responses")
                        }))
                        .child(view::note(p).child(format!("{holds} took at least 250 ms"))),
                )
                .child(view::note(p).child(format!(
                    "{} UTC · {mode} · v{}",
                    dates(a, b),
                    env!("CARGO_PKG_VERSION")
                )));
        } else if !report.covered {
            panel = panel.child(
                view::note(p)
                    .child("Open the command palette or Style, then come back and refresh."),
            );
        }
        if let Some(row) = report.readings.iter().find(|r| chat(r)) {
            panel = panel.child(readiness(row, open, p));
        } else if open {
            panel = panel.child(view::note(p).child("Chat readiness has no samples yet. Switch between two conversations with messages outside Zen, then refresh."));
        }
        if report.covered {
            panel = panel.child(
                view::note(p)
                    .child("Recording pauses when the window is hidden, minimized or inactive."),
            );
        }
        if open {
            let build = if report.stamp == 0 {
                "This session only".to_owned()
            } else {
                format!("Build {}", report.stamp)
            };
            panel = panel.child(view::note(p).child(format!(
                "{mode} · {build} · {}. Clear removes local samples for both modes.",
                env!("CARGO_PKG_VERSION")
            )));
        }
    } else {
        panel = panel.child(view::note(p).child("No local snapshot yet. Refresh to check again."));
    }
    panel.child(view::note(p).child("Menu and window times run from the request in KaminADE to the first frame accepted by Windows."))
        .child(view::note(p).child("Typing is excluded because the first frame may not contain your text."))
        .child(view::line().child(view::proof("local-method","About local results",open,tx,p)))
        .when(open, |el| el
            .child(view::note(p).child("Local times never change the scores. Input queues and display delay are excluded."))
            .child(view::note(p).child("Times show the median and, from 20 tries, the 95th percentile. Pauses count only between distinct steps of the same opening."))
            .child(view::note(p).child("Closing or switching windows can interrupt a timing. Windows may not report a window covered by another app. Sleep interrupts recording."))
            .child(view::note(p).child("Only action types, days and timing counts stay in this profile. Nothing is sent. Up to 128 responses per action and mode are kept for this build, saved on exit.")))
}

pub(super) fn additional(
    readings: &[Reading],
    reference: &[&str],
    max: f32,
    active: Option<&str>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Option<AnyElement> {
    let mut rows = readings
        .iter()
        .filter(|r| !chat(r) && !reference.contains(&r.kind.title()))
        .peekable();
    rows.peek()?;
    Some(
        view::stack()
            .gap(px(m::SPACE_4))
            .child(view::label(p).child("More actions on this computer"))
            .children(rows.map(|r| {
                let name = r.kind.title();
                let open = active == Some(name);
                view::stack()
                    .child(
                        view::line()
                            .child(
                                view::label(p)
                                    .flex_grow(1.)
                                    .flex_basis(px(m::SPACE_5 * 10.))
                                    .child(name),
                            )
                            .child(time(r, max, p))
                            .child(view::proof(name, "Details", open, tx, p)),
                    )
                    .when(open, |row| row.child(view::panel(p).child(detail(r, p))))
            }))
            .into_any_element(),
    )
}
