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

const PAGE: usize = 12;
type Entry = [&'static str; 5];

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

fn item([surface, title, description, kind, path]: Entry, p: &Palette) -> AnyElement {
    let small = || div().text_size(px(m::FS_XS)).text_color(rgba(p.text_muted));
    div()
        .flex()
        .flex_col()
        .flex_grow(1.0)
        .flex_basis(px(350.0))
        .min_w(px(0.0))
        .gap(px(m::SPACE_1))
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
        .child(small().truncate().child(path))
        .when_some(super::results::example(surface, title), |row, measured| {
            row.child(small().text_color(rgba(p.text_secondary)).child(measured))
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
    let grid = div()
        .flex()
        .flex_wrap()
        .gap(px(m::SPACE_5))
        .children(entries[offset..end].iter().map(|&entry| item(entry, p)));
    Some(
        div()
            .flex()
            .flex_col()
            .gap(px(m::SPACE_4))
            .child(header)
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
            assert_eq!(parts.len(), 5);
            assert!(seen.insert((parts[0], parts[1])), "{row}");
            assert!(parts[2].ends_with('.') && !interaction(parts[3]).is_empty());
            assert!(parts[4].contains('.'));
        }
        assert_eq!(entries("token setup bridge").len(), 1);
        assert_eq!(entries("sessions/actions.rs").len(), 1);
    }
}
