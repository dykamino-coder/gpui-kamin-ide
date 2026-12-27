//! Сериализация атрибутов геометрии, заливки и обводки SVG.

use super::escape_attr;
use crate::dom::Element;

#[allow(clippy::too_many_arguments)]
pub fn write_attributes(
    e: &Element,
    out: &mut String,
    combined: &Option<String>,
    clip_id: &Option<String>,
    attr_bad: bool,
    exported: Option<&str>,
    copy: bool,
    new_id: Option<String>,
    href: Option<&str>,
    size: Option<super::viewport::Size>,
) {
    if let Some(id) = new_id {
        out.push_str(&format!(" id=\"{id}\""));
    }
    if let Some(link) = href {
        out.push_str(&format!(" href=\"{link}\""));
    }
    if let Some((w, h)) = size {
        out.push_str(&format!(" width=\"{w}\" height=\"{h}\""));
    }
    for (k, v) in &e.attrs {
        if size.is_some() && matches!(k.as_str(), "width" | "height") {
            continue;
        }
        if (copy && k == "id") || (href.is_some() && matches!(k.as_str(), "href" | "xlink:href")) {
            continue;
        }
        // The cascade resolved the presented properties (`super::export_presented`).
        if super::is_presented(k) {
            continue;
        }
        if combined.is_some() && (k == "transform" || k == "transform-origin") {
            continue;
        }
        // Синтезированная обрезка заменяет CSS-запись фигуры: usvg её не
        // разбирает, а оставленная рядом с нашей `url()` спорила бы с ней.
        if clip_id.is_some() && k == "clip-path" {
            continue;
        }
        if k == "transform-origin" {
            continue;
        }
        // A cascaded geometry property replaces its presentation attribute
        // (`super::geometry`).
        if super::geometry::css_value(e, k).is_some() {
            continue;
        }
        if k == "transform" && attr_bad {
            continue;
        }
        // `divisor="0"` у feConvolveMatrix: по спеке берётся умолчание (сумма
        // ядра), а usvg на нуле возвращает ошибку и элемент исчезает.
        if k == "divisor" && v.trim().parse::<f32>().ok() == Some(0.0) {
            continue;
        }
        // Объявления трансформа из `style=` уже учтены в `e.style` и
        // уходят нашим `transform="…"`; в usvg `transform` —
        // презентационный атрибут, и объявление из `style` его ПЕРЕБИВАЕТ,
        // а CSS-запись `translate(100px, 0)` парсер SVG не понимает —
        // получалась единичная матрица (`svg-inline-styles-001..013`).
        let v = if k == "style" {
            std::borrow::Cow::Owned(super::style_value(
                v,
                |name| {
                    // `clip-path` из `style=` уже ушёл синтезированным
                    // `<clipPath>`: в usvg объявление `style` перебивает
                    // презентационный атрибут и погасило бы нашу ссылку.
                    (size.is_some() && matches!(name, "width" | "height"))
                        || matches!(
                            name,
                            "transform"
                                | "transform-origin"
                                | "transform-box"
                                | "translate"
                                | "rotate"
                                | "scale"
                        )
                        || (clip_id.is_some() && name == "clip-path")
                },
                exported,
            ))
        } else if matches!(k.as_str(), "href" | "xlink:href")
            && !matches!(e.tag.as_str(), "a" | "image")
        {
            crate::style::values::svg_paint::local_url(v)
        } else {
            super::super::shared::references::exported(k, v)
        };
        if k == "style" && v.is_empty() {
            continue;
        }
        out.push(' ');
        out.push_str(k);
        out.push_str("=\"");
        escape_attr(&v, out);
        out.push('"');
    }
    super::write_presented_style(e, exported, out);
}

#[allow(clippy::too_many_arguments)]
pub(super) fn write_paint(e: &Element, out: &mut String, sized: bool) {
    let has = |name: &str| e.attrs.iter().any(|(k, _)| k == name);
    if !sized && e.tag != "svg" {
        if let Some(crate::style::values::value::Len::Px(w)) = e.style.used().reset_box_layout.width
            && !has("width")
        {
            out.push_str(&format!(" width=\"{w}\""));
        }
        if let Some(crate::style::values::value::Len::Px(h)) =
            e.style.used().reset_box_layout.height
            && !has("height")
        {
            out.push_str(&format!(" height=\"{h}\""));
        }
    }
    // `fill`, `stroke` and `stroke-width` go out with the presented
    // properties (`presentation::export_presented`).
    if e.tag != "svg" {
        if let Some(crate::style::values::value::Len::Px(x)) = e.style.used().reset_svg_math.svg_x
            && !has("x")
        {
            out.push_str(&format!(" x=\"{x}\""));
        }
        if let Some(crate::style::values::value::Len::Px(y)) = e.style.used().reset_svg_math.svg_y
            && !has("y")
        {
            out.push_str(&format!(" y=\"{y}\""));
        }
    }
}
