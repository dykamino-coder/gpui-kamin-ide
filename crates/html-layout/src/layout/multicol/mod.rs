//! Многоколоночная раскладка (css-multicol-1): контейнер и его дети, стопка колонок с
//! балансировкой и разбиением фрагментов, текстовый поток колонок, спаннеры, правила
//! зазоров, мера коробки до сборки (`measure`) и экспорт базовых линий содержимого по тем
//! же фрагментам, что и отрисовка.

mod column_baselines;
pub mod column_flow;
mod column_measure;
test_pub_mod! { mod column_regrow; }
test_pub_mod! { pub(crate) mod column_stack; }
pub mod container;
test_pub_mod! { mod deferred; }
pub mod dimensions;
pub mod gap_rules;
pub mod measure;
pub mod spanner;
test_pub_mod! { pub(crate) mod stack_child; }
#[cfg(all(test, feature = "work-counters"))]
pub(crate) mod work_frame;
