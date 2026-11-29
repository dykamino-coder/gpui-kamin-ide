//! Вложенный документ `<iframe>` (и `<object>` с документом): разбор `srcdoc` или
//! локального `src` с привязкой относительных `url(...)`, размер рамки по CSS, атрибутам
//! и умолчанию 300×150, свой viewport, quirks и слой ICB для вложенного дерева,
//! ограничение глубины вложенности и высота по содержимому (css-sizing-4 §frame-sizing).

mod embedded;
pub(crate) use embedded::{build_embedded, rejected};

use crate::defaults::{DEFAULT_REPLACED_HEIGHT_PX, DEFAULT_REPLACED_WIDTH_PX};
use crate::dom::Element;
use crate::layout::block::reorder::orthogonal_vertical_children;
use crate::layout::build_contracts::{EmbedRequest, EmbeddingScheme};
use crate::layout::options::RenderOpts;
use crate::layout::replaced::limits::responsive_embedded_sizing;
use crate::style::computed::{BoxStyle, Computed};
use crate::style::values::value::Len;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, px};

/// Картинка: `src` с `data:`-URI или путь. Внешние URL не грузим — документ
/// рисуется в чате, где сеть запрещена по тем же причинам, что и в вебвью.
/// Приклеить базовую папку к относительным `url(...)` вложенного документа.
fn resolve_embedded_urls(html: &str, dir: &std::path::Path) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find("url(") {
        out.push_str(&rest[..at + 4]);
        rest = &rest[at + 4..];
        let Some(end) = rest.find(')') else { break };
        let raw = &rest[..end];
        let inner = raw.trim().trim_matches('"').trim_matches('\'');
        if inner.starts_with("data:") || inner.contains("://") || inner.starts_with('/') {
            out.push_str(raw);
        } else {
            let abs = format!("file:///{}", dir.join(inner).display()).replace('\\', "/");
            out.push('"');
            out.push_str(&abs);
            out.push('"');
        }
        out.push(')');
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    out
}

/// `<object>`, чей `data` — ДОКУМЕНТ, а не картинка (HTML §4.8.7: сначала
/// атрибут `type`, иначе по расширению адреса). Гейт нарочно узкий: `.svg`,
/// `image/*` и растры остаются на пути картинки (css-images
/// `object-fit-*-svg-*o` — 32 зелёных пары, `object-fit-*-png-*o` — 12).
/// Запрос и якорь адреса отрезаются до проверки расширения.
pub(crate) fn object_is_document(e: &Element) -> bool {
    if let Some(t) = e.attr("type") {
        let t = t.trim().to_ascii_lowercase();
        if t.starts_with("text/html") || t.starts_with("application/xhtml+xml") {
            return true;
        }
        if t.starts_with("image/") {
            return false;
        }
    }
    let url = e.attr("data").unwrap_or_default();
    let path = url
        .split(['?', '#'])
        .next()
        .unwrap_or(url)
        .to_ascii_lowercase();
    [".html", ".htm", ".xht", ".xhtml"]
        .iter()
        .any(|ext| path.ends_with(ext))
}

pub(crate) fn iframe(e: &Element, inherited: &Computed, opts: &RenderOpts) -> Option<AnyElement> {
    let vcx = opts.cx.vcx();
    // Глубина вложенных документов — от циклических рамок.
    if opts.cx.contracts.frame_depth >= 3 {
        return None;
    }
    // HTML: the presence of srcdoc (even empty) takes precedence over src.
    let html = if let Some(html) = e.attr("srcdoc") {
        html.to_owned()
    } else {
        let src = e.attr("src")?;
        let path = src
            .strip_prefix("file:///")
            .or_else(|| src.strip_prefix("file://"))?;
        let html = std::fs::read_to_string(path).ok()?;
        match std::path::Path::new(path).parent() {
            Some(dir) => resolve_embedded_urls(&html, dir),
            None => html,
        }
    };
    // Resolve against the containing block, before sizing the child viewport.
    let mut resolved = super::image::pct_height_to_px(e, inherited);
    resolved
        .style
        .used_mut()
        .resolve_viewport(opts.viewport, vcx);
    let in_flow = !matches!(
        e.style.used().reset_positioned.position,
        Some(crate::style::computed::Position::Absolute | crate::style::computed::Position::Fixed)
    );
    if in_flow
        && let Some(Len::Pct(k)) = resolved.style.used().reset_box_layout.width
        && let Some(width) = opts.cx.constraints.avail_w()
    {
        resolved.style.used_mut().reset_box_layout.width = Some(Len::Px(k * width));
    }
    if in_flow
        && let Some(Len::Pct(k)) = resolved.style.used().reset_box_layout.height
        && let Some(height) = opts.cx.constraints.avail_h
    {
        resolved.style.used_mut().reset_box_layout.height = Some(Len::Px(k * height));
    }
    let e = &resolved;
    let attr_len = |k: &str| e.attr(k).and_then(|v| v.parse::<f32>().ok());
    // Размер: CSS сильнее атрибутов; умолчание — 300×150 (CSS 2.2 §замещаемые).
    // Рамка и отбивка лежат СНАРУЖИ размера содержимого (CSS 2.1 §10.3.2,
    // `box-sizing: content-box`), а раскладка меряет `w`/`h` как border-box:
    // без поправки `border: 1px` съедал 300×150 изнутри
    // (`responsive-iframe-unsized-ref`: 302×152).
    let st = &*e.style.used();
    let px_sum = |sides: &[Option<Len>]| -> f32 {
        sides
            .iter()
            .filter_map(|s| match s {
                Some(Len::Px(v)) => Some(*v),
                _ => None,
            })
            .sum()
    };
    let bw = st.borders();
    let (ex, ey) = if crate::layout::native_box::native_content_box(st) {
        (0.0, 0.0)
    } else {
        (
            px_sum(&[
                st.reset_box_layout.padding.left,
                st.reset_box_layout.padding.right,
                bw.left,
                bw.right,
            ]),
            px_sum(&[
                st.reset_box_layout.padding.top,
                st.reset_box_layout.padding.bottom,
                bw.top,
                bw.bottom,
            ]),
        )
    };
    let border_box = st.reset_border.border_box == Some(true);
    let (w, outer_w) = match st.reset_box_layout.width {
        Some(Len::Px(v)) if border_box => ((v - ex).max(0.0), v),
        Some(Len::Px(v)) => (v, v + ex),
        _ => {
            let v = attr_len("width").unwrap_or(DEFAULT_REPLACED_WIDTH_PX);
            (v, v + ex)
        }
    };
    let (h, outer_h) = match st.reset_box_layout.height {
        Some(Len::Px(v)) if border_box => ((v - ey).max(0.0), v),
        Some(Len::Px(v)) => (v, v + ey),
        _ => {
            let v = attr_len("height").unwrap_or(DEFAULT_REPLACED_HEIGHT_PX);
            (v, v + ey)
        }
    };
    // Рамка меряет свои `@media` своей коробкой (`doc::parse_embedded`).
    // Правила, метрики корня и режим quirks у вложенного документа свои:
    // его дерево собирается в ЕГО области, внешняя возвращается сама.
    let responsive = st.reset_context.frame_sizing_height
        && matches!(st.reset_box_layout.height, None | Some(Len::Auto))
        && e.attr("height").is_none()
        && responsive_embedded_sizing(&html);
    let embedded = match opts.cx.contracts.build.embedded(EmbedRequest {
        html: &html,
        theme_css: crate::style::ua::BROWSER_CSS,
        viewport: (w, h),
        print: opts.cx.doc().media().print,
        responsive,
        scrolling: !e
            .attr("scrolling")
            .is_some_and(|v| v.eq_ignore_ascii_case("no")),
        scheme: Some(EmbeddingScheme {
            preferred_dark: st.reset_cascade.embedding_dark_scheme,
            owner_dark: st.reset_cascade.dark_color_scheme,
        }),
        fonts: &opts.cx.text_fonts().metrics.font_context(),
        parent: opts.cx.doc().values.input_context(),
    }) {
        Ok(embedded) => embedded,
        Err(failure) => {
            return Some(rejected(failure, opts));
        }
    };
    // Верхний уровень вложенного документа проходит те же ортогональные
    // поправки, что и дети контейнера.
    let kids = build_embedded(embedded, (w, h), opts, |nodes| {
        orthogonal_vertical_children(nodes, &Computed::default())
    });
    Some(
        {
            let mut frame = opts
                .cx
                .contracts
                .build
                .styled_box(e, &BoxStyle::shared(e.style.used()), &opts.cx)
                .w(px(outer_w));
            // CSS 2.2 §10.8.1 / CSS Inline 3 §A.3: a replaced iframe has no
            // baseline from its embedded document; synthesize from its own box.
            frame.style().baseline_unavailable = Some(true);
            // css-sizing-4 §frame-sizing: высота по содержимому, когда
            // вложенный документ согласился и автор высоту не задал.
            if responsive {
                frame
            } else {
                frame.h(px(outer_h))
            }
        }
        .overflow_hidden()
        .relative()
        .flex_shrink_0()
        .children(kids)
        .into_any_element(),
    )
}
