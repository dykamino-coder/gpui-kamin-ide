//! One worker for the editor set. Only unsent opens for the same URI and
//! owner can replace each other. Saves, closes and language queries are barriers.
use super::mirror::Stamp;
use gpui_component::input::Rope;
use kamin_ws::WsClient;
use serde_json::{Value, json};
use smol::channel::{Receiver, Sender, bounded};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, OnceLock, Weak},
};

type Reply = Result<Value, String>;
pub(super) enum Work {
    Open {
        stamp: Stamp,
        text: Rope,
    },
    Save(u64),
    Close,
    Query {
        method: &'static str,
        at: lsp_types::Position,
        text: Rope,
        reply: Sender<Reply>,
    },
}
struct Job {
    client: Arc<WsClient>,
    uri: String,
    owner: String,
    work: Work,
}
#[derive(Default, Clone)]
pub(crate) struct Outbox(Arc<OnceLock<Worker>>);
struct Worker {
    jobs: Arc<Mutex<VecDeque<Job>>>,
    wake: Sender<()>,
}
impl Outbox {
    pub(crate) fn query(
        &self,
        uri: &str,
        owner: &str,
        method: &'static str,
        at: lsp_types::Position,
        text: &Rope,
    ) -> Receiver<Reply> {
        let (reply, rx) = bounded(1);
        if let Some(client) = crate::host_link::client() {
            self.send(
                &client,
                uri,
                owner,
                Work::Query {
                    method,
                    at,
                    text: text.clone(),
                    reply,
                },
            );
        }
        rx
    }
    pub(super) fn send(&self, client: &Arc<WsClient>, uri: &str, owner: &str, work: Work) {
        let worker = self.0.get_or_init(Worker::start);
        let mut jobs = worker.jobs.lock().unwrap();
        if matches!(work, Work::Open { .. })
            && let Some(last) = jobs.iter_mut().rev().find(|j| j.uri == uri)
            && Arc::ptr_eq(client, &last.client)
            && last.owner == owner
            && matches!(last.work, Work::Open { .. })
        {
            last.work = work;
            return;
        }
        jobs.push_back(Job {
            client: client.clone(),
            uri: uri.into(),
            owner: owner.into(),
            work,
        });
        let _ = worker.wake.try_send(());
    }
}
impl Worker {
    fn start() -> Self {
        let (wake, rx) = bounded(1);
        let jobs = Arc::new(Mutex::new(VecDeque::<Job>::new()));
        let pending = jobs.clone();
        std::thread::spawn(move || {
            let mut session = Delivery::default();
            while rx.recv_blocking().is_ok() {
                loop {
                    let job = pending.lock().unwrap().pop_front();
                    let Some(job) = job else { break };
                    session.run(job);
                }
            }
        });
        Self { jobs, wake }
    }
}

#[derive(Default)]
struct Delivery {
    connection: Weak<WsClient>,
    documents: HashMap<String, Delivered>,
}
struct Delivered {
    stamp: Stamp,
    text: Rope,
    writable: Option<bool>,
}
impl Delivery {
    fn run(
        &mut self,
        Job {
            client,
            uri,
            owner,
            work,
        }: Job,
    ) {
        let connection = Arc::downgrade(&client);
        if !self.connection.ptr_eq(&connection) {
            self.documents.clear();
            self.connection = connection;
        }
        match work {
            Work::Open { stamp, text } => {
                let previous = self.documents.remove(&uri);
                let writable = stamp.complete
                    && previous
                        .filter(|old| old.stamp.owner == owner && stamp.dirty)
                        .and_then(|old| old.writable)
                        .unwrap_or_else(|| super::mirror::disk_writable(&uri));
                let doc = json!({
                    "uri": uri,
                    "version": stamp.version,
                    "languageId": crate::file_names::editor_lang(&uri),
                    "dirty": stamp.dirty,
                    "complete": writable,
                    "content": text.to_string(),
                });
                if client
                    .request("kamin:doc:open", vec![doc, json!(owner)])
                    .is_ok()
                {
                    self.documents.insert(
                        uri,
                        Delivered {
                            writable: stamp.complete.then_some(writable),
                            stamp,
                            text,
                        },
                    );
                }
            }
            Work::Save(version) => {
                if let Some(sent) = self.documents.get_mut(&uri)
                    && sent.stamp.owner == owner
                    && sent.stamp.version == version
                {
                    let _ = client.request(
                        "kamin:doc:save",
                        vec![json!(uri), json!(owner), json!(version)],
                    );
                    // Even if the next edit coalesces the clean snapshot, probe again.
                    sent.writable = None;
                }
            }
            Work::Close => {
                self.documents.remove(&uri);
                let _ = client.request("kamin:doc:close", vec![json!(uri), json!(owner)]);
            }
            Work::Query {
                method,
                at,
                text,
                reply,
            } => {
                if !reply.is_closed()
                    && self
                        .documents
                        .get(&uri)
                        .is_some_and(|d| d.stamp.owner == owner && d.text == text)
                {
                    let _ = reply.try_send(client.request(
                        method,
                        vec![json!(uri), json!(at.line), json!(at.character)],
                    ));
                }
            }
        }
    }
}
#[cfg(test)]
mod tests;
