//! Пролог кадра: что RootView делает ДО сборки дерева элементов.
//!
//! Порядок вызовов в render прежний; каждый блок живёт в своём файле

pub mod editor;
pub mod focus;
pub mod inputs;
pub mod overlay;
pub mod panels;
pub(crate) mod reload;
pub mod webviews;

#[cfg(test)]
mod webview_audit_tests;
