//! Suspended descendant visits retain scopes and restore them in reverse order.

use super::draw;
use gpui::{PrepaintContext, PrepaintStack, canvas, point, px};
use std::{
    cell::RefCell,
    panic::{AssertUnwindSafe, catch_unwind},
    rc::Rc,
};

async fn nested(
    stack: &mut PrepaintStack,
    context: PrepaintContext<'_>,
    events: Rc<RefCell<Vec<usize>>>,
    level: usize,
    abort: bool,
) {
    let offset = point(px(level as f32 + 0.25), px(0.75));
    let _offset = context.exact_offset(offset);
    let event = events.clone();
    let _scope = context.scope(
        |window, _| window.enter_render_context(Some(Rc::new(level))),
        move |_, _, scope| {
            drop(scope);
            event.borrow_mut().push(level);
        },
    );
    if level == 3 {
        context.with(|window, _| {
            assert_eq!(*window.render_context::<usize>().unwrap(), 3);
            assert_eq!(window.element_offset(), point(px(6.75), px(2.25)));
        });
        assert!(!abort, "abort suspended prepaint");
    } else {
        stack
            .run(|stack| nested(stack, context.clone(), events, level + 1, abort))
            .await;
        context.with(|window, _| assert_eq!(*window.render_context::<usize>().unwrap(), level));
    }
}

#[test]
fn suspended_prepaint_restores_scopes_after_completion_and_unwind() {
    for abort in [false, true] {
        draw(|| {
            canvas(
                move |_, window, app| {
                    let offset = window.element_offset();
                    let pass = window.paint_pass_id();
                    let events = Rc::new(RefCell::new(Vec::new()));
                    let context = PrepaintContext::new(window, app);
                    let result = catch_unwind(AssertUnwindSafe(|| {
                        reblessive::Stack::new()
                            .enter(|stack| nested(stack, context.clone(), events.clone(), 1, abort))
                            .finish();
                    }));
                    assert_eq!(result.is_err(), abort);
                    assert_eq!(&*events.borrow(), &[3, 2, 1]);
                    context.with(|window, _| {
                        assert_eq!(window.element_offset(), offset);
                        assert!(window.render_context::<usize>().is_none());
                        assert_eq!(pass.is_live(), !abort);
                    });
                },
                |_, (), _, _| {},
            )
        });
    }
}
