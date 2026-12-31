//! Compare reference actions side by side. Local observations have their
//! own column and never enter the reference counts or scores.
use super::{local, readout as view, results};
use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::design_samples::DesignState;
use gpui::{AnyElement, Div, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

struct Action {
    title: &'static str,
    hint: &'static str,
    times: [Option<f32>; 2],
    cost: [&'static str; 2],
    sources: &'static str,
    extra: &'static str,
}

pub(super) const TARGET: [f32; 2] = [20., 66.];

impl Action {
    // Missing on either renderer can never claim a pass.
    fn status(&self) -> usize {
        if (0..2).any(|i| self.times[i].is_some_and(|t| t > TARGET[i])) {
            return 1;
        }
        if self.times.contains(&None) { 2 } else { 0 }
    }

    fn device(&self, i: usize, max: f32, p: &Palette) -> Div {
        let cost = self.cost[i];
        let mut col = view::column().child(view::note(p).child(["Graphics card", "Software"][i]));
        if let Some(first) = self.times[i] {
            col = col.child(view::latency(first, max, TARGET[i], p));
        } else {
            col = col.child(view::note(p).child("Not measured yet"));
        }
        if !cost.is_empty() {
            col = col.child(view::note(p).child(format!("{cost} time vs. previous")));
        }
        col
    }

    fn render(
        &self,
        max: f32,
        readings: &[crate::measurements::Reading],
        design: &DesignState,
        tx: &Sender<ShellEvent>,
        p: &Palette,
    ) -> Div {
        let open = design.proof == Some(self.title);
        let here = readings.iter().find(|v| v.kind.title() == self.title);
        let heading = view::line()
            .child(
                view::stack()
                    .flex_1()
                    .child(view::label(p).child(self.title))
                    .child(view::note(p).child(self.hint)),
            )
            .child(view::proof(self.title, "Details", open, tx, p));
        let numbers = view::line()
            .items_start()
            .gap(px(m::SPACE_5))
            .child(self.device(0, max, p))
            .child(self.device(1, max, p))
            .when(!readings.is_empty(), |line| {
                line.child(match here {
                    Some(r) => local::time(r, max, p),
                    None => view::column().child(view::note(p).child("Reference only")),
                })
            });
        view::stack()
            .border_t_1()
            .border_color(rgba(p.line))
            .pt(px(m::SPACE_4))
            .child(heading)
            .child(numbers)
            .when(open, |row| {
                let mut proof =
                    view::panel(p).when_some(here, |el, r| el.child(local::detail(r, p)));
                if !self.extra.is_empty() {
                    proof = proof.child(view::note(p).child(self.extra));
                }
                if !self.sources.is_empty() {
                    proof = proof.child(results::sources(self.sources, p));
                }
                if self.cost == ["", ""] {
                    proof = proof.child(view::note(p).child("Not compared with an older version"));
                }
                row.child(proof)
            })
    }
}

fn actions() -> impl Iterator<Item = Action> {
    include_str!("observations.txt")
        .lines()
        .filter(|s| !s.starts_with('#'))
        .map(|row| {
            let mut fields = row.split('|');
            let [title, hint, a, b, c, d, sources, extra] =
                std::array::from_fn(|_| fields.next().unwrap_or_default());
            Action {
                title,
                hint,
                times: [a.parse().ok(), b.parse().ok()],
                cost: [c, d],
                sources,
                extra,
            }
        })
}

fn summary(counts: [usize; 3], rows: &[Action], p: &Palette) -> Div {
    let tiles = ["On time", "Delayed", "Incomplete"]
        .into_iter()
        .zip(counts)
        .enumerate()
        .map(|(i, (name, n))| {
            let color = [p.accent_green, p.accent_orange, p.text_muted][i];
            view::stack()
                .flex_grow(1.)
                .flex_basis(px(m::SPACE_5 * 5.))
                .child(view::label(p).text_size(px(m::FS_XL)).child(n.to_string()))
                .child(
                    view::line()
                        .gap(px(m::SPACE_2))
                        .child(div().size(px(m::SPACE_2)).rounded_full().bg(rgba(color)))
                        .child(view::note(p).child(name)),
                )
        });
    let expensive = rows
        .iter()
        .flat_map(|r| {
            r.cost.iter().enumerate().filter_map(move |(i, cost)| {
                let (multiple, kind) = cost.split_once("× ")?;
                Some((multiple.parse::<f32>().ok()?, kind, i, r.title))
            })
        })
        .max_by(|a, b| a.0.total_cmp(&b.0));
    let slowest = rows
        .iter()
        .flat_map(|r| {
            r.times
                .into_iter()
                .enumerate()
                .filter_map(move |(i, t)| Some((t?, i, r.title)))
        })
        .max_by(|a, b| a.0.total_cmp(&b.0));
    let signal = |value: String, detail: String| {
        view::stack()
            .flex_grow(1.)
            .flex_basis(px(m::SPACE_7 * 7.))
            .child(view::label(p).text_size(px(m::FS_XL)).child(value))
            .child(view::note(p).child(detail))
    };
    let mode = |i: usize| ["with graphics card", "in software"][i];
    let findings = view::line()
        .items_start()
        .when_some(expensive.filter(|x| x.0 > 1.), |el, (n, unit, i, title)| {
            let what = if unit == "GPU" {
                "GPU time"
            } else {
                "CPU time"
            };
            el.child(signal(
                format!("{n}× {what}"),
                format!("Largest increase · {title} {}", mode(i)),
            ))
        })
        .when_some(slowest, |el, (ms, i, title)| {
            el.child(signal(
                format!("{ms} ms"),
                format!("Longest wait · {title} {}", mode(i)),
            ))
        });
    view::panel(p).child(view::line().children(tiles)).child(
        findings
            .border_t_1()
            .border_color(rgba(p.line))
            .pt(px(m::SPACE_3)),
    )
}

pub(super) fn table(design: &DesignState, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let rows: Vec<_> = actions().collect();
    let report = crate::measurements::report();
    let readings = report
        .as_ref()
        .map(|r| r.readings.as_slice())
        .unwrap_or_default();
    let reference = rows.iter().map(|a| a.title).collect::<Vec<_>>();
    let mut counts = [0; 3];
    for row in &rows {
        counts[row.status()] += 1;
    }
    let max = rows
        .iter()
        .flat_map(|r| r.times)
        .flatten()
        .chain(
            readings
                .iter()
                .filter(|r| !local::chat(r))
                .map(|r| r.usual as f32),
        )
        .fold(1.0_f32, f32::max);
    view::stack().gap(px(m::SPACE_4))
        .child(view::label(p).text_size(px(m::FS_XL)).child("Reference response time"))
        .child(summary(counts,&rows,p))
        .child(view::note(p).child("Shorter bars mean a quicker first response. Green means within 20 ms on the graphics card or 66 ms in software. A delay on either counts once."))
        .child(view::note(p).child("Compared with 1.1.10 on the graphics card and 1.1.11 in software. Each ratio shows the larger cost change."))
        .child(local::header(report.as_deref(),design.proof==Some("local-method"),tx,p))
        .children(rows.iter().map(|r| r.render(max,readings,design,tx,p)))
        .children(local::additional(readings,&reference,max,design.proof,tx,p))
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn summary_uses_both_renderers_and_never_counts_missing_time_as_fast() {
        let mut titles = std::collections::HashSet::new();
        for row in actions() {
            assert!(titles.insert(row.title));
            assert!(!row.extra.is_empty() || !row.sources.is_empty());
            if row.status() == 0 {
                assert!(row.times.iter().all(Option::is_some));
            }
            if row.title == "Tools menu" {
                assert_eq!(row.cost[0], "9.05× GPU");
                assert_eq!(row.status(), 2);
            }
            if row.title == "Join panels" {
                assert_eq!(row.times, [Some(30.5), Some(49.)]);
            }
        }
        assert!(titles.len() > 10);
    }
}
