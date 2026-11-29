//! Блочные поля ребёнка стопки фрагментов до её укладки.

/// Схлопнутые блочные поля ребёнка стопки в CSS px: стопка кладёт их сама и
/// усекает у разрыва (css-break-3 §5.2), копия коробки идёт без них. Высоту и
/// точки разрыва ребёнка даёт раскладка его копии, а не этот тип.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[test_pub(fields)]
pub struct FlowMargins {
    #[test_pub]
    pub(crate) margin_top: f32,
    #[test_pub]
    pub(crate) margin_bottom: f32,
}
