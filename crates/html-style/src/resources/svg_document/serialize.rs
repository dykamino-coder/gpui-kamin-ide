//! Обратная сериализация поддерева `<svg>` в разметку для растеризатора.

use crate::defaults::DEFAULT_REPLACED_SIZE_PX;
use crate::values::ValueCx;
mod transform;
pub(super) use transform::element_transform;

mod attributes;
pub(super) use attributes::write_attributes;

mod sizing;
pub use sizing::{serialize_sized, serialize_viewport};

mod filters;

mod geometry;
use filters::subtree_has;
use filters::untaint_filters;

use super::clip::synth_clip;
use crate::dom::resource_facts::view_box_ratio;
use crate::resources::svg_document::size::size_of;
/// Viewport and clip content model of this serialization traversal.
#[derive(Clone, Copy)]
pub(super) struct SerializeCx {
    pub(super) view_box: (f32, f32),
    pub(super) in_clip: bool,
    /// The `color` the exported markup hands down here (`export_color`).
    pub(super) color: Option<crate::style::values::value::Color>,
}

impl Default for SerializeCx {
    fn default() -> Self {
        Self {
            view_box: DEFAULT_REPLACED_SIZE_PX,
            in_clip: false,
            color: None,
        }
    }
}
use crate::dom::{Element, Node};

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
    write_with(e, out, ids, SerializeCx::default(), vcx);
}

pub(super) fn write_with(
    e: &Element,
    out: &mut String,
    ids: &super::ClipIds,
    cx: SerializeCx,
    vcx: ValueCx<'_>,
) {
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
    let (color, color_decl) = export_color(e, cx.color);
    write_attributes(e, out, &combined, &clip_id, attr_bad, color_decl.as_deref());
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
    let mut child_cx = cx;
    child_cx.color = color;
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
            Node::Element(el) => write_with(el, out, ids, child_cx, vcx),
        }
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
    if let Some(fill) = &e.style.used().reset_svg_math.svg_fill
        && !has("fill")
    {
        out.push_str(" fill=\"");
        escape_attr(fill, out);
        out.push('"');
    }
    // Обводка и геометрия из КАСКАДА: правило `rect.frame { x: -0.5px;
    // stroke: black }` живёт в `<style>` с селектором, в разметке фигуры его
    // нет, а растеризатор видит только разметку. Разметка сильнее: свой
    // атрибут не перебиваем — как у `fill` выше.
    if let Some(stroke) = &e.style.used().reset_svg_math.svg_stroke
        && !has("stroke")
    {
        out.push_str(" stroke=\"");
        escape_attr(stroke, out);
        out.push('"');
    }
    if let Some(w) = &e.style.used().reset_svg_math.svg_stroke_width
        && !has("stroke-width")
    {
        // `vector-effect: non-scaling-stroke` из КАСКАДА (SVG 2
        // §vector-effect): толщина — в точках экрана. Само свойство в разметку
        // не уходит, поэтому собственный масштаб фигуры снимается с толщины
        // здесь: равномерный множитель стилевой матрицы √|det| (масштаб
        // предков не учитывается). Без этого `svgbox-stroke-box-003/004` при
        // верной геометрии рисовали обводку вдвое тоньше эталонной.
        let k = match (
            e.style.used().reset_svg_math.svg_non_scaling,
            e.style.used().reset_transforms.transform,
        ) {
            (Some(true), Some(t)) if !has("vector-effect") => (t.lin[0][0] * t.lin[1][1]
                - t.lin[0][1] * t.lin[1][0])
                .abs()
                .sqrt(),
            _ => 1.0,
        };
        match w.trim().trim_end_matches("px").parse::<f32>() {
            Ok(v) if k > 1e-6 && (k - 1.0).abs() > 1e-6 => {
                out.push_str(&format!(" stroke-width=\"{}\"", v / k));
            }
            _ => {
                out.push_str(" stroke-width=\"");
                escape_attr(w, out);
                out.push('"');
            }
        }
    }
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

/// CSS Color 4 §4.4: `currentColor` in the drawing is the computed `color` of
/// the element using it. Our cascade gives every SVG element its own value
/// from author rules, `style` attributes and the `color` presentation
/// attribute (`dom::presentational_hints::svg::presentation`) at their own
/// precedence; an element without one inherits it. The root's value inherited
/// from its HTML ancestors is put on the replaced element by layout
/// (`with_inherited_font` of the html crate). The rasterizer runs a cascade of
/// its own over the markup, so
/// the export contract is: the markup carries no `color` source of its own
/// (`is_color_source`), and the computed value goes out as a `style`
/// declaration on the root and on every element whose value differs from
/// what it inherits from its exported parent (`inherited`). Returns the
/// value the element passes on to its children and its declaration, if any.
pub(super) fn export_color(
    e: &Element,
    inherited: Option<crate::style::values::value::Color>,
) -> (Option<crate::style::values::value::Color>, Option<String>) {
    let color = e.style.used().inh.ui.color;
    let decl = match color {
        Some(c) if color != inherited => {
            let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
            Some(format!(
                "color:rgba({},{},{},{})",
                byte(c.r),
                byte(c.g),
                byte(c.b),
                c.a.clamp(0.0, 1.0)
            ))
        }
        _ => None,
    };
    (color.or(inherited), decl)
}

/// A markup source of `color` the cascade has already resolved: the
/// presentation attribute or a declaration of the `style` attribute.
pub(super) fn is_color_source(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case("color")
}

/// The declarations of a `style` attribute that stay in the markup, without
/// those `drop` names and with the exported `color` declaration appended.
pub(super) fn style_value(style: &str, drop: impl Fn(&str) -> bool, color: Option<&str>) -> String {
    let mut kept: Vec<&str> = style
        .split(';')
        .filter(|d| {
            let name = d.split(':').next().unwrap_or("");
            !d.trim().is_empty() && !is_color_source(name) && !drop(name.trim())
        })
        .collect();
    kept.extend(color);
    kept.join(";")
}

/// The exported `color` of an element without a `style` attribute.
pub(super) fn write_color_style(e: &Element, color: Option<&str>, out: &mut String) {
    if let Some(color) = color
        && !e.attrs.iter().any(|(k, _)| k == "style")
    {
        out.push_str(" style=\"");
        escape_attr(color, out);
        out.push('"');
    }
}

pub(super) fn svg_box_style(c: &crate::style::computed::Computed) -> (Option<u8>, Option<bool>) {
    (
        c.reset_transforms.transform_box,
        c.reset_transforms.transform_box_fill,
    )
}

#[cfg(test)]
mod color_tests;
#[cfg(test)]
mod context_tests;
