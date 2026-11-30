//! `transition-property` (css-transitions-1 §2.1): the properties whose
//! change starts a transition and which a running one interpolates. A set
//! of the values `frame_at` interpolates; any other property — discrete,
//! not animatable, or not interpolated yet — takes its after-change value
//! at once (§3: a transition starts only for a transitionable property), so
//! the first frame of a transition is the after-change style with only the
//! listed values taken from where the transition starts.

use crate::style::computed::Computed;

/// A set of interpolated values of a computed style.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TransitionProperties(u32);

const OPACITY: u32 = 1;
const BACKGROUND_COLOR: u32 = 1 << 1;
const COLOR: u32 = 1 << 2;
const WIDTH: u32 = 1 << 3;
const HEIGHT: u32 = 1 << 4;
const FONT_SIZE: u32 = 1 << 5;
const MARGIN_TOP: u32 = 1 << 6;
const MARGIN_RIGHT: u32 = 1 << 7;
const MARGIN_BOTTOM: u32 = 1 << 8;
const MARGIN_LEFT: u32 = 1 << 9;
const FILTER: u32 = 1 << 10;
const BACKDROP_FILTER: u32 = 1 << 11;
const TRANSLATE: u32 = 1 << 12;
const ROTATE: u32 = 1 << 13;
const SCALE: u32 = 1 << 14;
const TRANSFORM: u32 = 1 << 15;
/// `border-top-color`; the right, bottom and left sides follow (`side_bit`).
const BORDER_TOP_COLOR: u32 = 1 << 16;
const MARGIN: u32 = MARGIN_TOP | MARGIN_RIGHT | MARGIN_BOTTOM | MARGIN_LEFT;
const BORDER_COLOR: u32 = 0b1111 * BORDER_TOP_COLOR;

/// The bit of the colour of border side `side` (top, right, bottom, left).
const fn side_bit(side: usize) -> u32 {
    BORDER_TOP_COLOR << side
}

/// The values of each bit, as paths into `Computed`.
macro_rules! each_value {
    ($bits:expr, $f:ident) => {{
        let bits = $bits;
        if bits & OPACITY != 0 {
            $f!(reset_effects.opacity);
        }
        if bits & BACKGROUND_COLOR != 0 {
            $f!(reset_background.background);
        }
        if bits & COLOR != 0 {
            $f!(inh.ui.color);
        }
        if bits & WIDTH != 0 {
            $f!(reset_box_layout.width);
        }
        if bits & HEIGHT != 0 {
            $f!(reset_box_layout.height);
        }
        if bits & FONT_SIZE != 0 {
            $f!(inh.font.font_size);
        }
        if bits & MARGIN_TOP != 0 {
            $f!(reset_box_layout.margin.top);
        }
        if bits & MARGIN_RIGHT != 0 {
            $f!(reset_box_layout.margin.right);
        }
        if bits & MARGIN_BOTTOM != 0 {
            $f!(reset_box_layout.margin.bottom);
        }
        if bits & MARGIN_LEFT != 0 {
            $f!(reset_box_layout.margin.left);
        }
        // `drop-shadow()` is a function of `filter`.
        if bits & FILTER != 0 {
            $f!(reset_effects.filter);
        }
        if bits & FILTER != 0 {
            $f!(reset_effects.scrollbar_filter_ops);
        }
        if bits & FILTER != 0 {
            $f!(reset_effects.drop_shadow);
        }
        if bits & BACKDROP_FILTER != 0 {
            $f!(reset_effects.backdrop_blur);
        }
        if bits & BACKDROP_FILTER != 0 {
            $f!(reset_effects.backdrop_color);
        }
        if bits & TRANSLATE != 0 {
            $f!(reset_transforms.translate);
        }
        if bits & ROTATE != 0 {
            $f!(reset_transforms.rotate_prop);
        }
        if bits & SCALE != 0 {
            $f!(reset_transforms.scale_prop);
        }
        if bits & TRANSFORM != 0 {
            $f!(reset_transforms.transform);
        }
    }};
}

impl Default for TransitionProperties {
    /// The initial value of `transition-property`: `all`.
    fn default() -> Self {
        Self::ALL
    }
}

impl TransitionProperties {
    pub const ALL: Self = Self((side_bit(3) << 1) - 1);
    pub const NONE: Self = Self(0);

    /// The values of the property `name` (a shorthand: of its longhands);
    /// none for a property no transition interpolates.
    pub fn of_name(name: &str) -> Self {
        let name = name.to_ascii_lowercase();
        Self(match name.trim_start_matches("-webkit-") {
            "all" => Self::ALL.0,
            "opacity" => OPACITY,
            "background" | "background-color" => BACKGROUND_COLOR,
            "color" => COLOR,
            "width" => WIDTH,
            "height" => HEIGHT,
            "font" | "font-size" => FONT_SIZE,
            "margin" => MARGIN,
            "margin-top" => MARGIN_TOP,
            "margin-right" => MARGIN_RIGHT,
            "margin-bottom" => MARGIN_BOTTOM,
            "margin-left" => MARGIN_LEFT,
            "filter" => FILTER,
            "backdrop-filter" => BACKDROP_FILTER,
            "translate" => TRANSLATE,
            "rotate" => ROTATE,
            "scale" => SCALE,
            "transform" => TRANSFORM,
            "border" | "border-color" => BORDER_COLOR,
            "border-top" | "border-top-color" => side_bit(0),
            "border-right" | "border-right-color" => side_bit(1),
            "border-bottom" | "border-bottom-color" => side_bit(2),
            "border-left" | "border-left-color" => side_bit(3),
            _ => 0,
        })
    }

    pub fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    pub fn is_empty(self) -> bool {
        self.0 == 0
    }

    /// Some property is in both sets.
    pub fn intersects(self, other: Self) -> bool {
        self.0 & other.0 != 0
    }

    /// The border sides whose colour the set lists.
    fn sides(self) -> impl Iterator<Item = usize> {
        (0..4).filter(move |&side| self.0 & side_bit(side) != 0)
    }

    /// A listed value differs between `a` and `b`: a change of it starts a
    /// transition.
    pub fn changed(self, a: &Computed, b: &Computed) -> bool {
        let mut any = false;
        macro_rules! differs {
            ($($p:ident).+) => {
                any |= a.$($p).+ != b.$($p).+
            };
        }
        each_value!(self.0, differs);
        // A border colour compares used: `currentcolor` follows `color`.
        any || self
            .sides()
            .any(|side| a.used_border_color(side) != b.used_border_color(side))
    }

    /// `onto` with the listed values of `origin`.
    pub fn compose(self, origin: &Computed, onto: &Computed) -> Computed {
        let mut out = onto.clone();
        macro_rules! take {
            ($($p:ident).+) => {
                out.$($p).+ = origin.$($p).+.clone()
            };
        }
        each_value!(self.0, take);
        for side in self.sides() {
            out.reset_border.border_colors[side] = origin.used_border_color(side).into();
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_map_to_their_interpolated_values() {
        assert_eq!(
            TransitionProperties::of_name("all"),
            TransitionProperties::ALL
        );
        assert_eq!(TransitionProperties::of_name("Color").0, COLOR);
        assert_eq!(TransitionProperties::of_name("margin").0, MARGIN);
        assert_eq!(
            TransitionProperties::of_name("-webkit-transform").0,
            TRANSFORM
        );
        assert!(TransitionProperties::of_name("display").is_empty());
        assert!(TransitionProperties::of_name("--x").is_empty());
    }

    #[test]
    fn compose_takes_only_the_listed_values() {
        let (mut origin, mut onto) = (Computed::default(), Computed::default());
        origin.reset_effects.opacity = Some(0.25);
        origin.inh.ui.color = Some(Default::default());
        onto.reset_effects.opacity = Some(1.0);
        let opacity = TransitionProperties::of_name("opacity");
        let out = opacity.compose(&origin, &onto);
        assert_eq!(out.reset_effects.opacity, Some(0.25));
        assert_eq!(
            out.inh.ui.color, None,
            "an unlisted value is the after-change one"
        );
        assert!(opacity.changed(&origin, &onto));
        assert!(!TransitionProperties::of_name("width").changed(&origin, &onto));
    }
}
