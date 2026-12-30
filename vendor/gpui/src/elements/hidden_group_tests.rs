// KaminIDE patch: layout beside a pin must not trail its group's hover by a frame.
struct HiddenGroupView {
    covered: bool,
    starts: Rc<RefCell<Vec<Pixels>>>,
}

impl Render for HiddenGroupView {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let starts = self.starts.clone();
        let row = div()
            .absolute()
            .left(px(20.))
            .top(px(20.))
            .size(px(50.))
            .flex()
            .group("actions")
            .child(
                div()
                    .id("hidden-pin")
                    .invisible()
                    .w(px(0.))
                    .h(px(20.))
                    .group_hover("actions", |style| style.visible().w(px(20.))),
            )
            .child(
                canvas(
                    move |bounds, _, _| starts.borrow_mut().push(bounds.origin.x),
                    |_, _, _, _| {},
                )
                .size(px(10.)),
            );
        let root = div().relative().size_full().child(row);
        if self.covered {
            root.child(div().absolute().top_0().left_0().size_full().occlude())
        } else {
            root
        }
    }
}

#[gpui::test]
fn hidden_group_hover_tracks_layout_and_occlusion(cx: &mut TestAppContext) {
    let starts = Rc::new(RefCell::new(Vec::new()));
    let window = cx.add_window({
        let starts = starts.clone();
        move |_, _| HiddenGroupView { covered: false, starts }
    });
    let draw = |cx: &mut TestAppContext| {
        cx.update_window(window.into(), |_, w, cx| w.draw(cx).clear(cx))
            .unwrap();
    };
    draw(cx);
    assert_eq!(starts.borrow().last(), Some(&px(20.)));
    starts.borrow_mut().clear();
    cx.update_window(window.into(), |_, w, cx| {
        w.simulate_mouse_move(point(px(25.), px(25.)), cx);
    })
    .unwrap();
    // No intermediate frame with the time still to the left.
    assert_eq!(*starts.borrow(), [px(40.)]);
    window
        .update(cx, |view, _, cx| {
            view.covered = true;
            cx.notify();
        })
        .unwrap();
    draw(cx);
    draw(cx);
    assert_eq!(starts.borrow().last(), Some(&px(20.)));
    cx.update_window(window.into(), |_, w, cx| {
        w.simulate_mouse_move(point(px(2.), px(2.)), cx);
    })
    .unwrap();
    draw(cx);
    assert_eq!(starts.borrow().last(), Some(&px(20.)));
}