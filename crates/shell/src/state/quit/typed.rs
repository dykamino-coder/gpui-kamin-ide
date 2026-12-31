//! What the person has typed and no draft has yet when the program closes.
use super::answers::reply;
use crate::root::RootView;
use kamin_ws::WsClient;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

/// Keys of a console without a connection: only the Bridge knows of them.
const A_CHAT: &str = "";

/// The chats whose text is not in their drafts at the deadline.
pub(super) async fn unsaved(
    host: Option<&WsClient>,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> Vec<String> {
    let mut chats = crate::web::held::put_away(deadline, pause).await;
    let Some(host) = host else { return chats };
    let mut waiting = false;
    loop {
        let kept = vec![json!("claude-bridge.typedIsKept")];
        let request = host.request_pending("kamin:command:execute", kept);
        match reply(request, deadline, pause).await {
            Some(Value::Bool(false)) => waiting = true,
            Some(Value::Bool(true)) => return chats,
            // An earlier "still waiting" is not undone by a timeout.
            _ if !waiting && Instant::now() < deadline => return chats,
            _ => (),
        }
        if Instant::now() >= deadline {
            chats.push(A_CHAT.into());
            return chats;
        }
        pause(Duration::from_millis(50)).await;
    }
}

impl RootView {
    /// Their names. A chat that was deleted needs no draft any more.
    pub(super) fn unsaved_chats(&self, chats: Vec<String>) -> Vec<String> {
        let all = self.sessions.as_ref().map(|snap| &snap.sessions);
        let name = |chat: String| match all {
            Some(all) if chat != A_CHAT => {
                Some(all.iter().find(|session| session.id == chat)?.name.clone())
            }
            _ => Some(String::new()),
        };
        chats.into_iter().filter_map(name).collect()
    }
}
