//! Конструктор и настройки `VerticalText`: порядок колонок (`vertical-lr`), сторона поворота
//! (`sideways-lr`), метрики первой строки для базовой по оси x, ключ двухкадрового замера,
//! заявка высоты потолком или пределом, мера по минимальному содержимому для ячейки таблицы
//! и ограничение строчного размера ортогонального потока.
use crate::text::vertical::VerticalText;
use gpui::{AnyElement, Pixels};

impl VerticalText {
    pub fn new(child: AnyElement) -> Self {
        use crate::hooks::IntoHooked;
        let root = std::rc::Rc::default();
        VerticalText {
            paint_context: Default::default(),
            inline_measure: None,
            child: crate::text::paragraph::probes::LayoutTap {
                child,
                slot: std::rc::Rc::clone(&root),
            }
            .hooked(),
            root,
            flat_overflow: None,
            natural: gpui::Size::default(),
            fit_limit: None,
            inline_constraint: None,
            inline_keyword: None,
            claim_cap: None,
            key: None,
            ccw: false,
            col_min: false,
            lr: false,
            first_line: None,
            layout_id: None,
            turn: None,
            doc: None,
        }
    }

    /// Share measurements with the document that built this paragraph.
    pub fn measure_context(mut self, cx: &crate::layout::cx::LayoutCx) -> Self {
        self.paint_context = cx.deferred.vertical_paint.clone();
        self.inline_measure = cx.inline.inline_measure.clone();
        self
    }

    /// Строки поданы снизу вверх (`vertical-lr`): первая — левая колонка.
    pub fn lines_left_first(mut self, on: bool) -> Self {
        self.lr = on;
        self
    }

    /// Метрики первой строки — для базовой линии по оси x (см. `first_line`).
    pub fn first_line(
        mut self,
        font: gpui::Font,
        size: Pixels,
        line_height: Option<Pixels>,
        central: bool,
    ) -> Self {
        self.first_line = Some((font, size, line_height, central));
        self
    }

    /// Поворот против часовой стрелки (`sideways-lr`).
    pub fn counter_clockwise(mut self, on: bool) -> Self {
        self.ccw = on;
        self
    }

    /// Включить двухкадровый замер: заявка ширины уточняется фактом
    /// прошлого кадра (перенос строк меняет число колонок).
    pub fn keyed(mut self, key: u64, cx: &crate::layout::cx::LayoutCx) -> Self {
        self.key = Some(cx.paragraph().vertical.next_key(key));
        self.doc = Some(cx.doc().clone());
        self
    }

    /// Заявить и высоту — потолком родителя, только при ПОЛНОМ зажиме
    /// (строка длиннее потолка): короче потолка коробка прижимается к
    /// содержимому сама, а заявка ломала поток соседей.
    pub fn claiming_height(mut self, cap: Pixels) -> Self {
        self.claim_cap = Some(cap);
        self
    }

    /// Заявить высоту коробки, когда строка не длиннее предела: переносу
    /// такая заявка не мешает (переносить нечего), а замер становится
    /// честным для гибких родителей.
    pub fn fit_within(mut self, limit: Pixels) -> Self {
        self.fit_limit = Some(limit);
        self
    }

    /// Мерить содержимое по МИНИМАЛЬНОМУ вдоль строки (см. поле `col_min`).
    pub fn inline_constraint(
        mut self,
        constraint: crate::style::computed::orthogonal::InlineConstraint,
    ) -> Self {
        self.inline_constraint = Some(constraint);
        self
    }

    pub fn column_min(mut self, on: bool) -> Self {
        self.col_min = on;
        self
    }

    pub fn inline_keyword(
        mut self,
        keyword: Option<crate::style::computed::orthogonal::InlineKeyword>,
    ) -> Self {
        self.inline_keyword = keyword;
        self
    }
}
