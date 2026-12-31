//! Filtering and playback for the live catalogue. No sample clock runs at rest.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::design_samples::{DesignAction, DesignState, DsBtn, ds_btn};
use crate::ui::pane;
use gpui::{AnyElement, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) fn matches(state: &DesignState, group: &str, name: &str, hint: &str) -> bool {
    if state.query.is_empty() {
        return state.group == group;
    }
    let terms = format!("{group} {name} {hint}").to_lowercase();
    state
        .query
        .split_whitespace()
        .all(|part| terms.contains(part))
}

pub(crate) fn header(state: &DesignState, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let send = |event: CzEvent| {
        let tx = tx.clone();
        move |_: &mut gpui::Window, _: &mut gpui::App| {
            let _ = tx.try_send(ShellEvent::Cz(event.clone()));
        }
    };
    let component = matches!(
        state.group,
        "Controls" | "Navigation" | "Feedback" | "Index"
    );
    let group = |strip, name: &'static str, title: &'static str, selected: bool| {
        let chosen = selected && state.query.is_empty();
        let search = state.search.clone();
        let choose = send(CzEvent::DesignSample(DesignAction::Group(name)));
        let id = format!("design-group-{title}");
        pane::switch_item(strip, id.clone(), title, chosen, p)
            .child(crate::probe::registry::probe_area(id))
            .on_press(move |window, cx| {
                if let Some(input) = &search {
                    input.update(cx, |s, cx| s.set_value("", window, cx));
                }
                choose(window, cx);
            })
    };
    let search = super::samples_input::sample_input(state.search.as_ref(), false, p);
    let strip = pane::switch_strip("design-groups");
    let items = |s| {
        pane::switch(s, p)
            .min_w(px(0.))
            .max_w_full()
            .self_start()
            .flex_wrap()
            .gap(px(pane::TAB_GAP))
    };
    let buttons = items(strip)
        .child(group(strip, "Index", "Components", component))
        .child(group(strip, "Motion", "Motion", state.group == "Motion"))
        .child(group(
            strip,
            "Measurements",
            "Measurements",
            state.group == "Measurements",
        ))
        .child(group(strip, "Tokens", "Theme", state.group == "Tokens"))
        .child(strip.layer());
    div()
        .flex()
        .flex_col()
        .min_w(px(0.0))
        .gap(px(m::SPACE_3))
        .child(buttons)
        .when(component && state.query.is_empty(), |el| {
            let s = pane::switch_strip("design-examples");
            el.child(
                items(s)
                    .children(
                        ["Index", "Controls", "Navigation", "Feedback"]
                            .into_iter()
                            .map(|name| group(s, name, name, state.group == name)),
                    )
                    .child(
                        pane::switch_item(s, "design-bridge", "Bridge ↗", false, p).on_press(send(
                            CzEvent::SetCustomizeContribPage("claudeBridgeCzDesign".into()),
                        )),
                    )
                    .child(s.layer()),
            )
        })
        .child(search)
        .when(!state.query.is_empty(), |el| {
            el.child(
                div()
                    .text_size(px(m::FS_SM))
                    .text_color(rgba(p.text_muted))
                    .child("Showing matches across all groups"),
            )
        })
        .into_any_element()
}

pub(super) fn play(state: &DesignState, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let strip = pane::switch_strip("design-switch");
    let mut row = pane::switch(strip, p).max_w_full().flex_wrap();
    for (i, label) in ["Files", "Search", "Outline"].into_iter().enumerate() {
        let tx = tx.clone();
        row = row.child(
            pane::switch_item(strip, label, label, state.replay % 3 == i, p).on_press(
                move |_, _| {
                    let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(
                        DesignAction::Segment(i),
                    )));
                },
            ),
        );
    }
    let tx = tx.clone();
    div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(px(m::SPACE_3))
        .child(row.child(strip.layer()))
        .child(
            ds_btn(DsBtn::Secondary, "design-play", "Replay", p).on_press(move |_, _| {
                let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(DesignAction::Replay)));
            }),
        )
        .child(super::showcase::page(state, p))
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn global_search_and_local_groups() {
        let mut state = DesignState::default();
        assert!(!matches(&state, "Tokens", "Colors", "Accent"));
        state.query = "accent col".into();
        assert!(matches(&state, "Tokens", "Colors", "Accent"));
        assert!(!matches(&state, "Controls", "Buttons", "Accent"));
    }
}
