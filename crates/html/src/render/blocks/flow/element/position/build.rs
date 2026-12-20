//! Построение коробки OOF без передачи её внешнему слою.

use crate::animation::animation_live::animated;
use crate::interactive::sticky::sticky_wrap;
use crate::layout::options::RenderOpts;
use crate::layout::positioned::predicates::edge_set;
use crate::layout::writing_mode::vertical_hug;
use crate::render::blocks::flow::leaf::{self, Leaf};
use crate::render::blocks::inset_holder_box;
use crate::style::computed::{BoxStyle, Display};
use crate::style::values::value::Len;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div};

pub(super) async fn build(
    stk: &mut reblessive::Stk,
    e: &crate::dom::Element,
    inherited: &BoxStyle,
    opts: &RenderOpts,
    frame: &crate::interactive::sticky::element::StickyCell,
    layer_ok: bool,
    root_box: Option<crate::paint::background::RootMeasurement>,
) -> AnyElement {
    let built_frame = opts.cx.frame();
    let kw_len = |l: Option<Len>| {
        matches!(
            l,
            Some(Len::MinContent) | Some(Len::MaxContent) | Some(Len::FitContent)
        )
    };
    let positioned_out = matches!(
        e.style.used().reset_positioned.position,
        Some(crate::style::computed::Position::Absolute)
            | Some(crate::style::computed::Position::Fixed)
    );
    // Предел ключевым словом содержимого при АВТОМАТИЧЕСКОМ размере —
    // тот же держатель: css-sizing-3 §fit-content в блочной оси даёт
    // высоту содержимого, и used = min(растяжение краями, содержимое)
    // (`position-absolute-fit-content`: `top: 0; bottom: 0;
    // max-height: fit-content` — 100, а не 200). `paint/apply/` такой
    // предел умеет только при `height` в точках и иначе пропускает.
    // Содержимое выше растяжения держатель не зажмёт — приближение.
    let auto_len = |l: Option<Len>| matches!(l, None | Some(Len::Auto));
    let holder_axis = if positioned_out
        && e.style.used().inh.writing.writing_mode.is_none()
        && auto_len(e.style.used().reset_box_layout.height)
        && kw_len(e.style.used().reset_box_layout.max_height)
        && edge_set(e.style.used().reset_positioned.inset.top)
        && edge_set(e.style.used().reset_positioned.inset.bottom)
    {
        Some(true)
    } else if positioned_out
        // Письмо коробки держателю не мешает: размеры
        // ортогонального узла ложатся по СВОЕМУ письму, и у
        // `vertical-rl` `block-size: min-content` — физическая ширина
        // (css-writing-modes-4, Abstract-Physical Mapping). Гейт
        // `vertical.is_none()` ставился, пока размеры
        // транспонировались; без держателя ширина тянулась краями
        // `left/right` во всё окно (`div-{min,max,fit}-content-
        // orthogonal-*`: 13.5 %). Ветка высоты выше гейт сохраняет: в
        // вертикальном письме это строчная ось, её пары не разбирались.
        && auto_len(e.style.used().reset_box_layout.width) && kw_len(e.style.used().reset_box_layout.max_width)
        && edge_set(e.style.used().reset_positioned.inset.left)
        && edge_set(e.style.used().reset_positioned.inset.right)
    {
        Some(false)
    } else {
        None
    };
    // Липкая коробка сдвигает своё поддерево на подготовке: щупы внутри
    // вычитают сдвиг (`ShiftLink`), поэтому звено заводится ДО сборки.
    let sticky_link = (e.style.used().reset_positioned.position
        == Some(crate::style::computed::Position::Sticky))
    .then(|| crate::interactive::scroll_extent::ShiftLink::inside(opts.cx.scroll.sticky.as_ref()));
    let sticky_opts = sticky_link
        .as_ref()
        .map(|link| opts.inner(|cx| cx.scroll.sticky = Some(link.clone())));
    let opts = sticky_opts.as_deref().unwrap_or(opts);
    let built = if let Some(block_axis) = holder_axis {
        inset_holder_box(e, block_axis, inherited, opts, &kw_len)
    } else {
        // A leaf text block is built in one pass (`flow::leaf`); the rest go
        // the common way, with the leaf's merged style if it is already computed.
        let inner = match leaf::try_build(e, inherited, opts) {
            None => animated(stk, e, inherited, opts).await,
            Some(Leaf::Built(el)) => el,
            Some(Leaf::Generic(merged)) => leaf::generic(stk, e, merged, inherited, opts).await,
        };
        crate::paint::effects::grouped::block_group(inner, e, inherited, built_frame)
    };
    let built = match root_box {
        Some(area)
            if e.style.used().reset_context.root_box
                && e.style.used().canvas_background.is_some() =>
        {
            crate::paint::background::record_root_box(
                built,
                area,
                &e.style.used(),
                opts.base_size(),
                opts.cx.vcx(),
            )
        }
        _ => built,
    };
    let built = vertical_hug(built, e, inherited);
    let built = sticky_wrap(
        built,
        e.node_id,
        &e.style.used(),
        frame,
        layer_ok,
        sticky_link,
    );
    // Таблица сжимается по содержимому (§17.5.2.2), и выражено это у
    // нас гибким рядом. В контейнере с БЛОЧНОЙ раскладкой гибкого
    // ряда нет, `align_self` мёртв, и таблица растягивалась на всю
    // ширину родителя — видно на `<span style="display:block">` с
    // табличными детьми.
    let table_child = e.tag == "table"
        || matches!(
            e.style.used().reset_box_layout.display,
            Some(Display::Table) | Some(Display::InlineTable)
        );
    let block_parent = matches!(
        inherited.reset_box_layout.display,
        Some(Display::Block) | Some(Display::ListItem) | Some(Display::TableCell)
    );
    if table_child && block_parent && e.style.used().reset_box_layout.width.is_none() {
        div().flex().flex_row().child(built).into_any_element()
    } else {
        built
    }
}
