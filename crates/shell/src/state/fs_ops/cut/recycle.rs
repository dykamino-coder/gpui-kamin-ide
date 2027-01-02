//! Shell сообщает путь конкретной записи в PostDeleteItem. Если Windows
//! предлагает удалить навсегда, прерываем операцию ещё до удаления.
use std::{
    ffi::OsString,
    io,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};
use windows::{
    Win32::{Foundation::E_ABORT, System::Com::*, UI::Shell::*},
    core::{HRESULT, HSTRING, PCWSTR, Ref, Result, implement},
};

pub(crate) fn put(path: &Path) -> io::Result<()> {
    send(path).map(drop)
}

pub(in super::super) fn send(path: &Path) -> io::Result<Option<PathBuf>> {
    let path = std::path::absolute(path)?;
    let saved = Arc::new(OnceLock::new());
    recycle(&HSTRING::from(path.as_path()), saved.clone()).map_err(io::Error::other)?;
    if let Some(bin) = saved.get() {
        return Ok(Some(bin.clone()));
    }
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        _ => Err(io::Error::other("Could not confirm recycling")),
    }
}

fn recycle(path: &HSTRING, saved: Arc<OnceLock<PathBuf>>) -> Result<()> {
    // SAFETY: отдельный рабочий поток. Интерфейсы освобождаются до
    // CoUninitialize, в том числе при ошибке или отмене.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = (|| {
            let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
            op.SetOperationFlags(
                FOF_NO_UI
                    | FOF_NO_CONNECTED_ELEMENTS
                    | FOFX_RECYCLEONDELETE
                    | FOFX_EARLYFAILURE
                    | FOF_ALLOWUNDO,
            )?;
            let item: IShellItem = SHCreateItemFromParsingName(path, None)?;
            let sink: IFileOperationProgressSink = OnlyRecycle(saved).into();
            op.DeleteItem(&item, &sink)?;
            op.PerformOperations()?;
            if op.GetAnyOperationsAborted()?.as_bool() {
                return Err(E_ABORT.into());
            }
            Ok(())
        })();
        CoUninitialize();
        result
    }
}

#[implement(IFileOperationProgressSink)]
struct OnlyRecycle(Arc<OnceLock<PathBuf>>);

fn check(flags: u32) -> Result<()> {
    if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
        Err(E_ABORT.into())
    } else {
        Ok(())
    }
}

type Item<'a> = Ref<'a, IShellItem>;
macro_rules! unused_callbacks {
    ($($name:ident($($ty:ty),*);)*)=>{$(fn $name(&self,$(_: $ty),*)->Result<()>{Ok(())})*};
}
#[allow(non_snake_case)]
impl IFileOperationProgressSink_Impl for OnlyRecycle_Impl {
    fn PreDeleteItem(&self, flags: u32, _: Item<'_>) -> Result<()> {
        check(flags)
    }
    fn PostDeleteItem(&self, _: u32, _: Item<'_>, status: HRESULT, new: Item<'_>) -> Result<()> {
        if status.is_ok()
            && let Some(item) = new.as_ref()
        {
            // SAFETY: копируем строку до освобождения памяти Shell.
            unsafe {
                if let Ok(name) = item.GetDisplayName(SIGDN_FILESYSPATH) {
                    let path = OsString::from_wide(name.as_wide());
                    CoTaskMemFree(Some(name.0.cast()));
                    let _ = self.0.set(path.into());
                }
            }
        }
        Ok(())
    }
    unused_callbacks! {
        StartOperations();
        FinishOperations(HRESULT);
        PreRenameItem(u32,Item<'_>,&PCWSTR);
        PostRenameItem(u32,Item<'_>,&PCWSTR,HRESULT,Item<'_>);
        PreMoveItem(u32,Item<'_>,Item<'_>,&PCWSTR);
        PostMoveItem(u32,Item<'_>,Item<'_>,&PCWSTR,HRESULT,Item<'_>);
        PreCopyItem(u32,Item<'_>,Item<'_>,&PCWSTR);
        PostCopyItem(u32,Item<'_>,Item<'_>,&PCWSTR,HRESULT,Item<'_>);
        PreNewItem(u32,Item<'_>,&PCWSTR);
        PostNewItem(u32,Item<'_>,&PCWSTR,&PCWSTR,u32,HRESULT,Item<'_>);
        UpdateProgress(u32,u32);
        ResetTimer();
        PauseTimer();
        ResumeTimer();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_permanent_delete_before_shell_operates() {
        assert!(check(0).is_err());
        assert!(check(TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32).is_ok());
    }
}
