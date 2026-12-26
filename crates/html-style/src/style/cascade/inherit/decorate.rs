//! Стадия коробки, оформление текста: линии text-decoration распространяются на потомков в потоке
//! (css-text-decor-3 §2.1) с цветом, толщиной, смещением и шрифтом украшающей коробки.

use super::*;
use crate::style::computed::BoxStyle;
use crate::values::ValueCx;

/// Украшения текста (css-text-decor-3 §2.1): линии не наследуются, а
/// РАСПРОСТРАНЯЮТСЯ на всех потомков в потоке, кроме атомарных строчных
/// (`inline-block`, `inline-table`…) и вынесенных из потока (флоаты,
/// абсолюты); цвет, рисунок, толщина и метрики — от украшающей коробки.
/// `display: contents` коробки не даёт и своих линий не кладёт.
pub(super) fn decorate(
    input: crate::box_facts::DecorationInputs<'_, crate::style::computed::Decor>,
    own: &Computed,
    c: &mut BoxStyle,
    own_px: f32,
    vcx: ValueCx<'_>,
) {
    use crate::style::computed::DecorFont;
    let over_lang = over_lang(c);
    // The parent's list is shared as is; a box that changes it owns a copy.
    let mut decors = input.inherited.cloned().unwrap_or_default();
    // Линии, пришедшие в блок, используют метрики его анонимной строчной коробки.
    if input.block {
        let font = DecorFont {
            family: c.inh.font.font_family.clone(),
            monospace: c.inh.font.monospace,
            weight: c.inh.font.font_weight,
            italic: c.inh.font.italic,
            stretch: c.inh.font.font_stretch,
            size: own_px,
        };
        let position = c.inh.text_ink.underline_pos.unwrap_or(0);
        if decors
            .iter()
            .any(|d| d.font != font || d.position != position || d.over_lang != over_lang)
        {
            let mut list = decors.to_vec();
            for d in list.iter_mut() {
                d.font = font.clone();
                d.position = position;
                d.over_lang = over_lang;
            }
            decors = list.into();
        }
    }
    let own_decor = input.generates_box.then(|| {
        own_decor(
            c,
            &c.reset_text_box,
            own.reset_fragmentation.bdb_clone,
            own_px,
            vcx,
        )
    });
    if let Some(d) = own_decor.flatten() {
        // Повторное слияние того же стиля (`inherit(merged, own)`) не должно
        // класть линию второй раз.
        if decors.last() != Some(&d) {
            let mut list = decors.to_vec();
            list.push(d);
            decors = list.into();
        }
    }
    c.decors = decors;
}

/// The language of box `c` is Japanese, Korean or Mongolian (`Decor::over_lang`).
fn over_lang(c: &BoxStyle) -> bool {
    c.inh.text_flow.lang.as_deref().is_some_and(|l| {
        let l = l.to_ascii_lowercase();
        ["ja", "ko", "mn"]
            .iter()
            .any(|p| l == *p || l.starts_with(&format!("{p}-")))
    })
}

/// The decoration box `c` lays on its text with the text-decoration values
/// `text` (css-text-decor-3 §2.1): `None` without lines. `clone`: the box's
/// `box-decoration-break: clone`; `own_px`: its font size.
fn own_decor(
    c: &BoxStyle,
    text: &crate::style::computed::ResetTextBox,
    clone: bool,
    own_px: f32,
    vcx: ValueCx<'_>,
) -> Option<crate::style::computed::Decor> {
    use crate::style::computed::{Decor, DecorFont, DecorLen};
    let lines = text.td_lines.filter(|l| *l != 0)?;
    let family = crate::style::cascade::compute::decor_family(c, vcx);
    let resolve = |l| crate::style::cascade::compute::resolve_decor_len(l, &family, own_px, vcx);
    let thickness = match text.td_thickness.map(resolve).unwrap_or_default() {
        DecorLen::Pct(k) => DecorLen::Px(k * own_px),
        t => t,
    };
    let offset = match c.inh.text_ink.underline_offset.unwrap_or_default() {
        DecorLen::Pct(k) => DecorLen::Px(k * own_px),
        DecorLen::Px(v) => DecorLen::Px(v),
        _ => DecorLen::Auto,
    };
    let inset = match text.td_inset {
        Some(None) => None,
        Some(Some(pair)) => Some(pair),
        None => Some([DecorLen::Px(0.0); 2]),
    };
    Some(Decor {
        lines,
        style: text.td_style.unwrap_or_default(),
        color: c.used_color(&text.td_color),
        thickness,
        offset,
        position: c.inh.text_ink.underline_pos.unwrap_or(0),
        inset,
        clone,
        source: c.decor_box,
        rtl: c.wm().rtl(),
        over_lang: over_lang(c),
        font: DecorFont {
            family: c.inh.font.font_family.clone(),
            monospace: c.inh.font.monospace,
            weight: c.inh.font.font_weight,
            italic: c.inh.font.italic,
            stretch: c.inh.font.font_stretch,
            size: own_px,
        },
    })
}

/// Box style `c` with its own text-decoration values taken from `text`, a
/// paint-only change of the element (`Computed::with_paint_of`): its
/// decorations list (`BoxStyle::decors`) as the box stage makes it from those
/// values, the propagated part kept. `None` when the list does not show which
/// line is the box's own (the same line propagated to it and laid again) or
/// its font size is not absolute: then the box is built again.
pub(crate) fn redecorated(
    c: &BoxStyle,
    text: &crate::style::computed::ResetTextBox,
    vcx: ValueCx<'_>,
) -> Option<BoxStyle> {
    use crate::style::values::value::Len;
    // An inherited value never declared on the chain is the initial size the
    // box stage takes then (`compute::parent_font_px`).
    let own_px = match c.inh.font.font_size {
        Some(Len::Px(px)) => px,
        None => crate::style::cascade::compute::parent_font_px(
            &crate::style::computed::Computed::default(),
        ),
        Some(_) => return None,
    };
    let clone = c.reset_fragmentation.bdb_clone;
    let list = &c.decors;
    let inherited = match own_decor(c, &c.reset_text_box, clone, own_px, vcx) {
        Some(old) => {
            let n = list.len();
            if list.last() != Some(&old) || (n >= 2 && list[n - 2] == old) {
                return None;
            }
            &list[..n - 1]
        }
        // The line `old` would have laid is the propagated one: ambiguous.
        None if list.last().is_some_and(|d| d.source == c.decor_box) => return None,
        None => &list[..],
    };
    let mut decors = inherited.to_vec();
    if let Some(d) = own_decor(c, text, clone, own_px, vcx)
        && decors.last() != Some(&d)
    {
        decors.push(d);
    }
    let mut style = (**c).clone();
    style.take_decoration(text);
    let mut out = c.restyled(style);
    out.decors = decors.into();
    Some(out)
}
