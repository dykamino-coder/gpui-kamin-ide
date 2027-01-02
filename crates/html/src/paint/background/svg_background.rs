//! Фон канвы рисунка-картинки для покраски; размер и вырожденный `viewBox` рисунка —
//! факты самой картинки (`resources::images::vector`).

use crate::resources::images::root_tag::RootTag;
use crate::values::ValueCx;

/// Фон КАНВЫ рисунка: `style="background: …"` на корневом `<svg>`.
///
/// Это CSS-свойство замещаемого корня, а не SVG-контент — растеризатор его
/// не рисует, и рисунок из одного фона выходил прозрачным (box-sizing-007).
pub(crate) fn svg_root_background(
    markup: &str,
    vcx: ValueCx<'_>,
) -> Option<crate::style::values::value::Color> {
    let decls = crate::style::css::parse_decls(RootTag::of(markup)?.attr("style")?);
    // `background` раскрыт разбором: цвет — в `background-color`.
    let v = decls.last("background-color")?;
    crate::style::values::value::Color::parse(v.split_whitespace().next()?, vcx)
}
