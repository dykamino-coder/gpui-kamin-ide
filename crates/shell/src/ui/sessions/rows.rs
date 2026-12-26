//! Строки списка PROJECTS с заранее известным местом.
//!
//! Высоты строк постоянны, поэтому место каждой считается без раскладки, а
//! элементы строятся только у видимой области. Раньше каждый кадр окна
//! раскладывал строки всех открытых чатов: при 925 чатах это 7000 узлов и
//! 150-200 мс, и всё это время страницы не получали данные.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use kamin_metrics as m;
use kamin_model::{Project, Session, SessionsSnapshot};

/// Промежуток между строками сессий одной группы.
const ROW_GAP: f32 = 2.;
/// Высота строки «No sessions yet.».
const NOTE_HEIGHT: f32 = 22.;
/// Строки за краем видимой области: Tab переходит на соседнюю строку, а она
/// должна существовать до прокрутки.
const OVERSCAN: usize = 4;

pub(crate) enum Item<'a> {
    Header {
        name: String,
        project: &'a Project,
        total: usize,
        collapsed: bool,
    },
    NoSessions,
    Session(&'a Session),
}

pub(crate) struct Placed<'a> {
    pub top: f32,
    pub height: f32,
    pub item: Item<'a>,
}

/// Строки списка сверху вниз и их общая высота.
#[derive(Default)]
pub(crate) struct Rows<'a> {
    pub placed: Vec<Placed<'a>>,
    pub height: f32,
}

impl<'a> Rows<'a> {
    pub fn new(snap: &'a SessionsSnapshot, expanded: &HashSet<String>) -> Self {
        let mut by_project: HashMap<&str, (Vec<&Session>, Vec<&Session>)> = HashMap::new();
        for s in &snap.sessions {
            let (open, closed) = by_project.entry(&s.project_id).or_default();
            if s.open { open } else { closed }.push(s);
        }
        let mut groups: Vec<_> = snap
            .projects
            .iter()
            .map(|project| {
                let (open, closed) = by_project.remove(project.id.as_str()).unwrap_or_default();
                let name = project_name(project.folder_path.as_deref());
                // Порядок групп (решение владельца, 2026-10-13): «No folder»
                // всегда первой, затем группы с активной сессией, затем по
                // алфавиту имени; при равенстве — по времени создания
                // (порядок хоста не гарантирован)
                let key = (
                    project.folder_path.is_some(),
                    open.is_empty(),
                    name.to_lowercase(),
                );
                (key, name, project, open, closed)
            })
            .collect();
        groups.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then(a.2.created_at.total_cmp(&b.2.created_at))
        });
        let mut rows = Self::default();
        for (_, name, project, mut open, mut closed) in groups {
            // Активные — в порядке СОЗДАНИЯ (`sessions.ts:65`: «selecting a
            // session must NOT reorder the list»); неактивные — по дате,
            // свежие сверху.
            open.sort_by(|a, b| a.created_at.total_cmp(&b.created_at));
            closed.sort_by(|a, b| b.last_opened.total_cmp(&a.last_opened));
            let collapsed = !expanded.contains(&project.id);
            let total = open.len() + closed.len();
            rows.push(
                m::SIDEBAR_HEADER_HEIGHT,
                Item::Header {
                    name,
                    project,
                    total,
                    collapsed,
                },
            );
            // Свёрнутая (по умолчанию) группа показывает только активные
            // сессии, раскрытая — ещё и неактивные под ними; «No sessions
            // yet.» — только у раскрытого полностью пустого проекта
            // (решение владельца, 2026-10-13)
            if collapsed {
                closed.clear();
            } else if total == 0 {
                rows.push(NOTE_HEIGHT, Item::NoSessions);
            }
            for (at, s) in open.into_iter().chain(closed).enumerate() {
                if at > 0 {
                    rows.height += ROW_GAP;
                }
                rows.push(m::SIDEBAR_ROW_HEIGHT, Item::Session(s));
            }
        }
        rows
    }

    fn push(&mut self, height: f32, item: Item<'a>) {
        self.placed.push(Placed {
            top: self.height,
            height,
            item,
        });
        self.height += height;
    }

    /// Строки, которые нужны кадру. `scrolled` — прокрутка от верха,
    /// `viewport` — высота не меньше видимой области списка. Сессии `keep`
    /// (в фокусе, в переименовании) остаются и за её пределами вместе с
    /// соседями: иначе прокрутка колесом оборвала бы ввод и обход Tab.
    pub fn needed(&self, scrolled: f32, viewport: f32, keep: &[&str]) -> Vec<&Placed<'a>> {
        // После сворачивания группы прокрутка может указывать за конец
        // списка: раскладка исправит её этим же кадром.
        let from = scrolled.min(self.height - viewport).max(0.);
        let to = scrolled.max(0.) + viewport;
        let first = self.placed.partition_point(|r| r.top + r.height <= from);
        let end = self.placed.partition_point(|r| r.top < to);
        let mut spans = vec![self.around(first..end)];
        if !keep.is_empty() {
            for (at, row) in self.placed.iter().enumerate() {
                if matches!(row.item, Item::Session(s) if keep.contains(&s.id.as_str())) {
                    spans.push(self.around(at..at + 1));
                }
            }
        }
        self.placed
            .iter()
            .enumerate()
            .filter(|(at, _)| spans.iter().any(|span| span.contains(at)))
            .map(|(_, row)| row)
            .collect()
    }

    fn around(&self, rows: Range<usize>) -> Range<usize> {
        rows.start.saturating_sub(OVERSCAN)..(rows.end + OVERSCAN).min(self.placed.len())
    }
}

/// Имя группы: последняя компонента пути папки или «No folder».
pub fn project_name(folder_path: Option<&str>) -> String {
    folder_path
        .map(|f| {
            f.replace('\\', "/")
                .rsplit('/')
                .next()
                .unwrap_or(f)
                .to_string()
        })
        .unwrap_or_else(|| "No folder".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(open: usize) -> SessionsSnapshot {
        let sessions: Vec<_> = (0..open)
            .map(|i| {
                serde_json::json!({
                    "id": format!("s{i}"), "projectId": "p", "name": "chat",
                    "open": true, "lastOpened": 0, "createdAt": i
                })
            })
            .collect();
        serde_json::from_value(serde_json::json!({
            "projects": [{"id": "p", "folderPath": null, "createdAt": 0},
                         {"id": "empty", "folderPath": "C:/empty", "createdAt": 0}],
            "sessions": sessions, "activeSessionId": null
        }))
        .unwrap()
    }

    fn ids<'a>(rows: &[&'a Placed<'a>]) -> Vec<&'a str> {
        rows.iter()
            .filter_map(|r| match r.item {
                Item::Session(s) => Some(s.id.as_str()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_frame_builds_as_many_rows_for_a_thousand_chats_as_for_a_hundred() {
        let (few, many) = (snapshot(100), snapshot(1000));
        let none = HashSet::new();
        let built = |snap| Rows::new(snap, &none).needed(1000., 720., &[]).len();
        assert_eq!(built(&few), built(&many));
        assert!(built(&many) < 32, "{}", built(&many));
    }

    #[test]
    fn rows_cover_the_viewport_at_every_offset() {
        let snap = snapshot(200);
        let rows = Rows::new(&snap, &HashSet::from(["empty".into()]));
        let last = rows.height - 300.;
        for scrolled in [0., 1., 33., 35., 1234.5, last] {
            let built = rows.needed(scrolled, 300., &[]);
            assert!(built[0].top <= scrolled);
            let bottom = built.last().unwrap();
            assert!(bottom.top + bottom.height >= scrolled + 300., "{scrolled}");
        }
        // Прокрутка за концом списка: видны его последние строки.
        let built = rows.needed(rows.height + 5000., 300., &[]);
        assert!(built[0].top <= last && matches!(built.last().unwrap().item, Item::NoSessions));
    }

    #[test]
    fn a_kept_chat_stays_with_its_neighbours_in_list_order() {
        let snap = snapshot(500);
        let rows = Rows::new(&snap, &HashSet::new());
        let built = rows.needed(0., 100., &["s300"]);
        let ids = ids(&built);
        assert!(ids.ends_with(&["s299", "s300", "s301", "s302", "s303", "s304"]));
        assert!(built.windows(2).all(|w| w[0].top < w[1].top));
        assert!(!ids.contains(&"s200"));
    }
}
