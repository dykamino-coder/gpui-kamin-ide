//! KaminIDE patch: read Shell file drops once, while the source owns the drag.
//! A format advertisement alone does not guarantee usable paths.
use gpui::ExternalPaths;
use gpui_util::ResultExt;
use windows::Win32::{
    Foundation::S_OK,
    System::{
        Com::{DVASPECT_CONTENT, FORMATETC, IDataObject, STGMEDIUM, TYMED_HGLOBAL},
        Ole::{CF_HDROP, ReleaseStgMedium},
    },
    UI::Shell::HDROP,
};

struct Medium(STGMEDIUM);

impl Drop for Medium {
    fn drop(&mut self) {
        // GetData transferred one medium, including any custom release owner.
        unsafe { ReleaseStgMedium(&mut self.0) }
    }
}

pub(super) fn read(data: &IDataObject) -> Option<ExternalPaths> {
    let format = FORMATETC {
        cfFormat: CF_HDROP.0,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
        ..Default::default()
    };
    // Only the HGLOBAL arm can be used as an HDROP. Keep it alive until
    // DragQueryFileW has copied all paths, including on an empty selection.
    unsafe {
        if data.QueryGetData(&format) != S_OK {
            return None;
        }
        let medium = Medium(data.GetData(&format).log_err()?);
        if medium.0.tymed != format.tymed || medium.0.u.hGlobal.is_invalid() {
            return None;
        }
        let mut paths = ExternalPaths(Default::default());
        crate::with_file_names(HDROP(medium.0.u.hGlobal.0), |name| {
            paths.0.push(name.into())
        });
        (!paths.0.is_empty()).then_some(paths)
    }
}

#[cfg(test)]
mod tests {
    use super::super::DropTarget;
    use std::{fs, path::PathBuf};
    use windows::{
        Win32::{
            System::{
                Com::IDataObject,
                Ole::{DROPEFFECT_COPY, DROPEFFECT_NONE, OleInitialize, OleUninitialize},
            },
            UI::Shell::{
                BHID_DataObject, ILCreateFromPathW, ILFree, SHCreateDataObject,
                SHCreateShellItemArrayFromIDLists,
            },
        },
        core::HSTRING,
    };

    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_file(self.0.join("résumé Ω.txt"));
            let _ = fs::remove_dir(self.0.join("資料 QA"));
            let _ = fs::remove_dir(&self.0);
            unsafe { OleUninitialize() };
        }
    }

    #[test]
    fn shell_selection_contains_file_and_folder_and_expires_after_drop() {
        let root = std::env::temp_dir().join(format!("gpui-ole-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        unsafe { OleInitialize(None) }.unwrap();
        let fixture = Fixture(root);
        let file = fixture.0.join("résumé Ω.txt");
        let folder = fixture.0.join("資料 QA");
        fs::write(&file, "test").unwrap();
        fs::create_dir(&folder).unwrap();
        let ids = [&file, &folder].map(|p| {
            let id = unsafe { ILCreateFromPathW(&HSTRING::from(p.as_os_str())) };
            assert!(!id.is_null());
            id.cast_const()
        });
        let items = unsafe { SHCreateShellItemArrayFromIDLists(&ids) };
        for id in ids {
            unsafe { ILFree(Some(id)) };
        }
        let selection: IDataObject =
            unsafe { items.unwrap().BindToHandler(None, &BHID_DataObject) }.unwrap();
        let target = DropTarget::default();
        let paths = target.enter(&selection).unwrap();
        // Explorer expands short names such as RUNNER~1 in the temporary directory.
        let resolved: Vec<_> = paths
            .paths()
            .iter()
            .map(|p| fs::canonicalize(p).unwrap())
            .collect();
        assert_eq!(
            resolved,
            [file, folder].map(|p| fs::canonicalize(p).unwrap())
        );
        assert_eq!(target.effect(), DROPEFFECT_COPY);
        assert!(target.finish());
        assert_eq!(target.effect(), DROPEFFECT_NONE);
        assert!(!target.finish());

        let empty: IDataObject = unsafe { SHCreateDataObject(None, None, None) }.unwrap();
        assert!(target.enter(&empty).is_none());
        assert_eq!(target.effect(), DROPEFFECT_NONE);
        assert!(!target.finish());
    }
}
