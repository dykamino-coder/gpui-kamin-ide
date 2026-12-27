//! Обратная сериализация поддерева `<svg>` в разметку для растеризатора.

use crate::values::ValueCx;
mod transform;
pub(super) use transform::element_transform;

mod attributes;
pub(super) use attributes::write_attributes;

mod instances;
mod limits;
use instances::Instances;
mod presentation;
use presentation::export_presented;
pub(super) use presentation::{is_presented, style_value, write_presented_style};

mod sizing;
pub use sizing::{serialize_sized, serialize_viewport};

mod filters;

mod geometry;
use filters::subtree_has;
use filters::untaint_filters;

use super::clip::synth_clip;
use crate::dom::resource_facts::view_box_ratio;
use crate::resources::svg_document::size::size_of;
mod context;
use crate::dom::{Element, Node};
pub(super) use context::SerializeCx;

/// Обратная сериализация поддерева в разметку SVG.
///
/// Дерево у нас уже разобрано, исходного текста нет — а растеризатору нужен
/// именно текст. Пишем только то, что имеет смысл внутри SVG: имя тега,
/// атрибуты и текстовые узлы.
pub fn serialize(e: &Element, vcx: ValueCx<'_>) -> String {
    crate::work::add!(SvgSerializeCalls, 1);
    crate::work::time!(_svg_time, SvgSerializeNs);
    let mut out = String::new();
    if subtree_has(e, "fedisplacementmap") {
        let mut copy = e.clone();
        untaint_filters(&mut copy);
        write_element(&copy, &mut out, vcx);
    } else {
        write_element(e, &mut out, vcx);
    }
    out
}

/// Writes `e` as its own document of synthesized ids.
pub fn write_element(e: &Element, out: &mut String, vcx: ValueCx<'_>) {
    write_in(e, out, &super::ClipIds::for_document(e), vcx);
}

/// Writes `e` inside a document whose synthesized ids come from `ids`.
pub fn write_in(e: &Element, out: &mut String, ids: &super::ClipIds, vcx: ValueCx<'_>) {
    let mut doc = Instances::new(e, view_box_ratio(e).unwrap_or_else(|| size_of(e)));
    write_with(e, out, ids, SerializeCx::default(), &mut doc, vcx);
    doc.finish(out, ids, vcx);
}

pub(super) fn write_children(e: &Element, out: &mut String, vcx: ValueCx<'_>) {
    let ids = super::ClipIds::for_document(e);
    let mut doc = Instances::new(e, view_box_ratio(e).unwrap_or_else(|| size_of(e)));
    let cx = SerializeCx::root(e);
    let presented = if e.tag.eq_ignore_ascii_case("clippath") {
        None
    } else {
        export_presented(e, cx)
    };
    if let Some(style) = &presented {
        out.push_str("<g style=\"");
        escape_attr(style, out);
        out.push_str("\">");
    }
    for child in &e.children {
        if let Node::Element(el) = child {
            write_with(el, out, &ids, cx, &mut doc, vcx);
        }
    }
    if presented.is_some() {
        out.push_str("</g>");
    }
    doc.finish(out, &ids, vcx);
}

fn write_with<'a>(
    e: &'a Element,
    out: &mut String,
    ids: &super::ClipIds,
    cx: SerializeCx<'a>,
    doc: &mut Instances<'a>,
    vcx: ValueCx<'_>,
) {
    let mut child_cx = if !cx.copy && std::ptr::eq(doc.root, e) {
        SerializeCx::root(e)
    } else {
        cx.descend(e)
    };
    let href = doc.reference(e, child_cx, ids, vcx);
    crate::work::add!(SvgSerializeNodes, 1);
    // Синтезированный `<clipPath>` пишется ПЕРЕД элементом (см. `synth_clip`).
    let clip_id = synth_clip(e, out, ids, cx, vcx);
    out.push('<');
    out.push_str(&e.tag);
    // `transform-origin` растеризатор не знает — точка отсчёта
    // вкатывается в сам transform парой translate. Одно значение — x,
    // второй осью служит середина fill-box (css-transforms §4);
    // доли — от fill-box (атрибуты width/height фигуры).
    let (combined, attr_bad) = element_transform(e, cx.view_box);
    // A detached clip is rasterized as geometry, independent of its
    // presentation paints (CSS Masking 1, clipping paths).
    let exported = if doc.root.tag.eq_ignore_ascii_case("clippath") {
        Some("fill:white;stroke:none".to_owned())
    } else {
        export_presented(e, child_cx)
    };
    write_attributes(
        e,
        out,
        &combined,
        &clip_id,
        attr_bad,
        exported.as_deref(),
        cx.copy,
        cx.new_id.map(|n| ids.instance(n)),
        href.as_deref(),
    );
    geometry::write_geometry(e, out);
    if let Some(t) = &combined {
        out.push_str(" transform=\"");
        escape_attr(t, out);
        out.push('"');
    }
    if let Some(id) = &clip_id {
        out.push_str(&format!(" clip-path=\"url(#{id})\""));
    }
    // CSS-геометрия и заливка SVG-фигур (SVG 2): стилевые ширина/высота
    // и `fill` доезжают до растеризатора презентационными атрибутами,
    // если разметка своих не задала.
    write_paint(e, out);
    if e.children.is_empty() {
        out.push_str("/>");
        return;
    }
    out.push('>');
    // Вложенный `<svg>` — свой вьюпорт для `view-box` детей; дети
    // `<clipPath>` — без синтеза своей обрезки.

    if e.tag.eq_ignore_ascii_case("svg") {
        let vb = view_box_ratio(e).unwrap_or_else(|| size_of(e));
        child_cx.view_box = vb;
    }
    if e.tag.eq_ignore_ascii_case("clippath") {
        child_cx.in_clip = true;
    }
    for child in &e.children {
        match child {
            Node::Text(t) => escape_text(t, out),
            Node::Element(el) => write_with(el, out, ids, child_cx, doc, vcx),
        }
    }
    if e.tag == "svg" && std::ptr::eq(doc.root, e) {
        doc.finish(out, ids, vcx);
    }
    out.push_str("</");
    out.push_str(&e.tag);
    out.push('>');
}

pub(super) fn escape_attr(v: &str, out: &mut String) {
    for ch in v.chars() {
        match ch {
            '"' => out.push_str("&quot;"),
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            c => out.push(c),
        }
    }
}

fn escape_text(v: &str, out: &mut String) {
    for ch in v.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            c => out.push(c),
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn write_paint(e: &Element, out: &mut String) {
    let has = |name: &str| e.attrs.iter().any(|(k, _)| k == name);
    if e.tag != "svg" {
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

pub(super) fn svg_box_style(c: &crate::style::computed::Computed) -> (Option<u8>, Option<bool>) {
    (
        c.reset_transforms.transform_box,
        c.reset_transforms.transform_box_fill,
    )
}

#[cfg(test)]
mod boundary_tests;
#[cfg(test)]
mod color_tests;
#[cfg(test)]
mod context_tests;
#[cfg(test)]
mod instance_tests;
#[cfg(test)]
mod presentation_tests;
