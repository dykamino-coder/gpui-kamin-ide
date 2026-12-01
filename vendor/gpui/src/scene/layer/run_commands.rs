//! Сбалансированные слои глифов внутри одного host-прогона строки.
//! Их прямоугольники участвуют в дереве порядка как при свежей краске;
//! примитивы внутри берут порядок своего внутреннего слоя.

use super::boxes::ink_of;
use super::order::plain_kind;
use crate::scene::PaintOperation;
use crate::{Bounds, ScaledPixels};

pub(super) fn plain_run(ops: &[PaintOperation], layered: bool) -> bool {
    let mut depth = 0usize;
    for op in ops {
        match op {
            PaintOperation::Primitive(p) if plain_kind(p).is_some() => {}
            PaintOperation::StartLayer(..) if layered => depth += 1,
            PaintOperation::EndLayer if depth > 0 => depth -= 1,
            _ => return false,
        }
    }
    depth == 0
}

/// Прямоугольники дерева и индекс порядка каждой команды; закрытие слоя
/// не имеет порядка. Вложенный слой вставляет свой прямоугольник в дерево.
pub(super) fn run_rects(ops: &[PaintOperation]) -> Option<(Vec<Bounds<ScaledPixels>>, Vec<usize>)> {
    let mut rects = Vec::new();
    let mut orders = Vec::with_capacity(ops.len());
    let mut stack = Vec::new();
    for op in ops {
        let at = match op {
            PaintOperation::StartLayer(bounds, _) => {
                let at = rects.len();
                rects.push(*bounds);
                stack.push(at);
                at
            }
            PaintOperation::EndLayer => {
                stack.pop()?;
                usize::MAX
            }
            PaintOperation::Primitive(p) => {
                if let Some(&at) = stack.last() {
                    at
                } else {
                    let at = rects.len();
                    rects.push(ink_of(p));
                    at
                }
            }
            _ => return None,
        };
        orders.push(at);
    }
    stack.is_empty().then_some((rects, orders))
}

pub(super) fn run_ink(ops: &[PaintOperation]) -> Option<Bounds<ScaledPixels>> {
    ops.iter()
        .filter_map(|op| match op {
            PaintOperation::Primitive(p) => Some(ink_of(p)),
            _ => None,
        })
        .reduce(|a, b| a.union(&b))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::layer::order_tests::{drawn, env, quad, rect};
    use crate::scene::layer::{RunPainter, SceneLayer};
    use crate::{Scene, hsla};

    fn body(scene: &mut Scene, decorated: bool) {
        if decorated {
            scene.insert_primitive(quad(rect(8., 8., 35., 1.), hsla(0., 1., 0.5, 1.)));
        }
        scene.push_layer(rect(10., 10., 30., 20.));
        scene.insert_primitive(quad(rect(12., 12., 25., 15.), hsla(0.5, 1., 0.5, 1.)));
        scene.push_layer(rect(18., 12., 5., 15.));
        scene.insert_primitive(quad(rect(18., 12., 5., 15.), hsla(0.7, 1., 0.5, 1.)));
        scene.pop_layer();
        scene.pop_layer();
        if decorated {
            scene.insert_primitive(quad(rect(8., 20., 35., 1.), hsla(0., 1., 0.5, 1.)));
        }
    }

    fn page(decorated: bool) -> SceneLayer {
        let mut scene = Scene::default();
        scene.insert_primitive(quad(rect(0., 0., 100., 100.), hsla(0., 0., 1., 1.)));
        let mut state = env();
        state.painter = RunPainter::Host([0; 6]);
        assert!(scene.open_box(1, rect(0., 0., 50., 50.), state));
        body(&mut scene, decorated);
        let run = scene.close_box().unwrap();
        scene.insert_primitive(quad(rect(30., 18., 20., 15.), hsla(0.2, 1., 0.5, 1.)));
        SceneLayer::finish(scene, Vec::new(), vec![run])
    }

    #[test]
    fn a_line_with_nested_glyph_layers_replays_like_a_fresh_paint() {
        let mut layer = page(false);
        assert!(layer.boxes[0].replaceable);
        for decorated in [true, false, true] {
            let mut scratch = Scene::default();
            body(&mut scratch, decorated);
            let plan = layer.check_box(0, &scratch).unwrap();
            layer.replace_box(0, scratch, Vec::new(), plan);
            assert_eq!(drawn(&mut layer.scene), drawn(&mut page(decorated).scene));
        }
    }

    #[test]
    fn unmatched_or_external_commands_refuse_the_whole_run() {
        assert!(!plain_run(&[PaintOperation::EndLayer], true));
        assert!(!plain_run(&[PaintOperation::StartBottomLayer], true));
        assert!(!plain_run(
            &[PaintOperation::StartLayer(rect(0., 0., 1., 1.), 1)],
            true
        ));
    }
}
