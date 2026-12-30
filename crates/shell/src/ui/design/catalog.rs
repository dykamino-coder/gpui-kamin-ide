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
    const GROUPS: [&str; 7] = [
        "Controls",
        "Navigation",
        "Feedback",
        "Tokens",
        "Motion",
        "Index",
        "Measurements",
    ];
    let strip = pane::switch_strip("design-groups");
    let group = |name| {
        let chosen = state.group == name && state.query.is_empty();
        let search = state.search.clone();
        let choose = send(CzEvent::DesignSample(DesignAction::Group(name)));
        let id = format!("design-group-{name}");
        pane::switch_item(strip, id.clone(), name, chosen, p)
            .child(crate::probe::registry::probe_area(id))
            .on_press(move |window, cx| {
                if let Some(input) = &search {
                    input.update(cx, |s, cx| s.set_value("", window, cx));
                }
                choose(window, cx);
            })
    };
    let search = super::samples_input::sample_input(state.search.as_ref(), false, p);
    let buttons = pane::switch(strip, p)
        .min_w(px(0.0))
        .flex_wrap()
        .gap(px(pane::TAB_GAP))
        .children(GROUPS.into_iter().map(group))
        .child(
            pane::switch_item(strip, "design-bridge", "Bridge ↗", false, p).on_press(send(
                CzEvent::SetCustomizeContribPage("claudeBridgeCzDesign".into()),
            )),
        )
        .child(strip.layer());
    div()
        .flex()
        .flex_col()
        .min_w(px(0.0))
        .gap(px(m::SPACE_3))
        .child(search)
        .child(buttons)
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
    let mut row = pane::switch(strip, p);
    for (i, label) in ["One", "Two", "Three"].into_iter().enumerate() {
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
        .into_any_element()
}

pub(super) fn details(state: &DesignState, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    use kamin_metrics::controls as c;
    let motion = if crate::ui::motion::at_once() {
        "Reduced motion"
    } else if crate::ui::motion::large_at_once() {
        "Software rendering"
    } else {
        "Hardware rendering"
    };
    let lines = [
        ("Pointer and selection", "Move over a chosen item and back. The highlight fades into its ground. Row actions follow the same spring.".to_owned()),
        ("Panel layout",format!("Joined and Islands share one {} ms transition. Web content keeps its raster until the last frame.",c::MOTION_FOLD)),
        ("Forms and pages",format!("Background controls resize in {} ms. Native tabs enter in {} ms. Web pages and terminals keep their own content.", c::MOTION_NORMAL,c::MOTION_PAGE)),
        (motion,format!("Frame requests are spaced by at least {} ms on hardware or {} ms in software. Large surfaces appear immediately in software. Close, caret and text selection respond immediately.",c::FAST_FRAME_MS,c::SLOW_FRAME_MS)),
    ];
    let mut stack =
        div()
            .flex()
            .flex_col()
            .gap(px(m::SPACE_3))
            .when(state.query.is_empty(), |el| {
                el.child(play(state, tx, p))
                    .child(super::samples_nav::sample_tab_strip(state, tx, p))
            });
    for (heading, text) in lines {
        stack = stack.child(super::layout::block(
            heading,
            div()
                .text_size(px(m::FS_SM))
                .text_color(rgba(p.text_secondary))
                .child(text)
                .into_any_element(),
            p,
        ));
    }
    stack.into_any_element()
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
