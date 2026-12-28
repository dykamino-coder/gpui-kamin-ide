//! Contributed extension tree views inside a panel (`TreeDataProvider`).
//! The view title is shown on the panel tab, so sections draw no header.

use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_theme::Palette;

use crate::host_link;
use crate::root::RootView;

impl RootView {
    /// Contributed tree view section: the TreeViewBody, no header.
    /// The root level and meta are requested on first show.
    pub(crate) fn contributed_tree_section(
        &mut self,
        d: &crate::activity::DynView,
        p: &'static Palette,
    ) -> AnyElement {
        let st = self.trees.entry(d.id.clone()).or_default();
        if !st.root_requested {
            st.root_requested = true;
            host_link::request_tree_meta(self.tx.clone(), d.id.clone());
            host_link::request_tree_children(self.tx.clone(), d.id.clone(), String::new());
            // `treeDnd` мог прилететь бродкастом ДО подписки — тянем сами
            host_link::request_tree_dnd(self.tx.clone(), d.id.clone());
        }
        // The rest of the levels is asked for by the click that expands them.
        for handle in st.take_unasked() {
            host_link::request_tree_children(self.tx.clone(), d.id.clone(), handle);
        }
        div()
            .flex()
            .flex_col()
            .size_full()
            .min_h(px(0.))
            .child(crate::ui::contributed_tree::tree_view_body(
                &d.id, st, &self.tx, p,
            ))
            .into_any_element()
    }
}
