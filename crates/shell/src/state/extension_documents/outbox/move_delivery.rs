//! Queue a move while the host still owes the original document an ACK.
use super::*;
use crate::state::model::RootView;

fn uri(ws: &mut Socket, expected: &str, path: &str) -> u64 {
    let Message::Text(data) = ws.read().unwrap() else {
        panic!()
    };
    let RpcFrame::Req { id, method, params } = serde_json::from_str(&data).unwrap() else {
        panic!("expected {expected}, received {data}")
    };
    assert_eq!(method, expected);
    let value = params[0].get("uri").unwrap_or(&params[0]);
    assert_eq!(value.as_str(), Some(path));
    id
}

impl RootView {
    pub(in crate::state) fn verify_move_delivery(
        &mut self,
        to: String,
        cx: &mut gpui::Context<Self>,
    ) {
        let before = self.ed.editor_tabs[0].path.clone();
        let after = to.clone();
        let (release, gate) = std::sync::mpsc::channel();
        let (client, server) = fixture(move |ws| {
            let open = uri(ws, "kamin:doc:open", &before);
            gate.recv_timeout(Duration::from_secs(10)).unwrap();
            answer(ws, open, true);
            response(ws, 81, true);
            let save = uri(ws, "kamin:doc:save", &before);
            answer(ws, save, true);
            let clean = uri(ws, "kamin:doc:open", &before);
            answer(ws, clean, true);
            response(ws, 82, true);
            let close = uri(ws, "kamin:doc:close", &before);
            answer(ws, close, true);
            let new = uri(ws, "kamin:doc:open", &after);
            answer(ws, new, true);
            response(ws, 83, true);
            0
        });
        // relink_editors checkpoints through sync_documents too. Keep every
        // publication on this root's socket even during another host test.
        self.ed.owners.test_client = Some(client.clone());
        let sender = self.ed.owners.sender.clone();
        self.sync_documents(cx);
        let tab = &mut self.ed.editor_tabs[0];
        let old = tab.path.clone();
        let pending = self.ed.owners.mirrors[&old].clone();
        sender.reply(&client, 81, vec![(old.clone(), pending)], false);
        sender.send(
            &client,
            &old,
            &tab.document_owner,
            Work::Save(tab.edit_revision),
        );
        tab.dirty = false;
        self.sync_documents(cx);
        let clean = self.ed.owners.mirrors[&old].clone();
        sender.reply(&client, 82, vec![(old.clone(), clean)], true);
        self.relink_editors(&old, &to, cx);
        self.sync_documents(cx);
        self.sync_documents(cx);
        let current = self.ed.owners.mirrors[&to].clone();
        sender.reply(&client, 83, vec![(to, current)], false);
        release.send(()).unwrap();
        server.join().unwrap();
    }
}
