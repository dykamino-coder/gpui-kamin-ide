//! Сборка дерева узлов в элементы GPUI.
//!
//! Блочные узлы становятся `div` со своим стилем; подряд идущие инлайн-узлы
//! собираются в один абзац (`paragraph`). Списки, таблицы и картинки имеют
//! свои правила — они и описаны в доке отдельными разделами.

use crate::dom::Node;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div};
mod first_letter_descendants;
mod first_letter_scope;
pub(super) mod first_line_descendants;
mod first_line_text;

pub use crate::layout::page::names::{PageMarginDecls, PageMarginDeclsFn, first_page_name};

pub(crate) mod blocks;
pub(crate) mod child_builder;
pub(super) mod element;
pub(super) mod generic_box;
pub(crate) mod paragraph;
pub use crate::layout::options::RenderOpts;

pub(crate) use crate::layout::box_kind::{inline_level, inline_level_box};
pub(crate) use blocks::blocks;

/// Отрисовать корневые узлы документа.
///
/// Годится для короткого документа — виджета, ответа модели. Длинный документ
/// рисуйте по блокам (`render_block`): раскладка в GPUI считается заново
/// каждый кадр, поэтому стоимость кадра обязана зависеть от видимой части, а
/// не от размера документа.
pub fn render(nodes: &[Node], opts: &RenderOpts) -> Vec<AnyElement> {
    render_tree(nodes, opts, None)
}

pub(crate) fn render_tree(
    nodes: &[Node],
    opts: &RenderOpts,
    document: Option<&std::rc::Rc<Vec<Node>>>,
) -> Vec<AnyElement> {
    let viewport_opts = opts.inner(|cx| {
        cx.values.viewport = opts.viewport;
        child_builder::bind(cx);
    });
    let opts = &*viewport_opts;
    let vcx = opts.cx.vcx();
    let stable = opts.cx.contracts.document_root == Some((nodes.as_ptr() as usize, nodes.len()));
    // Document уже собрал операнды при разборе и обновляет готовность в frame_opts.
    if !stable {
        crate::values::image_values::prepare(nodes, vcx);
    }
    crate::text::metrics::set_doc_family(&opts.text.font_family, vcx);
    let root = opts.root_style();
    // Вычисленные стили элементов — до сборки коробок: семейство документа
    // (шрифтовые единицы) известно только отсюда; на неизменном документе
    // проход только сверяет входы.
    let changed = match document {
        Some(tree) => opts
            .cx
            .layout()
            .styles
            .materialize(tree, root.style_rc(), vcx),
        None => {
            crate::style::cascade::materialize::materialize_changed(nodes, root.style_rc(), vcx)
        }
    };
    if stable {
        crate::document::boxes::BoxTree::edit(&opts.cx.doc().boxes).finish(nodes, &root, changed);
    }
    // Прежние вычисленные группы отпущены: выведенные из них группы больше не нужны.
    vcx.doc.derived.release_unowned();
    // Подготовка переживает кадры только по номеру дерева документа.
    let tree = opts.cx.contracts.document_tree.filter(|_| stable);
    let prepared = opts.cx.layout().preparation.get(nodes, tree, changed);
    let opts = &*opts.inner(|cx| {
        cx.values.inert_clear = !prepared.clearance_possible;
    });
    // Переводы стилей коробок — общие в пределах этой сборки (`layout::cx::conversions`).
    let _conversions = opts.cx.layout().conversions.build();
    let _run_faces = opts.cx.layout().run_faces.build();
    // Heap stacks of the paragraphs — shared within this build (`text::inline::collect::stacks`).
    let _collect_stacks = opts.cx.layout().collect_stacks.build();
    crate::interactive::frame::frame_sanitize(&opts.cx);
    crate::paint::effects::mask::collect_mask_defs(nodes, vcx);
    // Корень документа получает ширину области просмотра: от неё цепочка
    // `BoxConstraints::avail_w` вычитает поля/рамки/отступы `html` и `body`.
    // Слои содержащих блоков — свои у каждой сборки документа.
    let opts = &*opts.inner(|cx| {
        cx.constraints
            .set_avail_w(Some(opts.viewport.0).filter(|w| *w > 0.0));
        cx.position.state = Default::default();
        if !cx.contracts.in_render {
            cx.deferred.vertical_paint = Default::default();
            cx.deferred.paint = Default::default();
        }
    });
    // Слой начального содержащего блока: внепоточные элементы без
    // позиционированного предка дописываются последними детьми документа —
    // их края решает область просмотра (§10.1 п.4).
    let icb_layer =
        crate::layout::positioned::layer_scope::LayerScope::icb(&opts.cx.position.state);
    // Шаг 8 приложения E: CSS collector принадлежит текущему paint pass,
    // парные метки сохраняют прежние layout-узлы и границы документа.
    let opts = &*opts.inner(|cx| {
        cx.deferred.tree_order = prepared.order.clone();
        cx.contracts.in_render = true;
    });
    // Строковые задания этого документа: вложенный документ уносит свои в свой
    // сборщик и возвращает счёт внешнего.
    let inline_jobs = &opts.cx.deferred.paint.inline_jobs;
    let outer_jobs = inline_jobs.get();
    let mut out = blocks(nodes, &root, opts);
    out.extend(icb_layer.finish());
    let own_jobs = inline_jobs.replace(outer_jobs).saturating_sub(outer_jobs);
    let (open, close) = crate::paint::coordinator::PaintCollect::pair_reserving(own_jobs);
    out.insert(0, open.into_any_element());
    out.push(close.into_any_element());
    crate::paint::coordinator::roots(out)
}

/// Paged rendering (css-page-3, `layout::page::paged`) with the render build
/// contract bound.
pub fn render_paged(
    nodes: &[Node],
    opts: &RenderOpts,
    geom_for: crate::layout::page::page_stack::PageGeomFn,
    margin_decls: Option<PageMarginDeclsFn>,
) -> AnyElement {
    render_paged_select(nodes, opts, geom_for, margin_decls, None)
}

/// `render_paged` showing only the sheets in `select` (zero-based).
pub fn render_paged_select(
    nodes: &[Node],
    opts: &RenderOpts,
    geom_for: crate::layout::page::page_stack::PageGeomFn,
    margin_decls: Option<PageMarginDeclsFn>,
    select: Option<Vec<usize>>,
) -> AnyElement {
    let opts = opts.inner(child_builder::bind);
    crate::layout::page::paged::render_paged_select(nodes, &opts, geom_for, margin_decls, select)
}

/// Один блок верхнего уровня — единица виртуализации.
///
/// Список GPUI спрашивает только видимые блоки, и невидимая часть документа
/// не стоит ничего: ни раскладки, ни отрисовки. Это то же ухищрение, которым
/// держится дерево файлов и чат.
pub fn render_block(nodes: &[Node], index: usize, opts: &RenderOpts) -> Option<AnyElement> {
    render_block_inner(nodes, index, opts).map(crate::hooks::paint_root)
}

fn render_block_inner(nodes: &[Node], index: usize, opts: &RenderOpts) -> Option<AnyElement> {
    let viewport_opts = opts.inner(|cx| {
        cx.values.viewport = opts.viewport;
        child_builder::bind(cx);
    });
    let opts = &*viewport_opts;
    let vcx = opts.cx.vcx();
    let node = nodes.get(index)?;
    crate::values::image_values::prepare(std::slice::from_ref(node), vcx);
    crate::interactive::frame::frame_sanitize(&opts.cx);
    crate::paint::effects::mask::collect_mask_defs(nodes, vcx);
    let root = opts.root_style();
    // Вычисленные стили блока — до сборки его коробок (как у `render`).
    crate::style::cascade::materialize::materialize(
        std::slice::from_ref(node),
        root.style_rc(),
        vcx,
    );
    // Слой ICB закрывается на блок ленты: дальше своего блока внепоточный
    // элемент всё равно не уедет, а без слоя он остался бы на месте.
    let order = crate::layout::order::TreeOrder::of(std::slice::from_ref(node));
    let opts = &*opts.inner(|cx| {
        cx.constraints
            .set_avail_w(Some(opts.viewport.0).filter(|w| *w > 0.0));
        cx.position.state = Default::default();
        cx.deferred.tree_order = order.into();
        if !cx.contracts.in_render {
            cx.deferred.vertical_paint = Default::default();
            cx.deferred.paint = Default::default();
        }
    });
    let icb_layer =
        crate::layout::positioned::layer_scope::LayerScope::icb(&opts.cx.position.state);
    let conversions = opts.cx.layout().conversions.build();
    let run_faces = opts.cx.layout().run_faces.build();
    let collect_stacks = opts.cx.layout().collect_stacks.build();
    let out = blocks(std::slice::from_ref(node), &root, opts);
    drop((conversions, run_faces, collect_stacks));
    let layer = icb_layer.finish();
    let first = out.into_iter().next()?;
    if layer.is_empty() {
        return Some(first);
    }
    // Лента отдаёт РОВНО ОДИН элемент на блок, поэтому слой уходит внутрь
    // обёртки. Содержащим блоком становится она, а не окно: в ленте окна
    // всё равно нет — блок живёт в прокрутке. Без обёртки вынесенный
    // элемент просто пропадал бы с экрана.
    Some(
        div()
            .relative()
            .child(first)
            .children(layer)
            .into_any_element(),
    )
}

#[cfg(test)]
mod tests;
