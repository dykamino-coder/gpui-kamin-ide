//! Install a validated extension edit as one undo step.
use super::RootView;
use gpui::Context;
use std::ops::Range;

pub(super) fn replace(
    view: &mut RootView,
    owner: &str,
    next: String,
    range: Range<usize>,
    selection: Range<usize>,
    cx: &mut Context<RootView>,
) -> bool {
    let Some(tab) = view.document_mut(owner) else {
        return false;
    };
    let input = tab.input.clone();
    let state = input.read(cx);
    if state.selected_range() != range {
        return false;
    }
    let backwards = state.cursor() == range.start;
    let offset = state.scroll_offset();
    let Some(handle) = cx
        .windows()
        .into_iter()
        .find(|h| h.downcast::<gpui_component::Root>().is_some())
    else {
        return false;
    };
    if handle
        .update(cx, |_, window, cx| {
            input.update(cx, |state, cx| {
                state.replace_all(next, window, cx);
                let selection = if backwards {
                    selection.end..selection.start
                } else {
                    selection
                };
                state.set_selected_range(selection, cx);
                state.set_scroll_offset(offset, cx);
            })
        })
        .is_err()
    {
        return false;
    }
    // replace_all records one undo step but emits no InputEvent::Change.
    let Some(tab) = view.document_mut(owner) else {
        return false;
    };
    tab.dirty = true;
    tab.minimap_stale = true;
    tab.edit_revision += 1;
    view.sync_documents(cx);
    view.schedule_checkpoint(cx);
    cx.notify();
    true
}
