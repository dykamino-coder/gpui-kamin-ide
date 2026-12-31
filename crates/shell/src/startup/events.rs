//! What the host tells the window.

use crate::host_link::ShellEvent;
use crate::root::RootView;
use gpui::Context;
use std::time::{Duration, Instant};

type Told = smol::channel::Receiver<ShellEvent>;

/// The host and the web runtime start together and are ready at about the same
/// time. The window waits so long for the chats and the folder: they decide
/// where everything stands.
const PATIENCE: Duration = Duration::from_millis(150);

/// What came with them is applied for so long before the first frame.
const AHEAD: Duration = Duration::from_millis(100);

/// What the host tells until the window can have a true first frame.
pub async fn before_the_window(told: &Told, cx: &gpui::AsyncApp) -> Vec<ShellEvent> {
    let end = cx.background_executor().timer(PATIENCE);
    until_the_folder(told, end).await
}

async fn until_the_folder(told: &Told, end: impl Future<Output = ()>) -> Vec<ShellEvent> {
    let mut all = Vec::new();
    // Check the deadline even if the host never lets the channel run dry.
    let mut end = std::pin::pin!(async {
        end.await;
        None
    });
    while let Some(event) = smol::future::or(end.as_mut(), async { told.recv().await.ok() }).await {
        // It follows the list of the chats, or says that there is no host.
        let last = matches!(event, ShellEvent::Workspace(_));
        all.push(event);
        if last {
            break;
        }
    }
    all
}

/// Drawn after the first frame, the list of the chats moved all that stood.
pub fn before_the_first_frame(
    first: &mut impl Iterator<Item = ShellEvent>,
    told: &Told,
    root: &mut RootView,
    cx: &mut Context<RootView>,
) {
    let started = Instant::now();
    while started.elapsed() < AHEAD {
        let Some(event) = first.next().or_else(|| told.try_recv().ok()) else {
            return;
        };
        take(event, root, cx);
    }
}
pub fn take(event: ShellEvent, root: &mut RootView, cx: &mut Context<RootView>) {
    // Имя — до `apply`, который забирает событие: в `[why]`
    // видно, какое событие хоста заказало кадр окна.
    let event_name = crate::web::diag_event_name::name(&event);
    let _held = crate::web::diag_held::event(event_name);
    let output = matches!(
        &event,
        ShellEvent::Term(crate::events::TermEvent::TermWakeup { .. })
    );
    let needs_frame = root.apply(event, cx);
    if needs_frame {
        crate::web::diag_why::tick(event_name);
    }
    // Пропсы компонентов обновляем ЗДЕСЬ, а не в рендере: `notify` из фазы
    // отрисовки не помечает окно грязным и нового кадра не заказывает
    // (`vendor/gpui/src/window.rs:117-127`), то есть проверка изменений молча
    // не работала.
    if !output {
        root.sync_panels(cx);
    }
    // Холостые события (вывод терминала, доставка страницам) кадра не
    // заказывают; остальные — через насос, в общем ритме кадров
    // (`frame_rhythm`).
    if needs_frame {
        crate::web::repaint_requested();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_waits_for_the_folder_and_not_for_ever() {
        let (tx, told) = smol::channel::unbounded();
        tx.try_send(ShellEvent::WsConnected).unwrap();
        tx.try_send(ShellEvent::Workspace(Ok(None))).unwrap();
        tx.try_send(ShellEvent::WsConnected).unwrap();
        let first = smol::block_on(until_the_folder(&told, std::future::pending()));
        assert_eq!(first.len(), 2, "the rest is for later");
        assert_eq!(told.len(), 1);
        // The host is late: what it has told so far is not lost.
        let first = smol::block_on(until_the_folder(&told, smol::future::yield_now()));
        assert_eq!(first.len(), 1);
        tx.try_send(ShellEvent::WsConnected).unwrap();
        let first = smol::block_on(until_the_folder(&told, std::future::ready(())));
        assert!(first.is_empty());
        assert_eq!(told.len(), 1, "leave queued work for after the deadline");
    }
}
