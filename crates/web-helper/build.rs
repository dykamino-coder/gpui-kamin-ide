//! Ресурсы Windows помощника: та же иконка, но СВОЁ описание — по нему
//! диспетчер задач подписывает строки дочерних процессов CEF.

#![allow(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "Cargo build script emits directives and build diagnostics"
)]

#[cfg(windows)]
#[path = "../windows_resources.rs"]
mod windows_resources;

fn main() {
    #[cfg(windows)]
    windows_resources::set("../shell/assets/app/kaminide-web.ico", "KaminADE Web", None);
}
