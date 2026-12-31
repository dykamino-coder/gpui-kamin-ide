//! A snapshot of manual testing kept separate from the reference runs.

use super::readout as view;
use crate::events::{CzEvent, ShellEvent};
use crate::measurements::{Reading, Report};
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
        None => "Slowest 5% after 20 tries".into(),
    };
    let tries = if row.count == 1 { "try" } else { "tries" };
    view::column()
        .child(view::note(p).child(format!("This PC · {} {tries}", row.count)))
        .child(view::latency(f32::from(row.usual), max, goal, p))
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
        || "Only single frames observed".into(),
        |n| format!("Longest time between frames {n} ms"),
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
                view::note(p).child("Try opening a menu or moving between chats, then refresh."),
            );
        }
        if report.covered {
            panel = panel.child(
                view::note(p)
                    .child("Windows reported the window as hidden. Hidden frames are excluded."),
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
    panel.child(view::note(p).child("Your times appear beside the reference runs. They never change the scores."))
        .child(view::line().child(view::proof("local-method","About local results",open,tx,p)))
        .when(open, |el| el
            .child(view::note(p).child("From handling an action to the next frame accepted by Windows. It may include other activity. This does not measure display or network delay."))
            .child(view::note(p).child("Times show the median and, after 20 samples, the 95th percentile. Frame spacing covers up to half a second after the first response, including any pauses."))
            .child(view::note(p).child("Repeated requests before a frame count once. A different action ends the observation. Requests with no frame within two seconds have no time."))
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
        .filter(|r| !reference.contains(&r.kind.title()))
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
