//! История хранит идентификатор удалённого объекта. Если записать обратное
//! действие нельзя, отметка об этом закрывает доступ к более старым записям.
use super::*;
use smol::channel::Sender;

#[derive(Clone)]
pub struct Receipt {
    #[cfg(windows)]
    pub(crate) bin: PathBuf,
    #[cfg(windows)]
    pub(crate) identity: disk_entry::Info,
    #[cfg(windows)]
    pub(crate) metadata: disk_entry::Info,
    #[cfg(not(windows))]
    pub(crate) original: std::sync::Arc<File>,
}

pub(crate) fn record(tx: &Sender<ShellEvent>, project: Option<&str>, action: FsUndo) {
    let Some(project) = project else { return };
    register(tx, project, Record::capture(project.into(), action));
}

pub(crate) fn register(tx: &Sender<ShellEvent>, project: &str, result: io::Result<Record>) {
    match result {
        Ok(record) => {
            let _ = tx.try_send(ShellEvent::Ed(EdEvent::PushFsUndo(record)));
        }
        Err(_) => block(
            tx,
            Some(project),
            "This change could not be saved for undo. Undo stops here.",
        ),
    }
}

pub(crate) fn block(tx: &Sender<ShellEvent>, project: Option<&str>, reason: &'static str) {
    if let Some(project) = project {
        let record = Record {
            project: project.into(),
            action: FsUndo::Blocked(reason),
            object: None,
        };
        let _ = tx.try_send(ShellEvent::Ed(EdEvent::PushFsUndo(record)));
    }
}
