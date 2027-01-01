//! Sticky boxes follow projected ancestors in each scroll frame.

use super::super::fixed_tests::root;
use super::*;

const STICKY: &str =
    "position:sticky;top:0;height:30px;background:blue;z-index:40;transition:transform 260ms";

#[gpui::test]
fn sticky_replays_through_rtl_ancestors(cx: &mut TestAppContext) {
    for (direction, decoration, layout) in [
        ("ltr", "", ""),
        ("ltr", "transition:transform 260ms", ""),
        ("ltr", "transition:transform 260ms;z-index:40", ""),
        (
            "ltr",
            "transition:transform 260ms;z-index:40",
            "display:flex;flex-direction:column;min-height:100vh",
        ),
        (
            "rtl",
            "transition:transform 260ms;z-index:40",
            "display:flex;flex-direction:column;min-height:100vh",
        ),
        ("rtl", "transition:transform 260ms;z-index:40", ""),
    ] {
        let html = format!(
            "{STYLE}<body dir={direction}><div style='overflow:visible;{layout}'>\
            <header style='position:sticky;top:0;height:30px;background:blue;{decoration}'></header><main>{}</main></div>",
            rows(400)
        );
        let costs = steps_with(cx, &html, (200., 150.), &[-120., -120., 120.], |vcx| {
            assert_eq!(tops(vcx, 30.), vec![0.]);
        });
        assert!(
            costs
                .iter()
                .all(|&(builds, replays)| builds == 0 && replays > 0),
            "{costs:?}"
        );
    }
}

#[gpui::test]
fn sticky_projection_uses_the_nested_scrollport(cx: &mut TestAppContext) {
    let html = format!(
        "{STYLE}<div style='height:200px;width:300px;overflow:auto;direction:rtl'>\
        <div><header style='{STICKY}'></header>{}</div></div>{}",
        rows(300),
        rows(100)
    );
    let costs = steps_with(cx, &html, (100., 100.), &[-60., -60., 60.], |vcx| {
        assert_eq!(tops(vcx, 30.), vec![0.]);
    });
    assert!(costs.iter().all(|&(builds, _)| builds == 0), "{costs:?}");
}

#[gpui::test]
fn sticky_tracks_vertical_writing_frames(cx: &mut TestAppContext) {
    for (mode, edge) in [("vertical-rl", "right"), ("sideways-lr", "left")] {
        let html = format!(
            "<style>body{{margin:0;writing-mode:{mode}}}</style>\
            <div><header style='position:sticky;{edge}:0;width:30px;height:50px;background:blue'></header>\
            <main style='width:4000px;height:200px'><span style='writing-mode:horizontal-tb'>orthogonal</span></main></div>"
        );
        let mut app = cx.clone();
        let (view, vcx) = open(&mut app, &html);
        frame(vcx);
        let positions = |vcx: &mut VisualTestContext| {
            vcx.update(|w, _| {
                let scale = w.scale_factor();
                w.painted_quads()
                    .into_iter()
                    .filter(|q| {
                        (q.bounds.size.width.0 / scale - 30.).abs() < 0.01
                            && (q.bounds.size.height.0 / scale - 50.).abs() < 0.01
                    })
                    .map(|q| (q.bounds.origin.x.0 + q.transformation.translation[0]) / scale)
                    .collect::<Vec<_>>()
            })
        };
        let initial = positions(vcx);
        assert_eq!(initial.len(), 1, "{mode}");
        for step in 0..3 {
            let before = root(&view, vcx).offset();
            let builds = vcx.update(|_, cx| view.read(cx).document.retained_frames().0);
            vcx.simulate_event(ScrollEvent {
                position: point(px(200.), px(150.)),
                delta: ScrollDelta::Pixels(point(px(-60.), px(0.))),
                modifiers: Modifiers::default(),
                touch_phase: gpui::TouchPhase::Moved,
                source: gpui::ScrollSource::Pointer,
            });
            frame(vcx);
            assert_ne!(root(&view, vcx).offset(), before, "{mode}");
            let replay_positions = positions(vcx);
            assert_eq!(
                vcx.update(|_, cx| view.read(cx).document.retained_frames().0),
                builds,
                "{mode}"
            );
            let replayed = painted(vcx);
            let size = vcx.update(|w, _| w.viewport_size());
            for size in [gpui::size(size.width, size.height + px(1.)), size] {
                vcx.simulate_resize(size);
                frame(vcx);
            }
            assert_eq!(positions(vcx), initial, "fresh {mode}, step {step}");
            assert_eq!(replay_positions, initial, "replay {mode}, step {step}");
            same_paint(&replayed, &painted(vcx)).unwrap();
        }
    }
}

#[gpui::test]
fn sticky_tracks_each_smooth_frame_through_rtl(cx: &mut TestAppContext) {
    let html = format!(
        "{STYLE}<body dir=rtl><div><header style='{STICKY}'></header>{}</div>",
        rows(400)
    );
    let mut app = cx.clone();
    let (view, vcx) = open(&mut app, &html);
    super::smooth::at(vcx, 0);
    vcx.simulate_event(ScrollEvent {
        position: point(px(200.), px(150.)),
        delta: ScrollDelta::Lines(point(0., -3.)),
        modifiers: Modifiers::default(),
        touch_phase: gpui::TouchPhase::Moved,
        source: gpui::ScrollSource::Pointer,
    });
    let before = vcx.update(|_, cx| view.read(cx).document.retained_frames());
    let mut offsets = Vec::new();
    for ms in (16..=224).step_by(16) {
        super::smooth::at(vcx, ms);
        assert_eq!(tops(vcx, 30.), vec![0.], "vsync {ms}");
        offsets.push(root(&view, vcx).offset().y);
        assert_eq!(
            vcx.update(|_, cx| view.read(cx).document.retained_frames().0),
            before.0
        );
    }
    assert!(offsets.windows(2).any(|pair| pair[0] != pair[1]));
    assert!(vcx.update(|_, cx| view.read(cx).document.retained_frames().1) > before.1);
}
