//! Memory left by rendering steps and by ordinary draws of the same document.

use super::l0_tests::{PAGE, builds};
use super::tests::{View, frame, open, open_without_step};
use gpui::{Entity, TestAppContext, VisualTestContext};

const FRAMES: usize = 16;

/// What each of `FRAMES` frames of alternating widths leaves: element arena
/// allocations, frame line layouts, set aside element states.
fn footprints(view: &Entity<View>, cx: &mut VisualTestContext) -> Vec<(usize, usize, usize)> {
    frame(cx);
    (0..FRAMES)
        .map(|i| {
            let width = if i % 2 == 0 { 500. } else { 400. };
            cx.update(|_, app| view.update(app, |v, _| v.viewport = (width, 300.)));
            frame(cx);
            cx.update(|window, app| window.layout_footprint(app))
        })
        .collect()
}

#[gpui::test]
fn steps_leave_no_arena_lines_or_states_growing_between_frames(cx: &mut TestAppContext) {
    let base = {
        let (view, cx) = open_without_step(cx, PAGE);
        footprints(&view, cx)
    };
    let (view, cx) = open(cx, PAGE);
    let (built, inside) = builds(&view, cx);
    let refused = cx.update(|_, app| view.read(app).doc.reused_blocks().2);
    let seen = footprints(&view, cx);
    let (built_after, inside_after) = builds(&view, cx);
    let refused_after = cx.update(|_, app| view.read(app).doc.reused_blocks().2);
    // Refused blocks still cost another build, now in the document step.
    let retries = refused_after - refused;
    assert!(built_after >= built + FRAMES as u64 + retries);
    assert_eq!(
        inside_after, inside,
        "prepared roots were rebuilt inside draw"
    );
    assert_eq!(seen, base, "the step changed what frames leave behind");
    for (arena, _, states) in &seen {
        assert_eq!(
            (*arena, *states),
            (0, 0),
            "a frame left elements or states: {seen:?}"
        );
    }
    // After the first frames at each width, each width keeps its line count.
    for i in FRAMES / 2..FRAMES {
        assert_eq!(seen[i].1, seen[i - 2].1, "the line cache grew: {seen:?}");
    }
}

#[gpui::test]
fn layout_reads_release_callback_cycles_without_releasing_frame_layouts(cx: &mut TestAppContext) {
    use gpui::{ElementPlace, Style, px, size};
    use std::rc::Rc;

    let cx = cx.add_empty_window();
    cx.update(|window, app| {
        let place = ElementPlace::default();
        let prior = Rc::new(());
        let prior_weak = Rc::downgrade(&prior);
        let mut prior_owner = window.with_layout_outside_draw(&place, app, |window, _| {
            window.with_nested_layout(|window| {
                let owner = window.retained_layout();
                let captured = owner.clone();
                window.request_measured_layout(Style::default(), move |_, _, _, _| {
                    let _keep = (&captured, &prior);
                    size(px(3.), px(4.))
                });
                owner
            })
        });
        for _ in 0..3 {
            let value = Rc::new(());
            let weak = Rc::downgrade(&value);
            window.with_layout_read(&place, app, |window, _| {
                let owner = window.retained_layout();
                window.request_measured_layout(Style::default(), move |_, _, _, _| {
                    let _keep = (&owner, &value);
                    size(px(1.), px(2.))
                });
            });
            assert!(
                weak.upgrade().is_none(),
                "a read retained its callback cycle"
            );
            assert!(
                prior_weak.upgrade().is_some(),
                "a read released the frame's engine"
            );
        }
        window.with_layout_outside_draw(&place, app, |window, app| {
            window.with_retained_layout(&mut prior_owner, |window| {
                let _ = window.request_layout(Style::default(), [], app);
            });
        });
    });
    frame(cx);
}
