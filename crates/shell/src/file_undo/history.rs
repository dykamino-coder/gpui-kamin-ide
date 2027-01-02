//! Номер команды сохраняется и при неудаче записи обратного действия.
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

pub(crate) fn record(tx: &Sender<ShellEvent>, project: Option<&str>, order: u64, action: FsUndo) {
    let Some(project) = project else { return };
    register(tx, project, order, Record::capture(project.into(), action));
}

fn register(tx: &Sender<ShellEvent>, project: &str, order: u64, result: io::Result<Record>) {
    let mut record = result.unwrap_or_else(|_| Record {
        order,
        project: project.into(),
        action: FsUndo::Blocked("This change could not be saved for undo."),
        object: None,
    });
    record.order = order;
    let _ = tx.try_send(ShellEvent::Ed(EdEvent::PushFsUndo(record)));
}
pub(crate) fn created(
    tx: &smol::channel::Sender<ShellEvent>,
    project: Option<&str>,
    order: u64,
    path: &Path,
    file: File,
) {
    let Some(project) = project else { return };
    let capture = || -> io::Result<Record> {
        let action = FsUndo::Create(path.display().to_string());
        let props = file.metadata()?;
        let empty = if props.is_dir() {
            fs::read_dir(path)?.next().is_none()
        } else {
            props.len() == 0
        };
        if !empty || disk_entry::info(&file)? != disk_entry::info(&open(path)?)? {
            return Err(io::Error::other(
                "Created item changed before undo registration",
            ));
        }
        let revision = Some(revision(path)?);
        Ok(Record {
            order,
            project: project.into(),
            action,
            object: Some(Object::capture(&file, revision)?),
        })
    };
    register(tx, project, order, capture());
}
