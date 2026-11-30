//! Мера многоколоночника до сборки элементов: план рядов и потолка баланса,
//! строчный размер колонки, высота хвостового ряда после спаннера, подготовка и
//! замер детей стопки колонок. Сборку элементов из этих мер ведёт `render`.

test_pub_mod! { mod children; }
mod floats;
test_pub_mod! { mod independent_kid; }
test_pub_mod! { pub(crate) mod laid; }
pub(crate) mod native_float;
mod prepared;
mod rows;
pub(crate) use prepared::prepared;
pub mod stack_plan;
mod tail;
mod width;

use children::measure_children;
use floats::block_floats;
pub use rows::{RowPlan, row_plan, row_plan_in};
#[test_pub]
pub(crate) use stack_plan::plan_at;
pub use stack_plan::{StackPlan, stack_plan};
pub(crate) use tail::RowExtent;
pub use tail::{SpannerRow, tail_rest_height};
pub(crate) use width::kid_layout_w;
use width::{column_layout_width, column_measure_width};

#[cfg(test)]
mod native_dispatch_tests;
