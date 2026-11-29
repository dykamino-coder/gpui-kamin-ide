//! Состояние документа целиком (`DocState`): нижние данные значений
//! (`crate::values`) и состояния фаз раскладки и текста этого документа, плюс
//! обёртка поддерева, отмечающая документ покрашенным (`Scoped`).

mod phases;
mod scoped;

pub use phases::DocState;
pub use scoped::Scoped;

#[cfg(test)]
mod property_registry;

#[cfg(test)]
mod readiness;

#[cfg(test)]
mod synthetic_ids;

#[cfg(test)]
mod traversal;
