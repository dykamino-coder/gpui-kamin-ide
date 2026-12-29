//! The Problems list, its heading and the shared choice strip inside a GPUI window.

use super::*;
use crate::events::EdEvent;
use crate::ui::focus_ring::{begin_frame, debug_state, focus_id, test_scope};
use gpui::{Context, Keystroke, Render, TestAppContext, VisualTestContext, Window};

struct Panel {
    tx: Sender<ShellEvent>,
    filter: Option<u8>,
}

impl Render for Panel {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let errors = vec![Diag {
            line: 8,
            character: 0,
            severity: 0,
            message: "Unfinished expression".into(),
            source: "fixture".into(),
            code: String::new(),
        }];
        problems_panel(
            true,
            &HashMap::from([(("test".into(), "module.rs".into()), errors)]),
            self.filter,
            &HashSet::new(),
            1,
            &self.tx,
            kamin_theme::ThemeKind::Dark.palette(),
        )
    }
}

fn press(cx: &mut VisualTestContext, id: &str) {
    cx.update(|window, cx| {
        assert!(focus_id(id, window, cx), "missing {id}");
        window.dispatch_keystroke(Keystroke::parse("space").unwrap(), cx);
    });
}

#[gpui::test]
fn empty_filter_is_not_a_tab_stop_but_a_selected_empty_filter_can_be_cleared(
    cx: &mut TestAppContext,
) {
    let _scope = test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (view, window) = cx.add_window_view(|_, _| Panel { tx, filter: None });
    for _ in 0..3 {
        window.update(|window, cx| window.draw(cx).clear(cx));
    }
    assert!(!debug_state().2.iter().any(|s| s == "prob-flt-1"));
    press(window, "prob-file-module.rs");
    assert!(
        matches!(rx.try_recv(), Ok(ShellEvent::Cz(CzEvent::ToggleProblemsFile(name))) if name == "module.rs")
    );
    press(window, "prob-module.rs-0");
    assert!(
        matches!(rx.try_recv(), Ok(ShellEvent::Ed(EdEvent::OpenFileAt(name, 9))) if name == "module.rs")
    );
    press(window, "prob-flt-0");
    assert!(matches!(
        rx.try_recv(),
        Ok(ShellEvent::Cz(CzEvent::ToggleProblemsFilter(0)))
    ));
    window.update(|_, cx| {
        view.update(cx, |panel, cx| {
            panel.filter = Some(1);
            cx.notify();
        })
    });
    window.update(|window, cx| window.draw(cx).clear(cx));
    press(window, "prob-flt-1");
    assert!(matches!(
        rx.try_recv(),
        Ok(ShellEvent::Cz(CzEvent::ToggleProblemsFilter(1)))
    ));
    assert!(rx.is_empty());
}
