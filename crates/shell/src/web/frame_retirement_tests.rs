//! H39: освобождается настоящий атлас, в том числе после закрытия последнего вида.
use super::*;
use gpui::prelude::*;
use gpui::{
    App, Bounds, Context, IntoElement, Render, TestAppContext, Window, canvas, div, point, px, size,
};

struct Empty;
impl Render for Empty {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

#[gpui::test]
fn host_audit_h39_retirement_releases_all_actual_atlas_entries(cx: &mut TestAppContext) {
    let (_, visual) = cx.add_window_view(|_, _| Empty);
    let images: Vec<_> = (0..600)
        .map(|_| image_from_bgra(&[255; 16], 2, 2).unwrap())
        .collect();
    let painting = images.clone();
    visual.draw(
        point(px(0.), px(0.)),
        size(px(40.), px(40.)),
        |_, _: &mut App| {
            canvas(
                |_, _, _| (),
                move |_: Bounds<_>, _, window, _| {
                    for image in &painting {
                        window
                            .paint_image(
                                Bounds::new(point(px(0.), px(0.)), size(px(2.), px(2.))),
                                Bounds::new(point(px(0.), px(0.)), size(px(2.), px(2.))),
                                gpui::Corners::default(),
                                image.clone(),
                                0,
                                false,
                            )
                            .unwrap();
                    }
                },
            )
            .size_full()
        },
    );
    visual.update(|window, _| assert!(images.iter().all(|i| window.has_image_atlas_entry(i))));
    // Two mounted views; repeated replacements happen while the UI is delayed.
    let ids = ["host-audit-atlas-first", "host-audit-atlas-last"];
    for (index, image) in images.iter().enumerate() {
        let old = FRAMES.lock().unwrap().insert(
            ids[index % 2].into(),
            Frame {
                image: image.clone(),
            },
        );
        if let Some(old) = old {
            retire(old.image);
        }
    }
    forget_view(ids[0]);
    assert!(get(ids[0]).is_none());
    assert!(get(ids[1]).is_some());
    forget_view(ids[1]);
    assert!(get(ids[1]).is_none());
    assert!(cleanup_pending());
    visual.update(|window, _| {
        for image in take_retired() {
            window.drop_image(image).unwrap();
        }
        for image in take_retired() {
            window.drop_image(image).unwrap();
        }
        assert!(
            images.iter().all(|i| !window.has_image_atlas_entry(i)),
            "every displaced image must leave the atlas, including entries beyond 256"
        );
    });
}
