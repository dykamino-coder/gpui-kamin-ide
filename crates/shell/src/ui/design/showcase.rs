//! Interactive examples run the actual motion code, isolated from user settings.
use super::readout as view;
use crate::colors::{rgba, tint};
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::design_samples::{self as ds, DesignAction, DesignState, DsBtn, ds_btn};
use crate::ui::{motion, pane};
use gpui::{AnyElement, App, Window, div, prelude::*, px};
use kamin_metrics::{self as m, controls as time};
use kamin_theme::Palette;
use smol::channel::Sender;

type Tx = Sender<ShellEvent>;

fn choose(tx: &Tx, action: DesignAction) -> impl Fn(&mut Window, &mut App) + 'static {
    let tx = tx.clone();
    move |_, _| {
        let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(action.clone())));
    }
}

pub(super) fn content(
    id: &'static str,
    index: usize,
    text: &'static str,
    p: &Palette,
) -> AnyElement {
    let line = div()
        .w_full()
        .flex()
        .items_center()
        .justify_center()
        .min_h(px(m::SIDEBAR_ROW_HEIGHT))
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_primary))
        .child(text);
    motion::turn::turning(id, index, m::RADIUS_SM, line).into_any_element()
}

pub(super) fn page(st: &DesignState, p: &Palette) -> AnyElement {
    let i = st.replay % 3;
    div()
        .w_full()
        .child(content(
            "demo-tool-body",
            i,
            [
                "Documents   /   notes.md",
                "3 results in 2 files",
                "Heading   /   Introduction",
            ][i],
            p,
        ))
        .into_any_element()
}

#[derive(IntoElement)]
struct Preview(bool);
impl RenderOnce for Preview {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let fraction = motion::layout::preview(self.0, window, cx);
        let p = kamin_theme::current_palette();
        let part = |title, alpha| {
            div()
                .flex_1()
                .min_w(px(0.))
                .h_full()
                .flex()
                .items_center()
                .justify_center()
                .rounded(px(m::ISLAND_RADIUS * fraction))
                .bg(tint(rgba(p.text_primary), alpha))
                .child(title)
        };
        let space = px(m::SPACE_2 * fraction);
        div()
            .flex()
            .w_full()
            .p(space)
            .gap(space)
            .h(px(m::SPACE_6 * 3.))
            .text_size(px(m::FS_SM))
            .text_color(rgba(p.text_primary))
            .child(part("Files", 0.12))
            .child(part("Editor", 0.07))
    }
}

pub(super) fn layout(state: &DesignState, tx: &Tx, p: &Palette) -> AnyElement {
    let strip = pane::switch_strip("demo-layout-switch");
    let button = |on, title| {
        pane::switch_item(
            strip,
            format!("preview-{title}"),
            title,
            state.preview_islands == on,
            p,
        )
        .on_press(choose(tx, DesignAction::PreviewIslands(on)))
    };
    view::stack()
        .child(
            view::line()
                .child(
                    pane::switch(strip, p)
                        .child(button(false, "Joined"))
                        .child(button(true, "Islands"))
                        .child(strip.layer()),
                )
                .child(
                    ds_btn(DsBtn::Secondary, "preview-replay", "Replay", p).on_press(choose(
                        tx,
                        DesignAction::PreviewIslands(!state.preview_islands),
                    )),
                ),
        )
        .child(Preview(state.preview_islands))
        .into_any_element()
}

pub(super) fn gallery(state: &DesignState, tx: &Tx, p: &Palette) -> AnyElement {
    let timed = |ms| {
        if motion::large_at_once() {
            "Instant in this mode".to_owned()
        } else {
            format!("{ms} ms")
        }
    };
    let tile = |name: &'static str, timing: String, hint: &'static str, body: AnyElement| {
        view::panel(p)
            .flex_basis(px(m::SPACE_7 * 13.))
            .flex_grow(1.)
            .child(
                view::line()
                    .justify_between()
                    .child(view::label(p).child(name))
                    .child(view::note(p).child(timing)),
            )
            .child(view::note(p).child(hint))
            .child(body)
    };
    let tabs = super::samples_nav::sample_tab_strip(state, tx, p);
    let next = match state.strip_tab.as_str() {
        "terminal" => "warning",
        "warning" => "output",
        _ => "terminal",
    };
    let play_tabs = view::stack().child(tabs).child(
        view::line().child(
            ds_btn(DsBtn::Secondary, "replay-tabs", "Replay", p)
                .on_press(choose(tx, DesignAction::PickStripTab(next.to_owned()))),
        ),
    );
    let glide = if motion::at_once() {
        "Instant"
    } else if crate::web::software_render() {
        "About 230 ms"
    } else {
        "About 220 ms"
    };
    view::line()
        .items_start()
        .gap(px(m::SPACE_4))
        .child(tile(
            "Follow the pointer",
            glide.into(),
            "Tool tabs · Hover, then choose a tab to change the output.",
            play_tabs.into_any_element(),
        ))
        .child(tile(
            "Move the panels",
            timed(time::MOTION_FOLD),
            "Style · Try both layouts without changing your workspace.",
            layout(state, tx, p),
        ))
        .child(tile(
            "Switch views",
            timed(time::MOTION_PAGE),
            "Native panels · Choose a view to see its contents slide in.",
            super::catalog::play(state, tx, p),
        ))
        .child(tile(
            "Show a hint",
            timed(time::MOTION_FADE),
            "Toolbars · Rest the pointer on the button, then move away.",
            ds::sample_tooltip(p),
        ))
        .child(tile(
            "Select a row",
            glide.into(),
            "Lists · Move away from the selected row and back.",
            super::samples_input::sample_list_item(state, tx, p),
        ))
        .child(tile(
            "Open a folder",
            if motion::at_once() {
                "Instant".to_owned()
            } else {
                format!("{} ms", time::MOTION_FOLD)
            },
            "Explorer · Expand a folder to turn its arrow.",
            super::samples_nav::sample_tree(state, tx, p),
        ))
        .into_any_element()
}
