//! Only the shell process boundary needs access to OS configuration.
use std::{
    env::VarError,
    ffi::{OsStr, OsString},
};

pub(crate) fn var(key: impl AsRef<OsStr>) -> Result<String, VarError> {
    var_os(key)
        .ok_or(VarError::NotPresent)?
        .into_string()
        .map_err(VarError::NotUnicode)
}

#[allow(
    clippy::disallowed_methods,
    reason = "Read OS settings without requiring Unicode"
)]
pub(crate) fn var_os(key: impl AsRef<OsStr>) -> Option<OsString> {
    // Some callers, including migration, do not go through host::paths.
    // Never mutate the shared process environment from a test thread.
    #[cfg(test)]
    if let Some(name) = key.as_ref().to_str() {
        let folder = match name.to_ascii_uppercase().as_str() {
            "LOCALAPPDATA" => Some("local-app-data"),
            "APPDATA" => Some("roaming-app-data"),
            "HOME" | "USERPROFILE" => Some("home"),
            _ => None,
        };
        if let Some(folder) = folder {
            return Some(crate::test_temp::dir(folder).into_os_string());
        }
    }
    std::env::var_os(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_temp::dir;

    #[test]
    fn profile_paths_are_private_even_outside_host_paths() {
        for (key, folder) in [
            ("LocalAppData", "local-app-data"),
            ("APPDATA", "roaming-app-data"),
            ("USERPROFILE", "home"),
            ("home", "home"),
        ] {
            assert_eq!(var_os(key).unwrap(), dir(folder).as_os_str());
            assert_eq!(std::path::Path::new(&var(key).unwrap()), dir(folder));
        }
        let (data, cache) = crate::host::paths::data_dirs();
        assert!(data.starts_with(dir("local-app-data")));
        assert!(cache.starts_with(dir("local-app-data")));
    }
}
