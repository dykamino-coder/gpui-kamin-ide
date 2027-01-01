//! Ресурсы Windows для инсталлера: иконка и поля версии.
//!
//! Без них Проводник рисует у `KaminIDE_<ver>_x64-setup.exe` пустой лист вместо
//! логотипа, а «Свойства» показывают голое имя файла. У NSIS иконка бралась из
//! его собственной директивы — при переезде на свой распаковщик она пропала.
//! Иконка та же, что у шелла: файл лежит в его крейте, второй копии не заводим.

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
    windows_resources::set(
        "../shell/assets/app/kaminide-setup.ico",
        "KaminADE Setup",
        None,
    );
}
