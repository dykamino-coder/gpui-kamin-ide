//! Install pseudo layers for block containers, inline blocks and cells.
//! Letter percentages need the text parent after first-line inheritance.

use crate::dom::Element;
use crate::style::computed::BoxStyle;
use crate::values::ValueCx;

/// CSS 2 sections 5.12.1-5.12.2 apply to block containers, including
/// inline-blocks and table cells. These specialized render paths must seed
/// their contents with the same layers as the ordinary block path.
pub fn install(element: &Element, merged: &mut BoxStyle, vcx: ValueCx<'_>) {
    install_first_letter(element, merged);
    // Без слоя у блока и у стиля нечего менять: запись копировала бы общий
    // вычисленный стиль коробки (P-18).
    if element.first_line.is_none() && merged.reset_text_box.first_line.is_none() {
        return;
    }
    let first_line = element.first_line.as_ref().map(|layer| {
        // CSS Pseudo 4 §2.1.3: inherit the block's computed values,
        // then cascade the pseudo's own declarations. Its old snapshot
        // still contains the block's specified em font size.
        let own = element
            .style
            .cascaded()
            .reset_text_box
            .first_line_own
            .as_deref()
            .unwrap_or(layer.cascaded());
        Box::new(crate::style::cascade::inherit::inherit(merged, own, vcx).into_computed())
    });
    merged.reset_text_box.first_line = first_line;
}

pub(crate) fn install_first_letter(element: &Element, merged: &mut BoxStyle) {
    if element.first_letter.is_none() && merged.reset_text_box.first_letter.is_none() {
        return;
    }
    merged.reset_text_box.first_letter = element
        .first_letter
        .as_ref()
        .map(|l| Box::new(l.cascaded().clone()));
}
