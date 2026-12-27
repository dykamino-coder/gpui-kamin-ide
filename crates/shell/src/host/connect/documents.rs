use super::*;

pub(super) fn request(
    tx: &Sender<ShellEvent>,
    generation: u64,
    id: u64,
    method: &str,
    params: &[Value],
) -> kamin_ws::HostReply {
    use crate::{events::EdEvent, state::extension_documents::Action};
    let Some(action) = Action::parse(method, params) else {
        return kamin_ws::HostReply::Now(Err(format!("invalid or unsupported request: {method}")));
    };
    if tx
        .try_send(ShellEvent::Ed(EdEvent::Document {
            generation,
            id,
            action: Box::new(action),
        }))
        .is_err()
    {
        return kamin_ws::HostReply::Now(Ok(Value::Bool(false)));
    }
    kamin_ws::HostReply::Later
}

#[test]
fn extension_documents_need_a_real_editor_reply() {
    use serde_json::json;
    let (tx, rx) = smol::channel::unbounded();
    let target = json!({"uri":"/doc","owner":"tab","version":4,"complete":true});
    let mut batch = target.clone();
    batch["edits"] = json!([]);
    let mut accepted = Vec::new();
    for (method, arg) in [
        ("kamin:editor:save", target),
        ("kamin:editor:saveAll", json!({"includeUntitled":true})),
        ("kamin:editor:applyVersionedEdits", batch),
    ] {
        if matches!(
            request(&tx, 1, 9, method, &[arg]),
            kamin_ws::HostReply::Later
        ) {
            accepted.push(method);
        }
    }
    assert_eq!(accepted.len(), 3, "accepted {accepted:?}");
    assert_eq!(rx.len(), 3);
}
