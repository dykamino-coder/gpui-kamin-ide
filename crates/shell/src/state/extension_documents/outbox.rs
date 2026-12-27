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

mod query;
use query::{Language, Query};
pub(super) enum Work {
    Open {
        stamp: Stamp,
        text: Rope,
    },
    Save(u64),
    Close,
    Query(Language),
    Reply {
        id: u64,
        expected: Option<Vec<(String, Stamp)>>,
        require_save: bool,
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
    ) -> Query {
        let (query, job) = Query::pair(method, at, text);
        if let Some(client) = crate::host_link::client() {
            self.send(&client, uri, owner, job);
        }
        query
    }
    pub(super) fn reply(
        &self,
        client: &Arc<WsClient>,
        id: u64,
        expected: impl Into<Option<Vec<(String, Stamp)>>>,
        require_save: bool,
    ) {
        self.send(
            client,
            "",
            "",
            Work::Reply {
                id,
                expected: expected.into(),
                require_save,
            },
        );
    }
    pub(super) fn send(&self, client: &Arc<WsClient>, uri: &str, owner: &str, work: Work) {
        let worker = self.0.get_or_init(Worker::start);
        let mut jobs = worker.jobs.lock().unwrap();
        jobs.retain(|job| !matches!(&job.work,Work::Query(query) if query.cancelled()));
        if matches!(work, Work::Open { .. })
            // A later keystroke must not replace the snapshot an RPC is awaiting.
            && let Some(last) = jobs.iter_mut().rev().find(|j| j.uri == uri || matches!(j.work, Work::Reply { .. }))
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
    acknowledged: bool,
    saved: bool,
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
                // A clean refresh follows the save event. It cannot stand in
                // for a failed event, even when the host accepted the text.
                let saved = previous
                    .as_ref()
                    .is_some_and(|old| old.saved && old.stamp == stamp);
                let writable = stamp.complete
                    && previous
                        .filter(|old| old.stamp.owner == owner && stamp.dirty)
                        .and_then(|old| old.writable)
                        .unwrap_or_else(|| super::mirror::disk_writable(&uri));
                let mut latest = Delivered {
                    writable: stamp.complete.then_some(writable),
                    stamp,
                    text,
                    acknowledged: false,
                    saved,
                };
                // Retry one failed publication even when the user stops typing.
                // Afterwards only demand for this snapshot may trigger another try.
                latest.publish(&client, &uri, true);
                self.documents.insert(uri, latest);
            }
            Work::Save(version) => {
                if let Some(sent) = self.documents.get_mut(&uri)
                    && sent.stamp.owner == owner
                    && sent.stamp.version == version
                    && sent.publish(&client, &uri, false)
                {
                    if client
                        .request(
                            "kamin:doc:save",
                            vec![json!(uri), json!(owner), json!(version)],
                        )
                        .is_ok_and(|value| !matches!(value, Value::Bool(false)))
                    {
                        sent.stamp.dirty = false;
                        sent.saved = true;
                    }
                    // Even if the next edit coalesces the clean snapshot, probe again.
                    sent.writable = None;
                }
            }
            Work::Reply {
                id,
                expected,
                require_save,
            } => {
                let accepted = expected.is_some_and(|rows| {
                    rows.into_iter().all(|(uri, stamp)| {
                        self.documents.get(&uri).is_some_and(|sent| {
                            sent.acknowledged
                                && sent.stamp == stamp
                                && (!require_save || sent.saved)
                        })
                    })
                });
                client.respond(id, Ok(accepted.into()));
            }
            Work::Close => {
                if self
                    .documents
                    .get(&uri)
                    .is_some_and(|sent| sent.stamp.owner == owner)
                {
                    self.documents.remove(&uri);
                }
                let _ = client.request("kamin:doc:close", vec![json!(uri), json!(owner)]);
            }
            Work::Query(query) => {
                if let Some(sent) = self.documents.get_mut(&uri)
                    && sent.stamp.owner == owner
                    && query.matches(&sent.text)
                    && sent.publish(&client, &uri, false)
                {
                    query.post(&client, &uri);
                }
            }
        }
    }
}

impl Delivered {
    fn publish(&mut self, client: &WsClient, uri: &str, retry: bool) -> bool {
        if self.acknowledged {
            return true;
        }
        let attempt = || {
            let doc = json!({
                "uri":uri,
                "version":self.stamp.version,
                "languageId":crate::file_names::editor_lang(uri),
                "dirty":self.stamp.dirty,
                "complete":self.writable.unwrap_or(false),
                "content":self.text.to_string(),
            });
            client
                .request("kamin:doc:open", vec![doc, json!(self.stamp.owner)])
                .is_ok_and(|value| !matches!(value, Value::Bool(false)))
        };
        self.acknowledged = attempt() || (retry && attempt());
        self.acknowledged
    }
}
#[cfg(test)]
mod tests;
