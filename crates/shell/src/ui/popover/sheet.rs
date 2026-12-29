//! The body of every menu, popover and dialog: a piece of the picture under
//! glass with round corners. It measures what it holds, finds its own place
//! beside what opened it and scrolls what does not fit, so nobody has to guess
//! the height of a list. It opens out of its opener (`motion::bloom`).

use super::glass;
use super::place::{MARGIN, Place, Width};
use crate::colors::rgba;
use crate::probe::registry::probe_area;
use crate::ui::motion::bloom::{Bloom, Part};
use gpui::prelude::*;
use gpui::{
    AnyElement, App, AvailableSpace, Bounds, ElementId, GlobalElementId, HitboxBehavior,
    InspectorElementId, LayoutId, MouseButton, Pixels, Rgba, SharedString, Style, Window, div,
    point, px, relative, size,
};
use kamin_metrics as m;
use kamin_theme::Palette;

pub(crate) const RADIUS: f32 = 16.0;

pub(crate) struct Sheet {
    id: SharedString,
    p: &'static Palette,
    place: Place,
    width: Width,
    veil: Option<Rgba>,
    selector: Option<&'static str>,
    parts: Vec<AnyElement>,
}

impl Sheet {
    /// `p` is the palette of what lies on glass.
    pub(crate) fn new(
        id: impl Into<SharedString>,
        place: Place,
        width: Width,
        p: &'static Palette,
    ) -> Self {
        Self {
            id: id.into(),
            p,
            place,
            width,
            veil: None,
            selector: None,
            parts: Vec::new(),
        }
    }

    /// Darken the program behind it.
    pub(crate) fn veil(mut self, color: Rgba) -> Self {
        self.veil = Some(color);
        self
    }

    /// The name tests find it by.
    pub(crate) fn selector(mut self, name: &'static str) -> Self {
        self.selector = Some(name);
        self
    }

    fn build(&mut self, viewport_w: f32) -> AnyElement {
        let p = self.p;
        let most = (viewport_w - 2.0 * MARGIN).max(1.0);
        let sheet = div()
            .id(self.id.clone())
            .debug_selector(|| "shell-popup".into())
            .relative()
            .flex()
            .flex_col()
            .max_h(relative(1.0))
            .map(|sheet| match self.width {
                Width::Of(width) => sheet.w(px(width.min(most))),
                Width::AtLeast(least) => sheet.min_w(px(least.min(most))).max_w(px(most)),
                // All of the width `measure` has found.
                Width::Between(least, largest) => sheet
                    .w_full()
                    .min_w(px(least.min(most)))
                    .max_w(px(largest.min(most))),
            })
            .font(crate::ui::typo::ui_font())
            .text_size(px(m::FS_LINE))
            .line_height(relative(1.5))
            .text_color(rgba(p.glass.ink_2))
            // A press inside does not close it.
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(glass::ground(RADIUS, p))
            .child(probe_area(self.id.to_string()));
        let sheet = match self.selector {
            Some(name) => sheet.child(
                div()
                    .debug_selector(move || name.into())
                    .absolute()
                    .inset_0(),
            ),
            None => sheet,
        };
        sheet
            .children(std::mem::take(&mut self.parts))
            .child(glass::edge(RADIUS, p))
            .into_any_element()
    }
}

/// How large the sheet is by itself. Text that wraps is high as its width has
/// it, so the width comes first.
fn measure(
    sheet: &mut AnyElement,
    width: Width,
    window: &mut Window,
    cx: &mut App,
) -> gpui::Size<Pixels> {
    let free = AvailableSpace::MaxContent;
    let natural = sheet.layout_as_root(size(free, free), window, cx);
    let Width::Between(..) = width else {
        return natural;
    };
    let across = AvailableSpace::Definite(natural.width.ceil());
    sheet.layout_as_root(size(across, free), window, cx)
}

impl ParentElement for Sheet {
    fn extend(&mut self, elements: impl IntoIterator<Item = AnyElement>) {
        self.parts.extend(elements);
    }
}

impl IntoElement for Sheet {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

pub(crate) struct Shown {
    bloom: Bloom,
    /// Only while it opens.
    motor: Option<AnyElement>,
    sheet: AnyElement,
}

impl gpui::Element for Sheet {
    type RequestLayoutState = Shown;
    type PrepaintState = Bounds<Pixels>;

    fn id(&self) -> Option<ElementId> {
        Some(ElementId::Name(format!("sheet-{}", self.id).into()))
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Shown) {
        let bloom = window.with_element_state(id.expect("has an id"), |state, _| {
            let bloom: Bloom = state.unwrap_or_else(|| Bloom::new(RADIUS));
            (bloom.clone(), bloom)
        });
        let sheet = self.build(window.viewport_size().width.into());
        let mut motor = bloom.is_opening().then(|| bloom.motor());
        let inner = motor.as_mut().map(|motor| motor.request_layout(window, cx));
        // It takes no place among its neighbours.
        let style = Style {
            position: gpui::Position::Absolute,
            ..Style::default()
        };
        let layout = window.request_layout(style, inner, cx);
        let shown = Shown {
            bloom,
            motor,
            sheet,
        };
        (layout, shown)
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        shown: &mut Shown,
        window: &mut Window,
        cx: &mut App,
    ) -> Bounds<Pixels> {
        let viewport = window.viewport_size();
        let Shown {
            bloom,
            motor,
            sheet,
        } = shown;
        let at = bloom.inside(|| {
            let natural = measure(sheet, self.width, window, cx);
            let frame = (self.place).frame(
                [natural.width.into(), natural.height.into()],
                [viewport.width.into(), viewport.height.into()],
            );
            let room = size(px(frame.size[0]), px(frame.size[1]));
            if room.height < natural.height || room.width < natural.width {
                sheet.layout_as_root(room.into(), window, cx);
            }
            // Whole pixels of the screen: a line between two of them is blurred.
            let scale = window.scale_factor();
            let [x, y] = frame.origin.map(|v| px((v * scale).round() / scale));
            Bounds::new(point(x, y), room)
        });
        bloom.stand(at, self.place.opener(at), window);
        // Before its content, whose own places come above this one.
        window.insert_hitbox(at, HitboxBehavior::BlockMouse);
        crate::web::cover_overlay(&at);
        if let Some(motor) = motor {
            motor.prepaint(window, cx);
        }
        bloom.inside(|| sheet.prepaint_at(at.origin, window, cx));
        at
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        shown: &mut Shown,
        at: &mut Bounds<Pixels>,
        window: &mut Window,
        cx: &mut App,
    ) {
        let Shown {
            bloom,
            motor,
            sheet,
        } = shown;
        if let Some(color) = self.veil {
            let whole = Bounds::new(point(px(0.0), px(0.0)), window.viewport_size());
            let veil = |window: &mut Window| window.paint_quad(gpui::fill(whole, color));
            // Fading a whole window is dear where the processor draws it.
            if crate::web::software_render() {
                veil(window);
            } else {
                bloom.paint(Part::Veil, window, veil);
            }
        }
        let shadow = crate::ui::shadows::pop();
        let corners = gpui::Corners::all(px(RADIUS));
        bloom.paint(Part::Shadow, window, |window| {
            window.paint_drop_shadows(*at, corners, &shadow);
        });
        bloom.paint(Part::Content, window, |window| sheet.paint(window, cx));
        if let Some(motor) = motor {
            motor.paint(window, cx);
        }
    }
}

#[cfg(test)]
#[path = "sheet_tests.rs"]
mod tests;
