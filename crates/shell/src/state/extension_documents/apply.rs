//! Install a validated extension edit as one undo step.
use super::RootView;
use super::protocol::Replacement;
use gpui::Context;

pub(super) fn replace(
    view: &mut RootView,
    owner: &str,
    next: Replacement,
    cx: &mut Context<RootView>,
) -> bool {
    let Some(tab) = view.document_mut(owner) else {
        return false;
    };
    let input = tab.input.clone();
    let state = input.read(cx);
    let range = state.selected_range();
    let selection = next.remap(range.clone());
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
                state.replace_all(next.text, window, cx);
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
    view.record_editor_change(input.entity_id(), false, true, cx);
    true
}
