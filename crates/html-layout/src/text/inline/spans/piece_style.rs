//! The style of a decorated piece's text (`PieceStyle`): what its
//! decorations read of the box style, shared with the box (the computed
//! style, paint and propagated lines), not a copy of the box style.

use crate::style::computed::{BoxStyle, Computed, DECOR_THROUGH, DECOR_UNDER, Decor};
use crate::style::decoration_paint::DecorationPaint;
use crate::style::values::value::Color;
use std::rc::Rc;

/// What the decorations of a piece's text read of its box style, shared with
/// the box: the computed style and paint (`BoxStyle::used_color`), the
/// propagated lines, the decorating box and the text shadow's mask ink.
#[derive(Clone, Debug)]
pub(crate) struct PieceStyle {
    /// The innermost element of the text (`BoxStyle::self_node`; 0: none).
    pub(crate) node: u64,
    computed: Rc<Computed>,
    paint: Option<Rc<DecorationPaint>>,
    pub(crate) decors: Rc<[Decor]>,
    decor_box: u64,
    shadow_ink: Option<Color>,
}

impl PieceStyle {
    pub(crate) fn of(style: &BoxStyle) -> Self {
        Self {
            node: style.self_node,
            computed: style.style_rc().clone(),
            paint: style.paint.clone(),
            decors: style.decors.clone(),
            decor_box: style.decor_box,
            shadow_ink: style.tree.text_shadow_ink,
        }
    }

    /// `style` gives the same values.
    pub(super) fn is(&self, style: &BoxStyle) -> bool {
        let paint = match (&self.paint, &style.paint) {
            (Some(a), Some(b)) => Rc::ptr_eq(a, b),
            (a, b) => a.is_none() && b.is_none(),
        };
        paint
            && self.node == style.self_node
            && Rc::ptr_eq(&self.computed, style.style_rc())
            && self.decor_box == style.decor_box
            && self.shadow_ink == style.tree.text_shadow_ink
            && (Rc::ptr_eq(&self.decors, &style.decors) || self.decors == style.decors)
    }

    /// The text of an inline element of the paragraph of element `owner`:
    /// its decoration may change alone.
    pub(crate) fn inline(&self, owner: u32) -> bool {
        self.node != 0 && self.node != u64::from(owner)
    }

    /// A box style with these values, for `BoxStyle::redecorated`, which
    /// reads nothing else of the box.
    pub(crate) fn to_box(&self) -> BoxStyle {
        use crate::style::box_input::BoxStyleInput;
        let mut style = BoxStyle::shared(BoxStyleInput {
            paint: self.paint.clone(),
            decor_box: self.decor_box,
            decors: self.decors.clone(),
            ..BoxStyleInput::from(self.computed.clone())
        });
        style.self_node = self.node;
        style.tree.text_shadow_ink = self.shadow_ink;
        style
    }

    /// These values with the propagated lines `decors`.
    pub(crate) fn with_decors(&self, decors: Rc<[Decor]>) -> Self {
        Self {
            decors,
            ..self.clone()
        }
    }

    /// A propagated underline and line-through reach the text.
    pub(crate) fn lines(&self) -> (bool, bool) {
        let has = |line: u8| self.decors.iter().any(|d| d.lines & line != 0);
        (has(DECOR_UNDER), has(DECOR_THROUGH))
    }

    pub(super) fn ink(&self) -> DecorInk {
        let c = &self.computed;
        DecorInk {
            hidden: c.inh.ui.hidden == Some(true),
            decors: self.decors.clone(),
            skip_ink: c.inh.text_ink.skip_ink != Some(0),
            skip_spaces: c.inh.text_ink.skip_spaces.unwrap_or(3),
            shadow_ink: self.shadow_ink,
        }
    }
}

/// The values of a piece's style its decorations read.
pub(super) struct DecorInk {
    pub(super) hidden: bool,
    pub(super) decors: Rc<[Decor]>,
    pub(super) skip_ink: bool,
    pub(super) skip_spaces: u8,
    pub(super) shadow_ink: Option<Color>,
}
