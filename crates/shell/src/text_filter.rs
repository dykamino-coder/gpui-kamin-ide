//! Подстрочный фильтр полей без изменения правил пробелов у потребителей.

pub(crate) struct Query(String);

impl Query {
    pub(crate) fn new(query: &str) -> Self {
        Self(query.to_lowercase())
    }

    pub(crate) fn matches<'a>(&self, fields: impl IntoIterator<Item = &'a str>) -> bool {
        self.0.is_empty()
            || fields
                .into_iter()
                .any(|field| field.to_lowercase().contains(&self.0))
    }
}

#[cfg(test)]
mod tests {
    use super::Query;

    #[test]
    fn matches_any_field_without_case_or_ascii_restrictions() {
        assert!(Query::new("ФАЙЛ").matches(["command.id", "Открыть файл"]));
        assert!(!Query::new("missing").matches(["command.id", "Открыть файл"]));
        assert!(Query::new("").matches([]));
    }

    #[test]
    fn whitespace_is_significant_unless_the_caller_trims_it() {
        assert!(!Query::new(" file ").matches(["file"]));
        assert!(Query::new(" file ".trim()).matches(["file"]));
    }
}
