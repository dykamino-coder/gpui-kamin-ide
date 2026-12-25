//! Ватчдог экземпляров: создание, JS и первый кадр имеют общий конечный бюджет.
pub(crate) fn tick() {
    super::browsers::watchdog();
}
