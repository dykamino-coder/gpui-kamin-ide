//! Физические gutter классических полос (CSS Overflow 3 §4.2), включая `scrollbar-gutter:
//! stable` и `both-edges`: модель занятых сторон против уже зарезервированных Taffy, перенос
//! разницы в padding, размеры content-box и сдвиг обрезки переполнения. Обращение осей сетки
//! не совпадает с политикой стороны полосы на Windows (Blink
//! `ShouldPlaceBlockDirectionScrollbarOnLogicalLeft`), поэтому обе учитываются раздельно.

use crate::values::ValueCx;
pub mod positioned;
use crate::style::computed::{Computed, Display, Overflow};
use gpui::{AbsoluteLength, DefiniteLength, Div, Length, Styled, px};

#[derive(Clone, Copy)]
pub struct Model {
    pub bars: [bool; 2],
    /// Left, top, right, bottom, as painted on Windows.
    pub used: [f32; 4],
    /// Insets already reserved by Taffy's scrollbar_width.
    pub native: [f32; 4],
}
impl Model {
    pub fn new(c: &Computed, bars: [bool; 2]) -> Self {
        let width = c.reset_box_layout.scroll.thickness();
        let left = on_left(c);
        let grid = matches!(
            c.reset_box_layout.display,
            Some(Display::Grid | Display::InlineGrid)
        );
        let native_left = grid && reversed(c)[0];
        let mut model = Self {
            bars,
            used: [0.0; 4],
            native: [0.0; 4],
        };
        if bars[0] {
            model.used[3] = width;
            model.native[3] = width;
        }
        if bars[1] {
            model.used[if left { 0 } else { 2 }] = width;
            model.native[if native_left { 0 } else { 2 }] = width;
        }
        let vertical = c.wm().vertical();
        let overflow = if vertical {
            c.reset_box_layout.overflow_x
        } else {
            c.reset_box_layout.overflow_y
        };
        if !c.reset_box_layout.scroll.viewport_root
            && c.reset_box_layout.scroll.gutter.is_some_and(|v| v != 0)
            && matches!(overflow, Some(Overflow::Hidden | Overflow::Scroll))
        {
            let side = if vertical {
                3
            } else if left {
                0
            } else {
                2
            };
            model.used[side] = width;
            if c.reset_box_layout.scroll.gutter == Some(2) {
                model.used[(side + 2) % 4] = width;
            }
        }
        model
    }
    pub fn total(self) -> [f32; 2] {
        [self.used[0] + self.used[2], self.used[1] + self.used[3]]
    }
    pub(crate) fn native_total(self) -> [f32; 2] {
        [
            self.native[0] + self.native[2],
            self.native[1] + self.native[3],
        ]
    }
}
fn add(value: DefiniteLength, delta: f32, vcx: ValueCx<'_>) -> DefiniteLength {
    match value {
        DefiniteLength::Absolute(AbsoluteLength::Pixels(v)) => px(f32::from(v) + delta).into(),
        // Resolve the HTML fallback padding using the document root font.
        DefiniteLength::Absolute(AbsoluteLength::Rems(v)) => {
            px(v.0 * crate::style::values::value::root_font_px(vcx) + delta).into()
        }
        DefiniteLength::Fraction(v) => DefiniteLength::Calc(delta, v),
        DefiniteLength::Calc(px, pct) => DefiniteLength::Calc(px + delta, pct),
        DefiniteLength::Math(math) => DefiniteLength::Math(math.plus(delta)),
    }
}
fn subtract(value: &mut Option<Length>, extra: f32, vcx: ValueCx<'_>) {
    if let Some(Length::Definite(v)) = value {
        *v = add(*v, -extra, vcx);
    }
}
pub fn apply(mut div: Div, c: &Computed, vcx: ValueCx<'_>) -> Div {
    // Rendered boxes carry the model resolved with their explicit scroll owner.
    // Standalone adapters still reserve CSS stable gutters without native bars.
    let model = if c.reset_box_layout.scroll.used == [0.0; 4]
        && c.reset_box_layout.scroll.native == [0.0; 4]
    {
        Model::new(c, [false; 2])
    } else {
        Model {
            bars: [false; 2],
            used: c.reset_box_layout.scroll.used,
            native: c.reset_box_layout.scroll.native,
        }
    };
    let style = div.style();
    let difference: [f32; 4] = std::array::from_fn(|side| model.used[side] - model.native[side]);
    for (side, extra) in [
        &mut style.padding.left,
        &mut style.padding.top,
        &mut style.padding.right,
        &mut style.padding.bottom,
    ]
    .into_iter()
    .zip(difference)
    {
        if extra != 0.0 {
            *side = Some(add(side.unwrap_or_else(|| px(0.0).into()), extra, vcx));
        }
    }
    if style.content_box == Some(true) {
        let used = model.total();
        let native = model.native_total();
        for (axis, extra) in [used[0] - native[0], used[1] - native[1]]
            .into_iter()
            .enumerate()
        {
            if extra == 0.0 {
                continue;
            }
            if axis == 0 {
                subtract(&mut style.size.width, extra, vcx);
                subtract(&mut style.min_size.width, extra, vcx);
                subtract(&mut style.max_size.width, extra, vcx);
            } else {
                subtract(&mut style.size.height, extra, vcx);
                subtract(&mut style.min_size.height, extra, vcx);
                subtract(&mut style.max_size.height, extra, vcx);
            }
        }
    }
    if model.used != [0.0; 4] {
        let mut clip = style.overflow_clip_offset.unwrap_or([0.0; 4]);
        for (index, side) in [1, 2, 3, 0].into_iter().enumerate() {
            clip[index] -= model.used[side];
        }
        style.overflow_clip_offset = Some(clip);
    }
    div
}

/// Physical axes whose CSS scroll origin is at their far edge.
pub(crate) fn reversed(c: &Computed) -> [bool; 2] {
    c.wm().reversed_axes()
}

/// The vertical bar is on the left: a horizontal right-to-left box (Blink
/// `ComputedStyle::ShouldPlaceBlockDirectionScrollbarOnLogicalLeft`), except
/// the viewport's root scroller, whose bar follows the direction of the
/// browser UI and not the document's (Blink `layout_view.cc`
/// `LayoutView::ShouldPlaceBlockDirectionScrollbarOnLogicalLeft`: the main
/// frame keeps it on the right; Gecko `ScrollContainerFrame::IsScrollbarOnRight`:
/// the root by `layout.scrollbar.side`, UI direction by default). The UI is
/// left-to-right.
pub fn on_left(c: &Computed) -> bool {
    !c.reset_box_layout.scroll.viewport_root && !c.wm().vertical() && c.wm().rtl()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn styled(css: &str, viewport_root: bool) -> Computed {
        let doc = crate::values::DocumentValues::detached(crate::style::css::Media::default());
        let vcx = doc.values();
        let mut c = Computed::default();
        c.apply_decls(&crate::style::css::parse_decls(css), vcx);
        c.reset_box_layout.scroll.viewport_root = viewport_root;
        c
    }

    #[test]
    fn rtl_scrollers_put_the_bar_left_but_the_viewport_keeps_it_right() {
        assert!(on_left(&styled("direction: rtl", false)));
        assert!(!on_left(&styled("direction: rtl", true)));
        assert!(!on_left(&styled("direction: ltr", false)));
        // A vertical box has no left/right block-direction bar.
        assert!(!on_left(&styled(
            "direction: rtl; writing-mode: vertical-rl",
            false
        )));
        // The viewport's gutter model reserves the right lane.
        let model = Model::new(&styled("direction: rtl", true), [false, true]);
        assert_eq!((model.used[0], model.used[2]), (0.0, 15.0));
    }
}
