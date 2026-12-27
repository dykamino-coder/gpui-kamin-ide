//! Only the shell process boundary needs access to OS configuration.
use std::{
    env::VarError,
    ffi::{OsStr, OsString},
};

#[allow(
    clippy::disallowed_methods,
    reason = "Read shell configuration at the OS boundary"
)]
pub(crate) fn var(key: impl AsRef<OsStr>) -> Result<String, VarError> {
    std::env::var(key)
}

#[allow(
    clippy::disallowed_methods,
    reason = "Read OS settings without requiring Unicode"
)]
pub(crate) fn var_os(key: impl AsRef<OsStr>) -> Option<OsString> {
    std::env::var_os(key)
}
