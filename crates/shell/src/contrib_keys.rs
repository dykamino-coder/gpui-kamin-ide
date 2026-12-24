//! Contributed keybindings (registry.keybindings): движок сопоставления —
//! VS Code «key» (Windows-поле, "ctrl+shift+p") нормализуется и матчится
//! с gpui Keystroke на root on_key_down; совпадение → kamin:command:execute.
//! A binding with a `when` clause runs only while the clause is true
//! (`RootView::key_context`); an unknown key of a clause counts as false.

/// Нормализованный вид: "alt+ctrl+shift+win+key" (модификаторы по алфавиту).
pub fn normalize_vscode(key: &str) -> Option<String> {
    // Аккорд («ctrl+k ctrl+c») не поддержан: разобранный как одно нажатие, он
    // отбирал у окна своё последнее — обычное копирование.
    if key.trim().contains(char::is_whitespace) {
        return None;
    }
    let mut mods: Vec<&str> = Vec::new();
    let mut main: Option<String> = None;
    for part in key.split('+') {
        match part.trim().to_ascii_lowercase().as_str() {
            "ctrl" | "cmd" | "meta" => mods.push("ctrl"), // cmd-биндинги мапим на ctrl (Windows)
            "shift" => mods.push("shift"),
            "alt" | "option" => mods.push("alt"),
            "win" | "super" => mods.push("win"),
            "" => return None,
            k => main = Some(k.to_string()),
        }
    }
    let main = main?;
    mods.sort_unstable();
    mods.dedup();
    if mods.is_empty() {
        Some(main)
    } else {
        Some(format!("{}+{}", mods.join("+"), main))
    }
}

/// gpui Keystroke → тот же нормализованный вид.
pub fn normalize_keystroke(ks: &gpui::Keystroke) -> String {
    let mut mods: Vec<&str> = Vec::new();
    if ks.modifiers.alt {
        mods.push("alt");
    }
    if ks.modifiers.control {
        mods.push("ctrl");
    }
    if ks.modifiers.shift {
        mods.push("shift");
    }
    if ks.modifiers.platform {
        mods.push("win");
    }
    mods.sort_unstable();
    let key = ks.key.to_ascii_lowercase();
    if mods.is_empty() {
        key
    } else {
        format!("{}+{}", mods.join("+"), key)
    }
}

struct Binding {
    key: String,
    command: String,
    when: String,
}

/// Bindings of the extensions, in the order the registry lists them.
#[derive(Default)]
pub struct Bindings(Vec<Binding>);

impl Bindings {
    /// From (key, command, when) of the registry.
    pub fn new(items: &[(String, String, String)]) -> Self {
        let binding = |(key, command, when): &(String, String, String)| {
            Some(Binding {
                key: normalize_vscode(key)?,
                command: command.clone(),
                when: when.clone(),
            })
        };
        Self(items.iter().filter_map(binding).collect())
    }

    /// The command of a pressed key; of several that apply, the last one, as in
    /// VS Code. `context` is asked for only when the key is somebody's.
    pub fn command(
        &self,
        key: &str,
        context: impl FnOnce() -> crate::when::ContextValues,
    ) -> Option<&str> {
        let mut own = self.0.iter().rev().filter(|b| b.key == key).peekable();
        own.peek()?;
        let context = context();
        own.find(|b| crate::when::evaluate_when(&b.when, &context))
            .map(|b| b.command.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::{Bindings, normalize_vscode};

    #[test]
    fn normalize_orders_modifiers() {
        assert_eq!(
            normalize_vscode("shift+ctrl+p").as_deref(),
            Some("ctrl+shift+p")
        );
        assert_eq!(
            normalize_vscode("Ctrl+Alt+X").as_deref(),
            Some("alt+ctrl+x")
        );
        assert_eq!(normalize_vscode("f5").as_deref(), Some("f5"));
        assert_eq!(normalize_vscode("cmd+k").as_deref(), Some("ctrl+k"));
        assert_eq!(normalize_vscode("ctrl+k ctrl+c"), None);
    }

    #[test]
    fn a_clause_decides_and_the_last_applicable_binding_wins() {
        let item = |key: &str, command: &str, when: &str| (key.into(), command.into(), when.into());
        let keys = Bindings::new(&[
            item("ctrl+1", "always", ""),
            item("ctrl+1", "in.editor", "editorFocus"),
            item("ctrl+2", "outside", "!terminalFocus"),
        ]);
        let context = |key: &str| {
            [(key.to_string(), serde_json::json!(true))]
                .into_iter()
                .collect()
        };
        assert_eq!(
            keys.command("ctrl+1", || context("editorFocus")),
            Some("in.editor")
        );
        assert_eq!(keys.command("ctrl+1", || context("other")), Some("always"));
        assert_eq!(keys.command("ctrl+2", || context("terminalFocus")), None);
        assert_eq!(keys.command("ctrl+2", || context("other")), Some("outside"));
        assert_eq!(keys.command("ctrl+3", || unreachable!()), None);
    }
}
