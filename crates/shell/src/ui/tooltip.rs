//! The tooltip of a button. gpui decides when it is shown; the passive layer of the
//! window draws it above every page. It stands above its button, below it at the top
//! of the window, or at its side for a column of buttons, and never lies over it.

use gpui::prelude::*;
use gpui::{App, Bounds, Pixels, SharedString, Window, div, px};
use kamin_metrics as m;

use crate::colors::rgba;
use crate::ui::popover::placement::{Side, fit};

const TEXT: f32 = 12.3;
const PAD_X: f32 = 10.0;
const PAD_Y: f32 = 5.0;
const MAX_W: f32 = 640.0;
/// Between the button and its tooltip.
const GAP: f32 = 6.0;
const GAP_BESIDE: f32 = 12.0;
/// A taller element is no button: its tooltip goes by the pointer.
const TALL: f32 = 60.0;
/// A wider one is a row: the tooltip stands over the pointer, not over the middle.
const WIDE: f32 = 140.0;

fn box_h() -> f32 {
    (TEXT * 1.3).round() + 2.0 * PAD_Y
}

/// What a tooltip belongs to.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spot {
    pub pointer: [f32; 2],
    /// Left, top, width and height of what must stay in sight.
    around: [f32; 4],
    beside: bool,
}

impl Spot {
    /// No element is known: the pointer itself stays in sight.
    pub fn pointer(x: f32, y: f32) -> Self {
        Self {
            pointer: [x, y],
            around: [x, y - 8.0, 0.0, 22.0],
            beside: false,
        }
    }

    fn of(source: Option<Bounds<Pixels>>, beside: bool, x: f32, y: f32) -> Self {
        let by_pointer = Self::pointer(x, y);
        let Some(source) = source else {
            return by_pointer;
        };
        let [left, top] = [source.origin.x, source.origin.y].map(f32::from);
        let [width, height] = [source.size.width, source.size.height].map(f32::from);
        let around = match () {
            () if height > TALL => return by_pointer,
            () if width > WIDE => [x, top, 0.0, height],
            () => [left, top, width, height],
        };
        Self {
            pointer: [x, y],
            around,
            beside,
        }
    }

    fn place(self, size: [f32; 2], viewport: [f32; 2]) -> [f32; 2] {
        let (side, gap) = if self.beside {
            (Side::Right, GAP_BESIDE)
        } else {
            (Side::Above, GAP)
        };
        fit(self.around, size, viewport, side, gap).origin
    }
}

/// Reports the tooltip of a hovered element to the window while gpui shows it.
pub struct KaminTooltip {
    text: SharedString,
    source: Option<Bounds<Pixels>>,
    beside: bool,
}

impl Drop for KaminTooltip {
    fn drop(&mut self) {
        if let Some(tx) = crate::host_link::event_tx() {
            let _ = tx.try_send(crate::host_link::ShellEvent::TooltipHide);
        }
    }
}

pub fn tooltip_box_at(text: &SharedString, spot: Spot, window: &mut Window) -> gpui::AnyElement {
    let p = kamin_theme::current_palette();
    let viewport = window.viewport_size();
    let viewport = [viewport.width, viewport.height].map(f32::from);
    let width = crate::ui::text_fit::measure_as(text, TEXT, gpui::FontWeight::NORMAL, window);
    let [left, top] = spot.place([width.ceil().min(MAX_W) + 2.0 * PAD_X, box_h()], viewport);
    let hint = div()
        .bg(rgba(p.bg_surface))
        .text_color(rgba(p.text_primary))
        .px(px(PAD_X))
        .py(px(PAD_Y))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(TEXT))
        .line_height(px((TEXT * 1.3).round()))
        .flex()
        .shadow(crate::ui::shadows::mini())
        // The box is as wide as its text; the limit stands on the text, on the
        // absolute box it would squeeze the text to an ellipsis.
        .child(
            div()
                .max_w(px(MAX_W.min(viewport[0] - 16.0).max(80.0)))
                .overflow_hidden()
                .whitespace_nowrap()
                .text_ellipsis()
                .child(text.clone()),
        );
    div()
        .absolute()
        .left(px(left))
        .top(px(top))
        .child(crate::ui::motion::turn::appearing("tooltip-fade", hint))
        .into_any_element()
}

impl KaminTooltip {
    fn spot(&self, window: &Window) -> Spot {
        let at = window.mouse_position();
        Spot::of(self.source, self.beside, at.x.into(), at.y.into())
    }
}

impl Render for KaminTooltip {
    /// Again and again: a press may have kept the tooltip away until now.
    fn render(&mut self, window: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
        if let Some(tx) = crate::host_link::event_tx() {
            let (text, spot) = (self.text.to_string(), self.spot(window));
            let _ = tx.try_send(crate::host_link::ShellEvent::TooltipShow(text, spot));
        }
        gpui::Empty
    }
}

/// The builder for `.tooltip()`.
pub fn tooltip(text: impl Into<SharedString>) -> impl Fn(&mut Window, &mut App) -> gpui::AnyView {
    build(text.into(), false)
}

/// The same for buttons that stand one under another.
pub fn beside(text: impl Into<SharedString>) -> impl Fn(&mut Window, &mut App) -> gpui::AnyView {
    build(text.into(), true)
}

fn build(text: SharedString, beside: bool) -> impl Fn(&mut Window, &mut App) -> gpui::AnyView {
    move |window, cx| {
        let source = window.tooltip_source();
        // Nothing is named while a divider is dragged.
        let text = if crate::drag_flag::active() {
            SharedString::default()
        } else {
            text.clone()
        };
        let tooltip = KaminTooltip {
            text,
            source,
            beside,
        };
        // The pointer has waited long enough: the frame gpui asks for now shows
        // the tooltip, not the one after its report.
        if let Some(Some(root)) = window.root::<crate::root::RootView>() {
            let (text, spot) = (tooltip.text.clone(), tooltip.spot(window));
            root.update(cx, |root, _| root.show_tooltip(text, spot));
        }
        cx.new(|_| tooltip).into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    const WINDOW: [f32; 2] = [1000.0, 700.0];

    fn spot(at: [f32; 4], beside: bool) -> Spot {
        let bounds = Bounds::new(point(px(at[0]), px(at[1])), size(px(at[2]), px(at[3])));
        Spot::of(Some(bounds), beside, at[0] + 5.0, at[1] + 5.0)
    }

    #[test]
    fn a_tooltip_leaves_its_button_in_sight() {
        let tip = [60.0, 26.0];
        // Above the middle of the button; under it at the top of the window.
        assert_eq!(
            spot([100.0, 300.0, 40.0, 40.0], false).place(tip, WINDOW),
            [90.0, 268.0]
        );
        assert_eq!(
            spot([100.0, 14.0, 40.0, 38.0], false).place(tip, WINDOW),
            [90.0, 58.0]
        );
        // In a column it goes towards the inside of the window.
        assert_eq!(
            spot([12.0, 80.0, 42.0, 42.0], true).place(tip, WINDOW),
            [66.0, 88.0]
        );
        assert_eq!(
            spot([950.0, 80.0, 40.0, 40.0], true).place(tip, WINDOW),
            [878.0, 87.0]
        );
    }

    #[test]
    fn a_row_and_a_large_area_go_by_the_pointer() {
        let tip = [60.0, 26.0];
        assert_eq!(
            spot([100.0, 300.0, 270.0, 40.0], false).place(tip, WINDOW),
            [75.0, 268.0]
        );
        assert_eq!(
            spot([100.0, 300.0, 270.0, 200.0], false),
            Spot::pointer(105.0, 305.0)
        );
    }
}
