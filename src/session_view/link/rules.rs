//! Detection policy for plain-text links, compiled from the `linkSettings` prop.
use regex::Regex;
use serde::Deserialize;
use std::sync::Arc;

#[derive(Clone, Debug)]
pub(crate) struct Rules {
    /// Lower-case scheme allowlist. `None` keeps NSH's safe URL floor unchanged.
    pub(crate) schemes: Option<Vec<String>>,
    /// Detect plain-text `scheme://`, `mailto:` and `tel:` URLs.
    pub(crate) urls: bool,
    /// Detect plain-text local paths and `file://` targets.
    pub(crate) paths: bool,
    /// Custom rules, tried before built-in URL/path detection.
    pub(crate) rules: Vec<Rule>,
}

#[derive(Clone, Debug)]
pub(crate) struct Rule {
    pub(crate) regex: Regex,
    pub(crate) template: String,
}

impl PartialEq for Rule {
    fn eq(&self, other: &Self) -> bool {
        self.regex.as_str() == other.regex.as_str() && self.template == other.template
    }
}

impl Eq for Rule {}

impl PartialEq for Rules {
    fn eq(&self, other: &Self) -> bool {
        self.schemes == other.schemes
            && self.urls == other.urls
            && self.paths == other.paths
            && self.rules == other.rules
    }
}

impl Eq for Rules {}

impl Default for Rules {
    fn default() -> Self {
        Self {
            schemes: None,
            urls: true,
            paths: true,
            rules: Vec::new(),
        }
    }
}

#[derive(Deserialize)]
struct RawRules {
    schemes: Option<String>,
    urls: Option<bool>,
    paths: Option<bool>,
    rules: Option<Vec<RawRule>>,
}

#[derive(Deserialize)]
struct RawRule {
    pattern: String,
    template: String,
}

impl Rules {
    /// Compiles the compact JSON prop. Invalid JSON falls back to the default
    /// policy; invalid or oversized rules are skipped.
    pub(crate) fn from_json(json: Option<&str>) -> Arc<Self> {
        let Some(json) = json else {
            return Arc::new(Self::default());
        };
        let Ok(raw) = serde_json::from_str::<RawRules>(json) else {
            return Arc::new(Self::default());
        };
        let schemes = raw.schemes.as_deref().and_then(normalize_schemes);
        let rules = raw
            .rules
            .unwrap_or_default()
            .into_iter()
            .filter_map(|rule| {
                if rule.pattern.is_empty()
                    || rule.pattern.len() > 4096
                    || rule.template.len() > 2048
                    || rule.pattern.contains('\0')
                    || rule.template.contains('\0')
                {
                    return None;
                }
                Regex::new(&rule.pattern).ok().map(|regex| Rule {
                    regex,
                    template: rule.template,
                })
            })
            .take(32)
            .collect();
        Arc::new(Self {
            schemes,
            urls: raw.urls.unwrap_or(true),
            paths: raw.paths.unwrap_or(true),
            rules,
        })
    }

    pub(crate) fn allows_scheme(&self, scheme: &str) -> bool {
        self.schemes
            .as_ref()
            .is_none_or(|schemes| schemes.iter().any(|allowed| allowed == scheme))
    }

    pub(crate) fn allows_scheme_list(raw: Option<&str>, scheme: &str) -> bool {
        let Some(allowed) = raw.and_then(normalize_schemes) else {
            return true;
        };
        let lower = scheme.to_ascii_lowercase();
        allowed.iter().any(|item| item == &lower)
    }
}

pub(super) fn is_valid_scheme(scheme: &str) -> bool {
    !scheme.is_empty()
        && scheme.len() <= 32
        && scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
}

fn normalize_schemes(value: &str) -> Option<Vec<String>> {
    let mut schemes = Vec::new();
    for item in value.split(|c: char| c == ',' || c.is_whitespace()) {
        let scheme = item.trim().to_ascii_lowercase();
        if !is_valid_scheme(&scheme) {
            continue;
        }
        if !schemes.contains(&scheme) {
            schemes.push(scheme);
        }
        if schemes.len() == 32 {
            break;
        }
    }
    (!schemes.is_empty()).then_some(schemes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_schemes_and_rejects_malformed_entries() {
        let rules = Rules::from_json(Some(
            r#"{"schemes":" HTTPS, ssh, https, bad/scheme, 9bad "}"#,
        ));
        assert_eq!(
            rules.schemes.as_deref(),
            Some(["https".to_owned(), "ssh".to_owned()].as_slice())
        );
        assert!(rules.allows_scheme("https"));
        assert!(!rules.allows_scheme("javascript"));
    }

    #[test]
    fn invalid_json_and_rules_fall_back_safely() {
        let default = Rules::from_json(Some("{not json"));
        assert!(default.urls);
        assert!(default.paths);
        assert!(default.rules.is_empty());

        let rules = Rules::from_json(Some(
            r#"{"rules":[{"pattern":"(","template":"x"},{"pattern":"ok","template":"https://example.com"}]}"#,
        ));
        assert_eq!(rules.rules.len(), 1);
    }
}
