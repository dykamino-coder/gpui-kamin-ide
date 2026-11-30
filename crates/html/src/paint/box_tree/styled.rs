//! Коробка элемента: базовый стиль div, обрезка и покраска фона за вычетом области.

mod clipping;
use crate::style::computed::BoxStyle;
use clipping::shows_inside;

mod clamp;
use crate::dom::Element;
use crate::dom::whitespace::is_blank;
use crate::layout::block::margin_height;
use crate::layout::block::sizing::BoxDimensions;
use crate::layout::positioned::absolute_overflow;
use crate::layout::writing_mode::native_intrinsic;
use crate::paint::apply::conversion::converted_div;
use crate::paint::decorations::decorations;
use gpui::{ParentElement, Styled};

/// The element's base style plus what `gpui::Style` lacks: outlines, backdrop
/// blurs, borders with sides of different colours. `cx`: the layout context of
/// the place the box is built in (`LayoutCx`).
pub(crate) fn styled_div(e: &Element, cx: &crate::layout::cx::LayoutCx) -> gpui::Div {
    styled_div_with(e, &BoxStyle::shared(e.style.used()), cx)
}

mod owner;
pub(crate) use owner::{Own, Refusal};

mod probes;
pub(crate) use probes::{requested_group_paint, requested_painter};

/// The decorations of `e` as painters without layout (`decoration_painters`),
/// for a box with no content painted again as the whole content of its
/// composition group (`document::retained::box_repaint`): its own paint and
/// these are all it paints there. `None` for a box with content, one whose
/// painter is not its own (`owner::painter`), one painted per fragment, or a
/// decoration only layout places.
pub(crate) fn group_painters(
    e: &Element,
    cx: &crate::layout::cx::LayoutCx,
) -> Option<crate::paint::decorations::Painters> {
    let style = BoxStyle::shared(e.style.used());
    let empty = !e.children.iter().any(|n| !is_blank(n));
    if !empty
        || cx.position.geometry_record.is_some()
        || owner::painter(e, &style, true, || false) != Own::Plain
    {
        return None;
    }
    crate::paint::decorations::decoration_painters(&style, empty, cx.frame(), Some(cx))
}

pub(crate) fn styled_div_with(
    e: &Element,
    style: &BoxStyle,
    cx: &crate::layout::cx::LayoutCx,
) -> gpui::Div {
    styled_div_with_dimensions(e, style, cx, None)
}

pub(crate) fn styled_div_with_dimensions(
    e: &Element,
    style: &BoxStyle,
    cx: &crate::layout::cx::LayoutCx,
    dimensions: Option<BoxDimensions>,
) -> gpui::Div {
    built_div(e, style, cx, dimensions, true)
}

/// The `Div` of `styled_div` without its children (probes, decorations):
/// what its own painter (`Style::paint_box`) reads, for a box that records
/// its own commands again (`document::retained::box_repaint`). Children only
/// add elements; none changes the style of the box.
pub(crate) fn own_paint_div(e: &Element, cx: &crate::layout::cx::LayoutCx) -> gpui::Div {
    built_div(e, &BoxStyle::shared(e.style.used()), cx, None, false)
}

fn built_div(
    e: &Element,
    style: &BoxStyle,
    cx: &crate::layout::cx::LayoutCx,
    dimensions: Option<BoxDimensions>,
    children: bool,
) -> gpui::Div {
    let (frame, vcx) = (cx.frame(), cx.vcx());
    // Скрытая коробка с видимым потомком не прячется целиком: раскладка та
    // же, гаснет только СВОЯ краска — иначе ранний возврат из отрисовки
    // уносит и потомка (`visufx/visibility-005`).
    let bare;
    // Скрытая коробка с `filter: url()`: исходная картинка прозрачна, но
    // примитивы без источника (`feFlood`) свой выход дают — фильтр остаётся
    // (`visibility-hidden-element-with-filter-001`: зелёная заливка видна).
    let c = if style.inh.ui.hidden == Some(true)
        && (shows_inside(&e.children) || style.reset_effects.filter_ref.is_some())
    {
        bare = style.without_own_decorations();
        &bare
    } else {
        style
    };
    // Коробка под слоем `filter: url(#id)` (`paint::effects::filter::FilterLayer`, только
    // пустая — `dom::filter_ref_only_empty`) несёт свой фон ВНУТРИ SVG:
    // результат фильтра ЗАМЕНЯЕТ картинку элемента, вне области фильтра —
    // прозрачно (filter-effects-1 §filter region). Фон самой коробки под
    // слоем проступал там, куда фильтр краски не кладёт
    // (`empty-element-with-filter`, `filter-region-calc-001`).
    // Под преобразованием (своим или предка) фон остаётся: растр слоя
    // считается по масштабу окна, а не преобразования, и под `scale(10)`
    // его край расплывается на десяток точек — чёткий фон коробки под ним
    // держит край (`filter-scale-001`, `filter-scaling-001`).
    let unfilled;
    let paint = if c.background_paint.paints()
        && c.paint_background().color.is_some()
        && !c.tree.transform_ancestor
        && c.reset_transforms.transform.is_none()
        && c.reset_effects
            .filter_ref
            .as_deref()
            .is_some_and(|id| vcx.doc.masks.markup(&format!("filter:{id}")).is_some())
        && !e.children.iter().any(|n| !is_blank(n))
    {
        unfilled = c.without_background_color();
        &unfilled
    } else {
        c
    };
    let auto_height = margin_height::used_style(e, paint);
    let paint = auto_height.as_ref().unwrap_or(paint);
    let dimensions = dimensions.unwrap_or_else(|| BoxDimensions::for_element(e, paint));
    let memo = cx.layout().conversions.active();
    let mut d = converted_div(paint, dimensions, vcx, memo);
    // The element's own kind and flow, not its container's mark, decide
    // whether a block container stretches its automatic inline size
    // (`box_kind::keeps_inline_size`).
    if crate::layout::box_kind::keeps_inline_size(e, style) {
        d.style().fit_content_inline = Some(true);
    }
    if native_intrinsic::eligible(e) {
        d.style().sizing_keywords =
            Some(crate::paint::apply::intrinsic_size::keywords_with_dimensions(c, &dimensions));
    }
    d = super::scroll::attach(d, e, c, cx);
    // The box under the pointer: it records a hit entry naming its element
    // as it paints, and the host gives the element the query finds the user
    // action states and its cursor (`host::pointer`). A box with
    // `pointer-events: none` or `visibility: hidden` is no target (css-ui-4
    // §5.2, CSS 2.1 §11.2): the pointer goes to the box behind it. The
    // entry names the DOM node the box paints for (a fragment's node; none
    // for a strut), not its layout label.
    let source = e.source_key();
    if source != 0 && c.inh.ui.pointer_events_none != Some(true) && c.inh.ui.hidden != Some(true) {
        let cursor = c
            .inh
            .ui
            .cursor
            .as_deref()
            .and_then(crate::interactive::hitbox::css_cursor);
        d = d.hit_key(source, cursor);
        if e.tag == "html" {
            d = d.hit_root();
        }
    }
    if !children {
        let d = clamp::apply(d, e, c, cx);
        return d.paint_owner(u32::try_from(e.node_id).unwrap_or(0));
    }
    // Only a scroll-snap area reads its box at prepaint: the scrollport's
    // range comes from layout (scroll_extent::Frame::settle).
    if let Some(probe) =
        crate::interactive::scroll_extent::probe(cx.scroll.frame.as_ref(), e.node_id, c)
    {
        d = d.child(probe);
    }
    // A subtree far from the window is neither prepainted nor painted; its
    // layout overflow stands for it in the scrollport (`layout::far_cull`).
    if let Some(owner) = crate::layout::far_cull::owner(e, cx) {
        d = d.cull_far(owner);
    }
    // Проба якоря (css-anchor-position-1 §anchor-name) и содержащего блока
    // (§position-area): канвас во всю коробку пишет её рамку в реестр кадра
    // на подготовке — позже по дереву её прочтёт `anchor::AnchorPlace`
    // позиционированной коробки. Ставится здесь, потому что через
    // `styled_div_with` проходят и блоки, и атомы строки (`inline-block` из
    // `anchor-position-005`), и держатели. Подавление собственной краски
    // сохраняет исходный `visibility: hidden` якоря
    // (§position-visibility: anchor-visible, «anchor box is invisible»).
    if let Some(probe) = crate::layout::positioned::anchor::probe_for(
        e,
        c,
        style.inh.ui.hidden == Some(true),
        cx.layout(),
    ) {
        d = d.child(probe);
    }
    if let Some(probe) = absolute_overflow::probe(c, &cx.position.state, vcx, *cx.contracts.build) {
        d = d.child(probe);
    }
    let mut d = clamp::apply(d, e, c, cx);
    let empty = !e.children.iter().any(|n| !is_blank(n));
    // Корень документа — сам корень подложки (filter-effects-2
    // §BackdropRoot): под ним фильтровать нечего, а холст с фоном корня лежит
    // СОСЕДОМ коробки и попал бы в копию кадра (`backdrop-filter-root-element`).
    let rootless;
    let c = if e.tag == "html" && c.reset_effects.backdrop_color.is_some() {
        rootless = {
            let mut rootless = c.clone();
            rootless.reset_effects.backdrop_color = None;
            rootless
        };
        &rootless
    } else {
        c
    };
    let mut decorated = false;
    if cx.position.geometry_record.is_some() {
        d = d.paint_box_with(crate::paint::coordinator::segments::box_painter(
            c.self_node,
        ));
        d = d.child(crate::paint::decorations::fragment_layer(c, empty, cx));
    } else if c.reset_fragmentation.bdb_clone {
        // Фрагменты clone рисуют свои украшения сами (`decorations::clone_hidden`).
        use crate::paint::decorations::clone_hidden;
        d = d.paint_box_with(clone_hidden::box_painter(e.node_id));
        for extra in decorations(c, empty, frame, Some(cx)) {
            d = d.child(clone_hidden::layer(e.node_id, extra));
        }
    } else {
        let extras = decorations(c, empty, frame, Some(cx));
        decorated = !extras.is_empty();
        for extra in extras {
            d = d.child(extra);
        }
    }
    // The box's own fill binds to its number in the document's scene layer
    // (`document::revision::layer_write`).
    let id = u32::try_from(e.node_id).unwrap_or(0);
    let d = match owner::painter(e, style, true, || decorated) {
        Own::Plain => d.paint_owner(id),
        Own::Not(Refusal::Decoration) => match crate::paint::decorations::outset(c) {
            Some(outset) => d.decorated_paint_owner(id, gpui::px(outset)),
            None => d.partial_paint_owner(id),
        },
        _ => d.partial_paint_owner(id),
    };
    super::container_units::observe(d, e, style)
}
