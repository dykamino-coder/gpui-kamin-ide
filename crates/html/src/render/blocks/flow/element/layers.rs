//! Этап обработки позиционирования и слоя блочного ребёнка.

use crate::layout::options::RenderOpts;
use crate::layout::positioned::static_position::at_static_position;
use crate::paint::box_tree::content_wrapper;
use crate::paint::coordinator::PaintKey;
use crate::paint::stacking::{paint_last, stacking_context, window_box};
use crate::render::blocks::positioned::static_position_layer;
use crate::style::computed::BoxStyle;
use crate::style::values::value::{Len, px_lossy_zero};
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div, px};

#[allow(clippy::too_many_arguments)]
pub(crate) fn finish_element(
    e: &crate::dom::Element,
    y_set: bool,
    x_set: bool,
    inherited: &BoxStyle,
    ordered_context: bool,
    built: AnyElement,
    under_tf: bool,
    key: Option<PaintKey>,
    out: &mut Vec<AnyElement>,
    hoist_margins: bool,
    placement: (Option<gpui::GridLocation>, Option<gpui::GridLineNames>),
    record_root: bool,
    opts: &RenderOpts,
) {
    let vcx = opts.cx.vcx();
    let below_cb_axis = e.style.used().reset_positioned.position
        == Some(crate::style::computed::Position::Absolute)
        && e.style
            .used()
            .reset_positioned
            .z_index
            .is_some_and(|z| z < 0)
        && y_set
        && !x_set
        && !e.inline
        && !inherited.wm().rtl()
        && !inherited.wm().vertical()
        && !e.style.cascaded().wm().vertical()
        && matches!(
            inherited.reset_positioned.position,
            Some(crate::style::computed::Position::Relative)
                | Some(crate::style::computed::Position::Absolute)
        )
        && crate::text::inline::establishes_cb(inherited)
        && !inherited.cb_ancestor
        && !stacking_context(inherited)
        && !ordered_context;
    let below_free_axis = e.style.used().reset_positioned.position
        == Some(crate::style::computed::Position::Absolute)
        && e.style
            .used()
            .reset_positioned
            .z_index
            .is_some_and(|z| z < 0)
        && !(x_set && y_set)
        && !below_cb_axis;
    // Не уводить в верхний слой ВСЯКУЮ абсолютную коробку с одной
    // свободной осью (§9.9 шаг 8) по симметрии с `below_free_axis`:
    // распорка держит место свободной оси только там, где элемент и так
    // вне строки, а в абзаце она рвёт строку (вся семья
    // `vertical-align-0NN`, `floats-wrap-bfc-outside-001`). Вернуться
    // можно только с настоящей статической позицией внутри строки.
    if !ordered_context && (at_static_position(&e.style.used()) || below_free_axis) {
        static_position_layer(e, inherited, built, under_tf, key, out, &opts.cx);
        return;
    }
    let _ = hoist_margins;
    // Замещаемому дорожка по содержимому не нужна: его размер по
    // ключевому слову — природный, считается в `image_with`.
    let built = window_box(built, &e.style.used(), under_tf);
    let mut done = content_wrapper::for_element(built, e, inherited, placement, vcx);
    // Тело под корнем-донором фона холста при `vertical-rl`: записать
    // левый край коробки корня для отрисовки холста (см. `canvas_paint`).
    // Корень по содержимому = margin-box тела плюс рамка и отбивка
    // корня слева.
    if record_root {
        let side = px_lossy_zero;
        let root_b = inherited.borders();
        let offset = side(e.style.used().reset_box_layout.margin.left)
            + side(inherited.reset_box_layout.padding.left)
            + side(root_b.left);
        done = crate::text::vertical::record_root_left(done, offset, opts.cx.layout());
    }
    // Корень vertical-rl прижат к ПРАВОМУ краю окна (§8.2 principal
    // flow): свой анкор-ряд вокруг ОДНОГО узла — соседей не трогает.
    // Корню с фоном-картинкой не ставится (гасил canvas-слой).
    // Прижим — свойство ГЛАВНОГО потока, а он на документ один. Если
    // обособление на `html` или на `body` погасило распространение
    // письма тела в область просмотра (css-contain-2
    // §containment-types), главным потоком тело не стало: оно
    // остаётся обычным блоком в потоке горизонтального корня и к
    // правому краю окна не жмётся
    // (contain-body-w-m-001..004, contain-html-w-m-001..004).
    if matches!(e.tag.as_str(), "html" | "body")
        && e.style.cascaded().wm().block_rl()
        && !e.style.used().reset_context.wm_contained
    {
        if !e.style.used().background_paint.paints()
            || e.style.used().reset_background.bg_image.is_none()
        {
            done = div()
                .w_full()
                .flex()
                .justify_end()
                .child(done)
                .into_any_element();
        } else if let Some(Len::Px(w)) = e.style.used().reset_box_layout.width {
            // Корню с фоном-картинкой флекс-обёртка гасила слой
            // краски — прижим вправо считается сдвигом по известной
            // ширине (background-size-document-root-vrl-*).
            let shift = (opts.viewport.0 - w).max(0.0);
            if shift > 0.0 {
                done = div().ml(px(shift)).child(done).into_any_element();
            }
        }
    }
    if let Some(key) = key {
        // A root-flow child the flow records for replay takes its step-8
        // wrapper outside the recorder (`reuse::FlowCx::record`).
        if !crate::layout::cx::deferred::hold_paint_last(
            &opts.cx.deferred.paint,
            e.node_id,
            key,
            out.len(),
        ) {
            done = paint_last(done, key);
        }
    }
    out.push(done);
}
