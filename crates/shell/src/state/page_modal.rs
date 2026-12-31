//! Владелец окна — первая страница, попросившая показ. Создание само по себе
//! не заслоняет окно и не занимает место перед уже готовыми вопросами.
use serde_json::Value;
use std::collections::{HashMap, VecDeque};

#[derive(Default)]
pub(crate) struct Pages {
    pub pages: HashMap<String, Page>,
    order: VecDeque<String>,
}

pub(crate) struct Page {
    pub owner: String,
    pub title: String,
    pub closable: bool,
    pub size: Option<[f32; 2]>,
    pub force: bool,
    pub escaping: bool,
}

impl Pages {
    pub fn front(&self) -> Option<&str> {
        self.order.front().map(String::as_str)
    }

    pub fn remove(&mut self, id: &str) {
        self.pages.remove(id);
        self.order.retain(|key| key != id);
    }

    pub fn apply(&mut self, channel: &str, value: &Value) -> bool {
        let (Some(id), Some(owner)) = (value["id"].as_str(), value["owner"].as_str()) else {
            return false;
        };
        if channel == "kamin:webview:create" && value["kind"] == "modal" {
            self.remove(id);
            self.pages.insert(
                id.to_owned(),
                Page {
                    owner: owner.to_owned(),
                    title: String::new(),
                    closable: true,
                    size: None,
                    force: false,
                    escaping: false,
                },
            );
        }
        let Some(page) = self.pages.get_mut(id) else {
            return false;
        };
        if page.owner != owner {
            return true;
        }
        match channel {
            "kamin:webview:create" | "kamin:webview:modal" => {
                page.title = value["title"].as_str().unwrap_or_default().to_owned();
                page.closable = value["closable"] != false;
                if page.closable {
                    page.force = false;
                }
                if let (Some(w), Some(h)) = (value["width"].as_f64(), value["height"].as_f64())
                    && w >= 1.0
                    && h >= 1.0
                {
                    if page.size.is_none() {
                        self.order.push_back(id.to_owned());
                    }
                    page.size = Some([w as f32, h as f32]);
                }
            }
            "kamin:webview:dispose" => self.remove(id),
            _ => {}
        }
        true
    }
}

impl Page {
    pub fn fit(&self, width: f32, height: f32) -> [f32; 2] {
        let [w, h] = self.size.unwrap_or([640., 480.]);
        // Место для аварийного закрытия есть и до первого нажатия Escape.
        [
            w.min((width - 32.).max(1.)).floor(),
            h.min((height - 96.).max(1.)).floor(),
        ]
    }
    pub fn dismiss(&mut self, forced: bool) -> bool {
        self.escaping = false;
        if self.closable || forced {
            return true;
        }
        self.force = true;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn order_is_first_show_not_creation_or_resize() {
        let mut queue = Pages::default();
        for id in ["a", "b"] {
            assert!(queue.apply(
                "kamin:webview:create",
                &json!({"id":id,"owner":id,"kind":"modal"})
            ));
        }
        assert_eq!(queue.front(), None);
        for id in ["b", "a", "b"] {
            queue.apply(
                "kamin:webview:modal",
                &json!({"id":id,"owner":id,"width":730,"height":640,"closable":false}),
            );
        }
        assert_eq!(queue.front(), Some("b"));
        let b = queue.pages.get_mut("b").unwrap();
        let before = b.fit(600., 530.);
        assert!(!b.dismiss(false));
        assert!(b.force);
        assert_eq!(before, b.fit(600., 530.));
        assert!(b.dismiss(true));
        queue.apply("kamin:webview:dispose", &json!({"id":"b","owner":"old"}));
        assert_eq!(queue.front(), Some("b"));
        queue.remove("b");
        assert_eq!(queue.front(), Some("a"));
        queue.remove("a");
        assert_eq!(queue.front(), None);
    }
}
