//! Сериализация SVG с заданным размером области просмотра.

use super::{SerializeCx, escape_attr, escape_text, write_with};
use crate::dom::resource_facts::view_box_ratio;
use crate::dom::{Element, Node};
use crate::resources::svg_document::serialize::filters::subtree_has;
use crate::resources::svg_document::serialize::filters::untaint_filters;
use crate::values::ValueCx;

/// Разметка с корневой канвой ЗАДАННОГО размера: собственные width/height
/// корня заменяются, иначе растеризатор вписал бы рисунок по ним.
pub fn serialize_sized(e: &Element, w: f32, h: f32, nx: f32, ny: f32, vcx: ValueCx<'_>) -> String {
    serialize_viewport(e, (w, h), w, h, nx, ny, vcx)
}

/// Serialize a used CSS viewport without changing the computed style or natural size.
pub fn serialize_viewport(
    e: &Element,
    viewport: (f32, f32),
    w: f32,
    h: f32,
    nx: f32,
    ny: f32,
    vcx: ValueCx<'_>,
) -> String {
    crate::work::add!(SvgSerializeCalls, 1);
    crate::work::add!(SvgSerializeNodes, 1);
    crate::work::time!(_svg_time, SvgSerializeNs);
    let cleaned;
    let e = if subtree_has(e, "fedisplacementmap") {
        let mut copy = e.clone();
        untaint_filters(&mut copy);
        cleaned = copy;
        &cleaned
    } else {
        e
    };
    let ids = crate::resources::svg_document::ClipIds::for_document(e);
    let mut out = String::new();
    // Канва с запасом влево/вверх (`nx`, `ny` — переполнение в минус).
    let (cw, ch) = (w + nx, h + ny);
    out.push_str(&format!("<svg width=\"{cw}\" height=\"{ch}\""));
    // Пространство имён обязательно: разметка идёт растеризатору отдельным
    // документом. В XHTML рисунок часто пишут с ПРЕФИКСОМ (`<svg:svg
    // xmlns:svg=…>`), собственного `xmlns` у корня нет, а имена мы храним
    // без префикса — без этой строки usvg не разбирал документ вовсе, и
    // рисунок пропадал целиком (вся семья `*-replaced-*` в CSS2).
    if !e.attrs.iter().any(|(k, _)| k == "xmlns") {
        out.push_str(" xmlns=\"http://www.w3.org/2000/svg\"");
    }
    // Под зумом без `viewBox` пользовательские единицы обязаны вырасти вместе
    // с канвой (длины внутри рисунка — тоже used-значения, css-viewport-1
    // §zoom): `viewBox` в незумленных единицах растягивает содержимое на
    // зумленную канву (`zoom/svg-path`, `zoom/svg`). С `viewBox` масштаб уже
    // задаёт он сам.
    let z = e.style.used().inh.font.zoom_eff.unwrap_or(1.0);
    let shifted = nx > 0.0 || ny > 0.0;
    if ((z - 1.0).abs() > f32::EPSILON || shifted)
        && !e
            .attrs
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("viewbox"))
    {
        out.push_str(&format!(
            " viewBox=\"{} {} {} {}\"",
            -nx / z,
            -ny / z,
            cw / z,
            ch / z
        ));
    }
    // Канва шире коробки (`overflow: visible`, см. `element`): при `viewBox`
    // пользовательские единицы обязаны остаться прежними, иначе рисунок
    // растянулся бы на выросшую канву (`border-shape-shadow-ref`: рамка
    // 220 → 230). `viewBox` расширяется в той же пропорции, что и канва, а
    // при запасе влево/вверх — сдвигается на него.
    let (w0, h0) = viewport;
    let grown = w > w0 + 0.5 || h > h0 + 0.5 || shifted;
    // The root's presented properties come from the cascade (`export_presented`).
    let exported = super::export_presented(e);
    for (k, v) in &e.attrs {
        if k == "width" || k == "height" || super::is_presented(k) {
            continue;
        }
        if k == "style" {
            let style = super::style_value(v, |_| false, exported.as_deref());
            if !style.is_empty() {
                out.push_str(" style=\"");
                escape_attr(&style, &mut out);
                out.push('"');
            }
            continue;
        }
        out.push(' ');
        out.push_str(k);
        out.push_str("=\"");
        if grown && k.eq_ignore_ascii_case("viewbox") {
            let p: Vec<f32> = v
                .split([' ', ','])
                .filter(|s| !s.is_empty())
                .filter_map(|s| s.parse().ok())
                .collect();
            if p.len() == 4 && w0 > 0.0 && h0 > 0.0 {
                let (ux, uy) = (p[2] / w0, p[3] / h0);
                out.push_str(&format!(
                    "{} {} {} {}",
                    p[0] - nx * ux,
                    p[1] - ny * uy,
                    cw * ux,
                    ch * uy
                ));
                out.push('"');
                continue;
            }
        }
        escape_attr(v, &mut out);
        out.push('"');
    }
    super::write_presented_style(e, exported.as_deref(), &mut out);
    out.push('>');
    // Опорная коробка `view-box` для CSS-обрезки детей (`synth_clip`): корень
    // пишется здесь, а не в `write_element`.
    let cx = SerializeCx {
        view_box: view_box_ratio(e).unwrap_or(viewport),
        in_clip: false,
    };
    for child in &e.children {
        match child {
            Node::Text(t) => escape_text(t, &mut out),
            Node::Element(el) => write_with(el, &mut out, &ids, cx, vcx),
        }
    }
    out.push_str("</svg>");
    out
}

pub(super) fn nested_viewport(e: &Element, parent: (f32, f32)) -> (f32, f32) {
    use crate::style::values::value::Len;
    let axis = |name: &str, length: Option<Len>, base: f32| match length {
        Some(Len::Px(v)) => v,
        Some(Len::Pct(k)) => k * base,
        _ => e
            .attr(name)
            .and_then(|v| {
                let v = v.trim();
                if let Some(p) = v.strip_suffix('%') {
                    Some(p.parse::<f32>().ok()? * base / 100.)
                } else {
                    v.trim_end_matches("px").parse().ok()
                }
            })
            .unwrap_or(base),
    };
    let b = &e.style.used().reset_box_layout;
    (
        axis("width", b.width, parent.0),
        axis("height", b.height, parent.1),
    )
}
