//! One outstanding timer or list request for the current connection.
//! A snapshot or connection change invalidates both before they can update the UI.
use crate::{
    host_link::{self, ShellEvent},
    root::RootView,
};
use gpui::Context;

impl RootView {
    pub(super) fn list_failed(&mut self, error: &str, cx: &mut Context<Self>) {
        if !self.session_select.store.waiting {
            return;
        }
        self.push_syslog("error", "sessions", error);
        self.session_list_error(error);
        self.refresh_list(cx);
    }

    pub(super) fn refresh_list(&mut self, cx: &mut Context<Self>) {
        if !self.ws_connected {
            return;
        }
        if !self.session_select.store.waiting {
            self.wait_for_session_list();
        }
        let Some((serial, delay)) = self.session_select.store.retry.schedule() else {
            return;
        };
        let timer = cx.background_executor().timer(delay);
        let link = host_link::current_link().map(|(generation, _)| generation);
        cx.spawn(async move |view, cx| {
            timer.await;
            let _ = view.read_with(cx, |root, _| {
                if root.session_select.store.retry.current(serial) {
                    let _ = root.tx.try_send(ShellEvent::SessionListRetry(serial, link));
                }
            });
        })
        .detach();
    }

    pub(super) fn retry_list(&mut self, id: u64, link: Option<u64>, cx: &mut Context<Self>) {
        if !self.session_select.store.retry.current(id) {
            return;
        }
        let Some((generation, client)) = host_link::current_link() else {
            return;
        };
        if Some(generation) != link {
            return;
        }
        let request = cx
            .background_executor()
            .spawn(async move { client.request("kamin:sessions:list", vec![]) });
        cx.spawn(async move |view, cx| {
            let response = request.await;
            let _ = view.update(cx, |root, cx| {
                if !root.session_select.store.retry.finish(id)
                    || host_link::current_link().is_none_or(|(g, _)| g != generation)
                {
                    return;
                }
                let event = match response {
                    Ok(snap) => ShellEvent::Sessions(snap),
                    Err(err) => ShellEvent::SessionListFailed(err),
                };
                root.apply_sessions(event, cx);
                root.sync_panels(cx);
                cx.notify();
            });
        })
        .detach();
    }
}
