//! Use the same Shell FileOperation service as trash::delete, with a veto
//! on permanent deletion. A warning alone can offer a destructive fallback.
use std::{io, path::Path};
use windows::{
    Win32::{Foundation::E_ABORT, System::Com::*, UI::Shell::*},
    core::{HRESULT, HSTRING, PCWSTR, Ref, Result, implement},
};

pub(in super::super) fn put(path: &Path) -> io::Result<()> {
    let path = std::path::absolute(path)?;
    recycle(&HSTRING::from(path.as_path())).map_err(io::Error::other)?;
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        _ => Err(io::Error::other("Could not confirm recycling")),
    }
}

fn recycle(path: &HSTRING) -> Result<()> {
    // SAFETY: this is a dedicated paste worker. Balance COM after releasing
    // all interfaces, including on a failed or aborted operation.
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
            let sink: IFileOperationProgressSink = OnlyRecycle.into();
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
struct OnlyRecycle;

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
    unused_callbacks! {
        StartOperations();
        FinishOperations(HRESULT);
        PreRenameItem(u32,Item<'_>,&PCWSTR);
        PostRenameItem(u32,Item<'_>,&PCWSTR,HRESULT,Item<'_>);
        PreMoveItem(u32,Item<'_>,Item<'_>,&PCWSTR);
        PostMoveItem(u32,Item<'_>,Item<'_>,&PCWSTR,HRESULT,Item<'_>);
        PreCopyItem(u32,Item<'_>,Item<'_>,&PCWSTR);
        PostCopyItem(u32,Item<'_>,Item<'_>,&PCWSTR,HRESULT,Item<'_>);
        PostDeleteItem(u32,Item<'_>,HRESULT,Item<'_>);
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
