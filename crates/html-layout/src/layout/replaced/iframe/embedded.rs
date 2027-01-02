//! Сборка вложенного дерева и явный fallback отказавшего документа.

use crate::layout::options::RenderOpts;
use gpui::{AnyElement, IntoElement, ParentElement};

pub(crate) fn rejected(
    failure: crate::dom::outcome::DocumentFailure,
    opts: &RenderOpts,
) -> AnyElement {
    if opts.cx.doc().values.embedded_failure.get().is_none() {
        opts.cx.doc().values.embedded_failure.set(Some(failure));
    }
    opts.cx.doc().values.record_diagnostic((&failure).into());
    gpui::div().child(failure.to_string()).into_any_element()
}

/// Сборка вложенного документа (рамка, SVG с `<foreignObject>`) в ЕГО
/// области: `prepare` правит верхний уровень, дерево собирается с его
/// областью просмотра и солью, глубина вложенности растёт на время сборки,
/// элементы уходят под `Scoped` — его фазы GPUI тоже в его области.
pub(crate) fn build_embedded(
    embedded: crate::layout::build_contracts::Embedded,
    viewport: (f32, f32),
    opts: &RenderOpts,
    prepare: impl FnOnce(Vec<crate::dom::Node>) -> Vec<crate::dom::Node>,
) -> Vec<AnyElement> {
    let nodes = prepare(embedded.nodes);
    let mut sub = opts.clone();
    sub.viewport = viewport;
    sub.cx.position.state = Default::default();
    sub.cx.deferred.context = Default::default();
    sub.cx.contracts.frame_depth += 1;
    // Node ids and image revisions are local to a document. The parent's
    // layout store cannot certify records built from the embedded inputs.
    sub.cx.contracts.reuse = None;
    sub.cx.clamp.input = None;
    sub.cx.values.doc = crate::layout::cx::BuildDoc::of(embedded.state.clone());
    // Свой слой ICB на вложенный документ: его абсолюты без позиционированного
    // предка держатся ЕГО начального содержащего блока — области просмотра
    // рамки, а не внешней страницы (HTML §4.8.5 «nested browsing context»;
    // `abs-pos-non-replaced-icb-*`: коробка с `right: 80%` улетала в левый
    // верхний угол внешнего документа).
    let icb_layer = crate::layout::positioned::layer_scope::LayerScope::icb(&sub.cx.position.state);
    // Вычисленные стили вложенного документа — от его корня.
    crate::style::cascade::materialize::materialize(
        &nodes,
        sub.root_style().style_rc(),
        sub.cx.vcx(),
    );
    sub.cx.deferred.tree_order = crate::layout::order::TreeOrder::of(&nodes).into();
    let mut kids = sub
        .cx
        .contracts
        .build
        .blocks(&nodes, &sub.root_style(), &sub);
    kids.extend(icb_layer.finish());
    // Subscribe after synchronous setup. Initial requests are inputs of
    // this child, even when a layout probe is what first builds it.
    opts.cx
        .doc()
        .values
        .observe_child(embedded.state.values.clone());
    if let Some(limit) = embedded.state.values.traversal_limit() {
        kids.insert(0, gpui::div().child(limit.to_string()).into_any_element());
    }
    // The nested document is a root stacking context of its own: its places
    // are compared with each other only.
    let (open, close) = crate::paint::coordinator::PaintCollect::pair();
    let kids = (kids.into_iter()).map(|k| crate::document::state::Scoped::wrap(&embedded.state, k));
    std::iter::once(open.into_any_element())
        .chain(kids)
        .chain([close.into_any_element()])
        .collect()
}
