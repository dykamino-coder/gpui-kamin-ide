use super::*;

fn at(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
    gpui::Bounds::new(
        gpui::point(gpui::px(x), gpui::px(y)),
        gpui::size(gpui::px(w), gpui::px(h)),
    )
}

#[gpui::test]
fn host_audit_h38_dispose_releases_geometry_focus_and_drag(cx: &mut gpui::TestAppContext) {
    let id = "host-audit-disposed-geometry";
    remember_origin(id, &at(0., 0., 10., 20.));
    cx.update(|cx| ensure_focus_handles(cx));
    note_mismatch(id);
    assert!(focus_handle_of(id).is_some());
    super::super::browsers::dispose(id);
    assert!(focus_handle_of(id).is_none());
    assert!(last_size(id).is_none());
    assert!(!MISMATCH_SINCE.lock().unwrap().contains_key(id));
}

#[test]
fn host_audit_h35_a_hidden_view_does_not_catch_clicks_at_its_old_place() {
    let rects = std::collections::HashMap::from([
        (
            "shown".to_string(),
            ViewRect::new(&at(0.0, 0.0, 100.0, 100.0)),
        ),
        (
            "hidden".to_string(),
            ViewRect::new(&at(200.0, 0.0, 100.0, 100.0)),
        ),
    ]);
    let live = |id: &str| id == "shown";
    assert!(hit_live(&rects, 50.0, 50.0, live));
    assert!(!hit_live(&rects, 250.0, 50.0, live));
}

#[test]
fn host_audit_h35_a_click_on_an_overlay_above_a_view_is_not_a_view_click() {
    let id = "host-audit-h35-under-overlay";
    remember_origin(id, &at(9000.0, 9000.0, 400.0, 300.0));
    super::super::occlusion::cover(&at(9100.0, 9100.0, 50.0, 50.0));
    assert!(hit_any_view(9010.0, 9010.0));
    assert!(
        !hit_any_view(9120.0, 9120.0),
        "the menu card is not the page"
    );
    forget(id);
}

#[test]
fn host_audit_h37_input_follows_the_frame_the_user_sees() {
    let id = "host-audit-h37-stretched";
    // The panel grew to 400×200; the page still shows its 200×100 frame
    // stretched over the new bounds.
    remember_origin(id, &at(10.0, 20.0, 400.0, 200.0));
    let shown_at = gpui::point(gpui::px(210.0), gpui::px(120.0));
    assert_eq!(
        local(shown_at, id),
        (200.0, 100.0),
        "an exact frame maps 1:1"
    );
    remember_stretched(id, (200.0, 100.0));
    assert_eq!(
        local(shown_at, id),
        (100.0, 50.0),
        "a click on the stretched frame went to another element"
    );
    assert_eq!(window_point(id, 100, 50), Some((210.0, 120.0)));
    // The next frame of the new size is shown one to one again.
    remember_origin(id, &at(10.0, 20.0, 400.0, 200.0));
    assert_eq!(local(shown_at, id), (200.0, 100.0));
    forget(id);
}
