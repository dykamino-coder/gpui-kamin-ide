//! A band and its containing text line share commands, not paint inputs.

use super::order_tests::{env, quad, rect};
use super::{BoxRange, LayerPainter, RunPainter, SceneLayer};
use crate::{Scene, hsla, px};

fn recorded() -> (SceneLayer, BoxRange) {
    let area = rect(0., 0., 100., 20.);
    let mut scene = Scene::default();
    scene.insert_primitive(quad(rect(0., 0., 200., 100.), hsla(0., 0., 1., 1.)));
    let mut host = env();
    host.painter = RunPainter::Host([0; 6]);
    assert!(scene.open_box(1, area, host));
    scene.push_layer(area);
    let mut band = env();
    band.painter = RunPainter::Band(Some(crate::text_system::band_piece::BandEdges {
        content_height: px(20.),
        start: true,
        end: true,
        sides: 0,
    }));
    // Ordinary nested boxes still refuse.
    assert!(scene.suspend_host_for_band(env().painter).is_none());
    assert!(!scene.open_box(9, area, env()));
    let outer = scene.suspend_host_for_band(band.painter);
    assert!(outer.is_some());
    assert!(scene.open_box(2, area, band));
    let band = scene.close_box().unwrap();
    assert!(band.ops.is_empty());
    scene.restore_host(outer);
    scene.insert_primitive(quad(area, hsla(0.5, 1., 0.5, 1.)));
    scene.pop_layer();
    let host = scene.close_box().unwrap();
    let mut after = env();
    after.painter = RunPainter::Host([1; 6]);
    assert!(scene.open_box(3, area, after));
    let after = scene.close_box().unwrap();
    let layer = SceneLayer::finish(scene, Vec::new(), vec![band, host, after.clone()]);
    (layer, after)
}

#[test]
fn replacing_a_nested_band_preserves_its_siblings_and_refuses_the_stale_host() {
    let (mut layer, after) = recorded();
    for painted in [true, false, true] {
        let mut new = Scene::default();
        if painted {
            new.insert_primitive(quad(rect(0., 0., 100., 20.), hsla(0., 1., 0.5, 1.)));
        }
        let plan = layer.check_box(0, &new).unwrap();
        layer.replace_box(0, new, Vec::new(), plan);
        assert!(layer.boxes[0].accepts(LayerPainter::Band));
        assert!(!layer.boxes[1].accepts(LayerPainter::Host));
        assert!(layer.boxes[2].accepts(LayerPainter::Host));
        let extra = u32::from(painted);
        assert_eq!(layer.boxes[1].ops.end, after.ops.start + extra);
        assert_eq!(layer.boxes[2].ops.start, after.ops.start + extra);
    }
}

#[test]
fn replacing_a_host_refuses_the_bands_whose_inputs_it_replaced() {
    let (mut layer, after) = recorded();
    let mut new = Scene::default();
    new.push_layer(rect(0., 0., 100., 20.));
    new.insert_primitive(quad(rect(0., 0., 100., 20.), hsla(0., 1., 0.5, 1.)));
    new.pop_layer();
    let plan = layer.check_box(1, &new).unwrap();
    layer.replace_box(1, new, Vec::new(), plan);
    assert!(!layer.boxes[0].accepts(LayerPainter::Band));
    assert!(layer.boxes[1].accepts(LayerPainter::Host));
    assert!(layer.boxes[2].accepts(LayerPainter::Host));
    assert_eq!(layer.boxes[2].ops, after.ops);
}

#[test]
fn replacing_an_empty_band_refuses_its_empty_host() {
    let area = rect(0., 0., 100., 20.);
    let mut scene = Scene::default();
    scene.insert_primitive(quad(area, hsla(0., 0., 1., 1.)));
    let mut host = env();
    host.painter = RunPainter::Host([0; 6]);
    assert!(scene.open_box(1, area, host));
    let mut band = env();
    band.painter = RunPainter::Band(Some(crate::text_system::band_piece::BandEdges {
        content_height: px(20.),
        start: true,
        end: true,
        sides: 0,
    }));
    let outer = scene.suspend_host_for_band(band.painter);
    assert!(scene.open_box(2, area, band));
    let band = scene.close_box().unwrap();
    scene.restore_host(outer);
    let host = scene.close_box().unwrap();
    assert_eq!(band.ops, host.ops);
    let mut layer = SceneLayer::finish(scene, Vec::new(), vec![band, host]);
    let mut new = Scene::default();
    new.insert_primitive(quad(area, hsla(0., 1., 0.5, 1.)));
    let plan = layer.check_box(0, &new).unwrap();
    layer.replace_box(0, new, Vec::new(), plan);
    assert!(layer.boxes[0].accepts(LayerPainter::Band));
    assert!(!layer.boxes[1].accepts(LayerPainter::Host));
    assert_eq!(layer.boxes[0].ops, layer.boxes[1].ops);
}
