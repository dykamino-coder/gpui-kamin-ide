//! Кто владеет пунктом «Open with KaminIDE»: только копия из папки установки.

use super::owns_context_menu;
use std::path::Path;

const INSTALLED: &str = r"C:\Users\u\AppData\Local\Programs\KaminIDE-GPUI";

fn owns(exe: &str, dir: Option<&str>) -> bool {
    owns_context_menu(Path::new(exe), dir.map(Path::new))
}

#[test]
fn установленная_копия_владеет_меню() {
    assert!(owns(
        r"C:\Users\u\AppData\Local\Programs\KaminIDE-GPUI\kaminide-gpui.exe",
        Some(INSTALLED)
    ));
}

#[test]
fn тот_же_путь_в_другой_записи_тоже_установка() {
    assert!(owns(
        r"\\?\c:\users\U\appdata\local\programs\kaminide-gpui\kaminide-gpui.exe",
        Some(r"C:/Users/u/AppData/Local/Programs/KaminIDE-GPUI/")
    ));
}

#[test]
fn тестовый_или_портативный_запуск_меню_не_трогает() {
    // Распакованный тестовый экземпляр перехватывал меню владельца.
    assert!(!owns(
        r"C:\diag\agents\cbx\empty\x\kaminide-gpui.exe",
        Some(INSTALLED)
    ));
    assert!(!owns(
        r"C:\Users\u\AppData\Local\Programs\KaminIDE-GPUI\sub\kaminide-gpui.exe",
        Some(INSTALLED)
    ));
}

#[test]
fn без_установки_владельца_нет() {
    assert!(!owns(r"C:\dev\target\agent\kaminide-gpui.exe", None));
    assert!(!owns(r"C:\dev\kaminide-gpui.exe", Some("")));
}
