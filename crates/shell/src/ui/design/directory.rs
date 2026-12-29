//! Search the component index without constructing inactive pages or timers.
//! Listings describe roles. Only the live examples instantiate application controls.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::design_samples::{DesignAction, DesignState, DsBtn, ds_btn};
use gpui::{AnyElement, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

const DETAIL_IDS: [&str; 12] = [
    "index-a", "index-b", "index-c", "index-d", "index-e", "index-f", "index-g", "index-h",
    "index-i", "index-j", "index-k", "index-l",
];
const PAGE: usize = DETAIL_IDS.len();
type Entry = [&'static str; 11];

fn sources() -> impl Iterator<Item = &'static str> {
    [include_str!("desktop.txt"), include_str!("bridge.txt")]
        .into_iter()
        .flat_map(str::lines)
        .filter(|s| !s.starts_with('#') && !s.is_empty())
}

fn entries(query: &str) -> Vec<Entry> {
    let mut result = Vec::new();
    for line in sources() {
        if !query.is_empty() {
            let terms = line.to_lowercase();
            if !query.split_whitespace().all(|word| terms.contains(word)) {
                continue;
            }
        }
        let mut fields = line.split('|');
        result.push(std::array::from_fn(|_| fields.next().unwrap_or_default()));
    }
    result
}

fn interaction(kind: &str) -> &'static str {
    match kind {
        "i" => "Read immediately",
        "t" => "Navigation and selection",
        "b" => "Immediate action",
        "p" => "Open and dismiss",
        "e" => "Immediate input",
        "g" => "Layout and direct manipulation",
        "s" => "Track and thumb",
        "l" => "Pending work only",
        _ => "",
    }
}

fn item(
    entry: Entry,
    index: usize,
    open: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let [
        surface,
        title,
        description,
        kind,
        path,
        states,
        scores,
        sample,
        count,
        key,
        color_source,
    ] = entry;
    let behavior = super::behavior::Behavior::lookup(key).expect("checked index policy");
    let tx = tx.clone();
    let action = if open { "Close" } else { "Details" };
    let button = ds_btn(DsBtn::Ghost, DETAIL_IDS[index % PAGE], action, p).on_press(move |_, _| {
        let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(
            DesignAction::IndexDetail(index),
        )));
    });
    let grades = super::rating::Grades::parse(scores);
    let small = || div().text_size(px(m::FS_XS)).text_color(rgba(p.text_muted));
    div()
        .flex()
        .flex_col()
        .flex_grow(1.0)
        .flex_basis(px(350.0))
        .min_w(px(0.0))
        .gap(px(m::SPACE_2))
        .border_t_1()
        .border_color(rgba(p.line))
        .pt(px(m::SPACE_3))
        .child(small().child(format!("{surface}  ·  {}", interaction(kind))))
        .child(
            div()
                .text_size(px(m::FS_MD))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .text_color(rgba(p.text_primary))
                .child(title),
        )
        .child(
            div()
                .text_size(px(m::FS_SM))
                .text_color(rgba(p.text_secondary))
                .child(description),
        )
        .child(
            div()
                .flex()
                .items_center()
                .flex_wrap()
                .justify_between()
                .gap(px(m::SPACE_1))
                .child(grades.summary(sample, behavior, p))
                .child(button),
        )
        .when(open, |card| {
            let sites = if count == "1" { "site" } else { "sites" };
            card.child(
                small()
                    .text_color(rgba(p.text_secondary))
                    .child(behavior.policy),
            )
            .child(grades.details(behavior, color_source, p))
            .child(small().child(format!("In source · {states}")))
            .child(small().child(format!("{count} matching {sites} · {path}")))
            .when_some(
                super::results::example(surface, title, sample),
                |row, measured| {
                    row.child(small().text_color(rgba(p.text_secondary)).child(measured))
                },
            )
        })
        .into_any_element()
}

pub(super) fn directory(
    design: &DesignState,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Option<AnyElement> {
    if design.group != "Index" && design.query.is_empty() {
        return None;
    }
    let entries = entries(&design.query);
    if entries.is_empty() {
        return None;
    }
    let last = (entries.len() - 1) / PAGE;
    let page = design.index_page.min(last);
    let link = |name, dest| {
        let tx = tx.clone();
        ds_btn(DsBtn::Secondary, name, name, p).on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(
                DesignAction::IndexPage(dest),
            )));
        })
    };
    let offset = page * PAGE;
    let end = (offset + PAGE).min(entries.len());
    let label = format!(
        "Component index   {}–{} of {}",
        offset + 1,
        end,
        entries.len()
    );
    let header = div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(px(m::SPACE_2))
        .child(
            div()
                .text_size(px(m::FS_SM))
                .text_color(rgba(p.text_secondary))
                .child(label),
        )
        .when(page > 0, |el| el.child(link("Previous", page - 1)))
        .when(page < last, |el| el.child(link("Next", page + 1)));
    let grid = div().flex().flex_wrap().gap(px(m::SPACE_5)).children(
        (offset..end).map(|i| item(entries[i], i, design.index_detail == Some(i), tx, p)),
    );
    Some(
        div()
            .flex()
            .flex_col()
            .gap(px(m::SPACE_4))
            .child(header)
            .child(div().text_size(px(m::FS_SM)).text_color(rgba(p.text_secondary)).child(
                "Each component shows its lowest verified score. The goal is 10 out of 10. \
                 Open Details to see what moves, which checks apply and where the numbers come from."
            ))
            .child(grid)
            .into_any_element(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_has_unique_descriptions_and_searchable_sources() {
        let mut seen = std::collections::HashSet::new();
        for row in sources() {
            let parts = row.split('|').collect::<Vec<_>>();
            assert_eq!(parts.len(), 11);
            assert_eq!(parts[6].contains("T –"), !parts[10].is_empty(), "{row}");
            assert!(
                super::super::behavior::Behavior::lookup(parts[9]).is_some_and(|b| b.valid()),
                "{row}"
            );
            assert_eq!(parts[6].split('·').count(), 5);
            assert!(super::super::rating::Grades::parse(parts[6]).has_score());
            assert!(parts[8].parse::<usize>().is_ok_and(|count| count > 0));
            if !parts[7].is_empty() {
                assert!(super::super::results::example(parts[0], parts[1], parts[7]).is_some());
            }
            assert!(seen.insert((parts[0], parts[1])), "{row}");
            assert!(parts[2].ends_with('.') && !interaction(parts[3]).is_empty());
            assert!(parts[4].contains('.'));
        }
        assert_eq!(entries("token setup bridge").len(), 1);
        assert_eq!(entries("sessions/actions.rs").len(), 1);
    }
}
