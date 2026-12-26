//! Сборка абзаца с пробами и слоями inline-окраски.

use crate::dom::Node;
use crate::layout::options::RenderOpts;
use crate::paint::decorations::text_shadows::with_text_shadow;
use crate::render::paragraph::paragraph;
use crate::style::computed::BoxStyle;
use crate::text::text_box::line_height_px;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div};

/// Разбор списка детей на блоки: инлайн-подряд склеивается в абзац.
/// Абзац с пробой бюджета строк: если строится внутри clamp-контейнера,
/// рядом с абзацем едет проба его границ и высоты строки.
/// Строчное содержимое блочного контейнера рисуется на шаге 7 приложения E
/// CSS 2.1 — после фонов и рамок ВСЕХ блоков потока своего контекста
/// наложения (шаг 4) и флоатов (шаг 5), в порядке дерева, но до
/// позиционированных (шаг 8). Обёртка раскладку не меняет: при открытом
/// собирателе краски (`crate::paint::coordinator::PaintCollect`) абзац уходит в него, иначе
/// рисуется на месте (`crate::paint::coordinator::PaintInline`).
pub(crate) fn paint_inline_step7(
    para: AnyElement,
    nodes: &[Node],
    opts: &RenderOpts,
) -> AnyElement {
    if let Some(key) = crate::layout::order::inline_layer(nodes, &opts.cx) {
        return crate::paint::stacking::paint_last(para, key);
    }
    let count = &opts.cx.deferred.paint.inline_jobs;
    count.set(count.get().saturating_add(1));
    crate::paint::coordinator::PaintInline::new(para).into_any_element()
}

pub(crate) fn paragraph_probed(
    taken: &[Node],
    inherited: &BoxStyle,
    opts: &RenderOpts,
) -> AnyElement {
    // Номер абзаца сопоставляет план с пробами независимо от порядка краски.
    let ctx = crate::text::clamp::clamp_context(&opts.cx).filter(|_| opts.cx.clamp.atom_depth == 0);
    let seq = ctx.map(|(key, _)| crate::text::clamp::clamp_next_seq(key, &opts.cx));
    let budget = match (ctx, seq) {
        (Some((key, _)), Some(s)) => match opts.cx.clamp_plan(key).and_then(|p| p.para) {
            Some((ps, k)) if ps == s => Some(k),
            _ => None,
        },
        _ => None,
    };
    let tag = ctx.zip(seq).map(|((key, _), s)| (key, s));
    let paragraph_opts = opts.inner_if(opts.cx.clamp.paragraph != tag, |cx| {
        cx.clamp.paragraph = tag;
    });
    let para = paragraph(taken, inherited, &paragraph_opts);
    let para = with_text_shadow(para, inherited, taken, opts);
    // A paragraph after the clamp point is hidden for paint once the clip
    // reveals the overflow of earlier content (css-overflow-4 §5.3).
    let para = match (ctx, seq) {
        (Some((key, false)), Some(s))
            if crate::text::clamp::hidden_after_point(key, s, &opts.cx) =>
        {
            let mut hidden = div().w_full().child(para);
            hidden.style().visibility = Some(gpui::Visibility::Hidden);
            hidden.into_any_element()
        }
        _ => para,
    };
    if let Some((_, skip)) = ctx {
        div()
            .relative()
            .child(para)
            .children(opts.cx.clamp_measure().map(|(_, measure)| {
                crate::text::clamp::clamp_probe(
                    measure,
                    line_height_px(inherited, opts),
                    skip,
                    false,
                    0.0,
                    crate::text::clamp::BoxEnds::default(),
                    seq,
                    budget,
                    None,
                    0.0,
                    (false, false),
                )
            }))
            .into_any_element()
    } else {
        para
    }
}
