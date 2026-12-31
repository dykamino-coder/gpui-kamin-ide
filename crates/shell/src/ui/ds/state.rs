//! Состояние семплов дизайн-системы и его действия.

/// Уникальный суффикс id тоста семпла (в оригинале — `Date.now()`).
pub(crate) fn next_id() -> u64 {
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}
/// Состояние интерактивных семплов Design-панели (живёт в RootView).
#[derive(Clone)]
pub struct DesignState {
    pub search: Option<gpui::Entity<gpui_component::input::InputState>>,
    pub query: String,
    pub group: &'static str,
    pub index_page: usize,
    pub index_detail: Option<usize>,
    pub proof: Option<&'static str>,
    pub replay: usize,
    pub preview_islands: bool,
    pub row: usize,
    /// `DropdownRow`: открыт ли список тем.
    pub dropdown_open: bool,
    /// `DropdownRow`: выбранный пункт (id), начальный — "dark".
    pub picked: String,
    /// `CheckboxDropdownRow`: A/B/C, начальные true/false/true.
    pub checks: [bool; 3],
    /// `TreeRow`: раскрытые узлы семпла (`useState`, начальные src + src/host).
    pub tree_expanded: std::collections::HashSet<String>,
    /// `TreeRow`: выбранный узел семпла.
    pub tree_selected: String,
    /// `TabStripRow`: активный таб семпла (`useState("terminal")`).
    pub strip_tab: String,
    /// `IconColumnRow`: активная плитка семпла (`useState("projects")`).
    pub column_tile: String,
}
/// Что кликнули в семплах (маршрутизируется в RootView).
#[derive(Clone)]
pub enum DesignAction {
    RefreshMeasurements,
    ClearMeasurements,
    Proof(&'static str),
    IndexPage(usize),
    IndexDetail(usize),
    Group(&'static str),
    PreviewIslands(bool),
    Replay,
    Segment(usize),
    Row(usize),
    ToggleDropdown,
    Pick(String),
    ToggleCheck(usize),
    /// Клик по строке семпл-дерева: id + это папка (тогда ещё и раскрытие).
    TreeClick(String, bool),
    /// Клик по табу горизонтального стрипа-семпла.
    PickStripTab(String),
    /// Клик по плитке колонки-семпла.
    PickColumnTile(String),
}

impl DesignState {
    pub(crate) fn close_details(&mut self) {
        self.index_detail = None;
        self.proof = None;
    }

    pub(crate) fn toggle_details(&mut self, index: usize) {
        self.index_detail = (self.index_detail != Some(index)).then_some(index);
        self.proof = None;
    }

    pub(crate) fn toggle_proof(&mut self, key: &'static str) {
        self.proof = (self.proof != Some(key)).then_some(key);
    }
}
