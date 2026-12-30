//! Hardware references are immutable, collected off line. Opening Design
//! never attaches a profiler to the running window or starts a sampling timer.

use super::readout as view;
use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::design_samples::DesignState;
use gpui::{AnyElement, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

fn runs() -> impl Iterator<Item = [&'static str; 4]> {
    include_str!("runs.txt")
        .lines()
        .filter(|line| !line.starts_with('#') && !line.is_empty())
        .map(|line| {
            let mut fields = line.split('|');
            std::array::from_fn(|_| fields.next().unwrap_or_default())
        })
}

fn match_run(row: &[&str; 4], query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    let terms = format!("measurements reference motion {}", row.join(" ")).to_lowercase();
    query.split_whitespace().all(|word| terms.contains(word))
}

/// A cost belongs to the complete measured interaction on the reference
/// screen. Never attribute a strip's total to an individual cell.
pub(super) fn example(surface: &str, title: &str, sample: &str) -> Option<String> {
    let key = match (surface, title, sample) {
        ("KaminADE", "Inline Name", "") => "Start rename",
        ("KaminADE", "Command Palette", "") => "Command palette",
        ("KaminADE", "Tool Picker", "") => "Tool picker",
        (_, _, "") => return None,
        _ => sample,
    };
    let mut samples = Vec::new();
    for name in key.split(';') {
        let [_, source, timing, cost] = runs().find(|row| row[0] == name)?;
        samples.push(format!("Reference · {name}\n{source}\n{timing}\n{cost}"));
    }
    Some(samples.join("\n\n"))
}

fn method(p: &Palette) -> AnyElement {
    let note = || {
        div()
            .text_size(px(m::FS_SM))
            .text_color(rgba(p.text_secondary))
    };
    let stack = div()
        .flex()
        .flex_col()
        .gap(px(m::SPACE_3))
        .child(note().child(
            "29–30 Dec 2026 · Core i9-13900H · 2560 × 1380 unless specified · 125% · Windows · Iris Xe or WARP. Native runs identify the renderer and executable SHA-256 prefix. These reference builds can differ from this installation.",
        ))
        .child(note().child(
            "On AC, a clock of 90% or more qualifies for speed scores. At 60–89% a pass still counts. Slower results at that clock are observations only. First frame runs from input to render planning. Tab timing ends before the delayed tooltip. Cost includes it. Native host cost excludes browser subprocesses. Rest covers 550 ms after the action settles.",
        ))
        .child(note().child(
            "Page runs identify the page build and CEF host or Chromium. Style samples track CSS changes before presentation. Process costs come from separate runs. Fewer than three accepted samples are indicative only. A child control never represents the cost of the entire page.",
        ))
        .child(note().child(
            "Speed starts at 10. The largest penalty wins. First frame and gap each allow two intervals of 10 ms on GPU or 33 ms on WARP for native controls. Duration allows one interval plus 10% of the target. Exceeding a limit by a factor of two halves the score.",
        ));
    let stack = stack.child(note().child(
        "Load compares total CPU and GPU time to 1.1.10 on hardware and 1.1.11 in software. Paired within a minute on AC at 60% clock or above, within 10% of each other. The largest median increase counts. Double the cost scores 5. Extra frames at rest score 0, except for the active caret.",
    ));
    stack.into_any_element()
}

fn archive(design: &DesignState, p: &Palette) -> AnyElement {
    let note = || view::note(p);
    let query = &design.query;
    let selected = runs().filter(|row| match_run(row, query));
    let card = |[name, source, frames, cost]: [&'static str; 4]| {
        div()
            .flex()
            .flex_col()
            .flex_grow(1.0)
            .flex_basis(px(340.0))
            .min_w(px(0.0))
            .gap(px(m::SPACE_1))
            .border_t_1()
            .border_color(rgba(p.line))
            .pt(px(m::SPACE_2))
            .child(
                div()
                    .text_color(rgba(p.text_primary))
                    .text_size(px(m::FS_MD))
                    .child(name),
            )
            .child(note().child(source))
            .child(note().child(frames))
            .child(note().child(cost))
    };
    view::line()
        .items_start()
        .children(selected.map(card))
        .into_any_element()
}

pub(super) fn references(
    design: &DesignState,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Option<AnyElement> {
    if !design.query.is_empty() {
        return runs()
            .any(|row| match_run(&row, &design.query))
            .then(|| archive(design, p));
    }
    (design.group == "Measurements").then(|| {
        let list = super::overview::table(design, tx, p);
        let mut stack = view::stack().gap(px(m::SPACE_4)).child(list);
        for (id, title) in [
            ("method", "How this was measured"),
            ("archive", "All test runs"),
        ] {
            let open = design.proof == Some(id);
            stack = stack.child(view::line().child(view::proof(id, title, open, tx, p)));
            if open {
                stack = stack.child(if id == "method" {
                    method(p)
                } else {
                    archive(design, p)
                });
            }
        }
        stack.into_any_element()
    })
}

pub(super) fn sources(names: &str, p: &Palette) -> AnyElement {
    view::stack()
        .children(
            runs()
                .filter(|r| names.split(';').any(|name| name == r[0]))
                .map(|[title, source, response, cost]| {
                    view::stack()
                        .gap(px(m::SPACE_1))
                        .child(view::label(p).child(title))
                        .child(view::note(p).child(source))
                        .child(view::note(p).child(response))
                        .child(view::note(p).child(cost))
                }),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    #[test]
    fn measured_rows_are_searchable_by_source_and_action() {
        let found = super::runs()
            .filter(|r| super::match_run(r, "65b2e7 glide"))
            .count();
        assert_eq!(found, 2);
        assert!(
            super::example(
                "KaminADE",
                "Session Actions",
                "Glide with row actions · GPU"
            )
            .is_some()
        );
        assert!(super::example("Admin", "Sidebar", "").is_none());
        let detail = super::example(
            "KaminADE",
            "Session List",
            "Glide with row actions · GPU;Glide with row actions · WARP",
        )
        .unwrap();
        assert_eq!(detail.lines().count(), 9);
        assert!(!detail.contains(r"\n"));
    }

    #[test]
    fn measurements_have_sources_and_explicit_units() {
        assert!(super::runs().count() > 0);
        for [name, source, frames, cost] in super::runs() {
            assert!(!name.is_empty() && source.contains("n = "));
            assert!(
                source
                    .split_whitespace()
                    .any(|word| word.len() == 12 && word.bytes().all(|b| b.is_ascii_hexdigit()))
            );
            assert!(frames.contains("frames") && cost.contains("CPU"));
            if name.starts_with("Page · ") {
                assert!(source.contains("CEF host") || source.contains("Chromium"));
                assert!(cost.contains("GPU"));
                if name.contains(" · Style") {
                    assert!(frames.contains("ms") && cost.contains("Computed style only"));
                } else {
                    assert!(cost.contains("ms") && cost.contains("at rest"));
                    assert!(frames.contains("ms") || frames.contains("No GPU frames recorded"));
                }
            } else if name.starts_with("Release · ") {
                assert!(frames.contains("pairs") && frames.contains("at rest"));
                assert!(cost.contains('×') && cost.contains("Load"));
                assert!(source.contains("1.1.10") || source.contains("1.1.11"));
            } else {
                assert!(frames.contains("ms") && cost.contains("GPU") && cost.contains("at rest"));
            }
        }
    }
}
