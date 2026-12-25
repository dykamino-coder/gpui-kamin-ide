//! Украшения коробки: тени, рамки по форме, слои градиентов.

use crate::layout::cx::FrameCx;
use crate::style::computed::BoxStyle;
mod border_sides;
mod borders;
pub(crate) use kamin_layout::paint::decorations::clone_hidden;
mod fragments;
pub(super) use borders::box_borders;
pub(super) use borders::coloured_borders;
pub(crate) use fragments::layer as fragment_layer;

use crate::hooks::{IntoHooked, PaintOnly};
use crate::paint::background::exact_layer::ExactLayer;
use crate::paint::decorations::backdrop::backdrop_matrix;
use crate::paint::decorations::border_shape::border_shape_layer;
use crate::paint::decorations::gradient_stripes::gradient_stripes;
use crate::paint::decorations::shadows::{inset_shadows, outer_shadows};
use gpui::AnyElement;

mod backdrop;
mod background_free;
pub(crate) use background_free::background_free;
mod border_shape;
mod gradient_stripes;
mod outline;
mod outset;
pub(crate) use outset::outset;
pub(crate) mod outline_phase;
pub(crate) mod rect_minus;
mod shadows;
pub(crate) mod shaped_outset;
pub(crate) mod shaped_ring;
pub(crate) mod text_shadows;

/// Слои, которые в GPUI выражаются только отдельным элементом.
///
/// Все — абсолютные и вне потока, поэтому на раскладку не влияют и могут
/// идти первыми детьми.
pub(crate) fn decorations(
    c: &BoxStyle,
    empty: bool,
    frame: FrameCx<'_>,
    cx: Option<&crate::layout::cx::LayoutCx>,
) -> Vec<AnyElement> {
    let mut out = Elements(vec![]);
    if crate::paint::effects::corner_clip::insets(c, frame.values).is_none() {
        emit(c, empty, frame, cx, &mut out);
    }
    out.0
}

pub(crate) use painters::{Painters, decoration_painters};
mod painters;

/// Where the decorations of a box go: a layer that paints from its box alone
/// (`ExactLayer`), or any other element.
trait Out {
    fn exact(&mut self, layer: ExactLayer);
    fn elements(&mut self) -> &mut Vec<AnyElement>;
}

/// Every decoration as an element (decorations).
struct Elements(Vec<AnyElement>);

impl Out for Elements {
    fn exact(&mut self, layer: ExactLayer) {
        self.0.push(layer.hooked());
    }

    fn elements(&mut self) -> &mut Vec<AnyElement> {
        &mut self.0
    }
}

/// The decorations of `decorations`, in paint order, into `out`.
fn emit(
    c: &BoxStyle,
    empty: bool,
    frame: FrameCx<'_>,
    cx: Option<&crate::layout::cx::LayoutCx>,
    out: &mut impl Out,
) {
    let vcx = frame.values;
    outer_shadows(c, out.elements(), frame);
    if let Some(layer) = crate::paint::background::single_corner::exact(c) {
        out.exact(layer);
    }

    // `filter: url(#id)` на HTML-элементе (filter-effects-1 §filter
    // region): дешёвый путь для коробки без содержимого — SVG с `<rect>`
    // цвета фона и этим фильтром растрируется resvg и ложится слоем поверх
    // коробки; область — по умолчанию −10 %/120 % от border-box, поэтому
    // холст вдвое шире, а слой сдвинут на половину коробки. Фильтр над
    // готовым буфером группы — отдельная задача.
    // Только у коробки БЕЗ содержимого: над содержимым слой лёг бы поверх
    // детей (filter-region-transformed-composited-child-001).
    if empty
        && let Some(id) = c.reset_effects.filter_ref.as_deref()
        && let Some(def) = vcx.doc.masks.markup(&format!("filter:{id}"))
    {
        let fill = match c
            .paint_background()
            .color
            .filter(|_| c.background_paint.paints())
        {
            Some(col) if col.a > 0.0 => format!(
                "rgba({},{},{},{})",
                (col.r * 255.0).round(),
                (col.g * 255.0).round(),
                (col.b * 255.0).round(),
                col.a
            ),
            _ => "none".to_string(),
        };
        out.elements().push(
            PaintOnly(crate::paint::effects::filter::FilterLayer {
                def,
                id: id.to_string(),
                fill,
                values: vcx.keep(),
            })
            .hooked(),
        );
    }
    // Filter Effects 2 §backdrop-filter (Overview.bs:61-66): the filtered
    // backdrop is drawn first and the element's background, borders and
    // content on top of it; borders after it stay unfiltered
    // (`backdrop-filter-with-background-clip-padding-box`).
    backdrop_matrix(c, out.elements(), vcx);
    if !c.paints_decorations() {
        return;
    }
    if !(empty
        && !c.tree.transform_ancestor
        && c.reset_transforms.transform.is_none()
        && c.reset_effects
            .filter_ref
            .as_deref()
            .is_some_and(|id| vcx.doc.masks.markup(&format!("filter:{id}")).is_some()))
        && let Some(layer) = crate::paint::background::color_layer(c, vcx)
    {
        out.elements().push(layer);
    }

    // Фоновая картинка идёт первой: она поверх цвета фона и под всем
    // остальным — тот же порядок, что в браузере.
    // Несколько слоёв (css-backgrounds-3 §2.1): плитки каждого слоя своей
    // механикой, снизу вверх — первый в списке рисуется последним, поверх.
    if c.background_paint.paints() {
        let bg = c.paint_background();
        if let Some(layers) = &bg.layers {
            for layer in layers.iter().rev() {
                if let Some(layer) = crate::paint::background::exact(layer, c, vcx) {
                    out.exact(layer);
                }
            }
        } else {
            let mut layer = bg.top.clone();
            if layer.image.is_none() && bg.gradient_as_tile() {
                layer.image = bg.gradient_image.clone();
            }
            if let Some(layer) = crate::paint::background::exact(&layer, c, vcx) {
                out.exact(layer);
            }
        }
    }

    inset_shadows(c, out.elements(), frame);

    // Рамка ПОВЕРХ слоя картинки (css-backgrounds-3 §3.7, прим.: «The
    // background is always drawn behind the border»; CSS 2.2 Прил. E; Blink
    // `PaintFillLayers` → `PaintBorder`). Квад рисует рамку ДО детей, а слой
    // плиток — ребёнок, и полупрозрачная/пунктирная рамка оказывалась ПОД
    // картинкой (`origin-border-box` 6.15, `css3-background-origin-*` 0.83).
    // Квад цвета не получает (`apply::apply_paint`); слой повторяет толщины,
    // стиль и скругление рамки и вынесен на толщину сторон — абсолютный
    // ребёнок отсчитывается от padding-box (как полосы сторон ниже).
    let out = out.elements();
    let start = out.len();
    box_borders(c, out, vcx);

    border_shape_layer(c, out, vcx);

    // Рамка-картинка рисуется ПОВЕРХ фона и заменяет обычную рамку.
    if let Some(layer) = crate::paint::border_image::layer(c, vcx) {
        out.push(layer);
    }
    stationary(c, out, start, cx);

    if c.background_paint.paints() {
        gradient_stripes(c, out);
    }

    out.extend(outline::decorations(c, frame));

    // Разные цвета сторон рамки: у GPUI цвет рамки один на элемент, поэтому
    // несовпадающие стороны дорисовываются полосами поверх.
    let start = out.len();
    coloured_borders(c, out, vcx);
    stationary(c, out, start, cx);
}

fn stationary(
    c: &BoxStyle,
    out: &mut Vec<AnyElement>,
    start: usize,
    cx: Option<&crate::layout::cx::LayoutCx>,
) {
    let layers = out.split_off(start);
    out.extend(layers.into_iter().map(|el| {
        crate::interactive::scroll_target::stationary(
            cx.and_then(|cx| cx.scroll.frame.as_ref()),
            cx.and_then(|cx| cx.scroll.target.as_deref()),
            c.self_node,
            el,
        )
    }));
}
