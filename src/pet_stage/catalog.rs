//! Codex Pet (`~/.codex/pets/`) catalog discovery and manifest validation.
//!
//! Reads standard v1 (8x9) and v2 (8x11) pet packages containing `pet.json`
//! and `spritesheet.webp` / `spritesheet.png` without shipping bundled artwork.

use nsh_core::prelude::*;
use serde::Deserialize;
use std::{
    fs,
    path::{Component, Path, PathBuf},
};

const MAX_MANIFEST_BYTES: u64 = 64 * 1024;
const MAX_SPRITESHEET_BYTES: u64 = 32 * 1024 * 1024;
const MAX_PETS: usize = 64;

/// One discovered Codex Pet package ready for TSX display and Rust rendering.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct PetCatalogItem {
    pub id: String,
    pub display_name: String,
    pub description: Option<String>,
    pub sprite_version: u32,
    pub spritesheet_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPetManifest {
    id: Option<String>,
    display_name: Option<String>,
    name: Option<String>,
    description: Option<String>,
    sprite_version_number: Option<u32>,
    spritesheet_path: Option<String>,
    spritesheet: Option<String>,
}

/// Resolve the local Codex pets root (`$CODEX_HOME/pets` or `~/.codex/pets`).
pub(crate) fn pets_root() -> PathBuf {
    if let Some(codex_home) = std::env::var_os("CODEX_HOME")
        && !codex_home.is_empty()
    {
        return PathBuf::from(codex_home).join("pets");
    }
    crate::sessions::home_directory()
        .join(".codex")
        .join("pets")
}

/// Scan a pets root directory for valid Codex Pet packages.
pub(crate) fn scan_directory(root: &Path) -> Vec<PetCatalogItem> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    for entry in entries.flatten() {
        if items.len() >= MAX_PETS {
            break;
        }
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        if let Some(item) = load_pet_dir(&dir) {
            items.push(item);
        }
    }
    items.sort_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    items
}

fn load_pet_dir(dir: &Path) -> Option<PetCatalogItem> {
    let folder_name = dir.file_name()?.to_str()?.trim();
    if folder_name.is_empty() || folder_name.starts_with('.') {
        return None;
    }

    let manifest_path = dir.join("pet.json");
    let raw = if manifest_path.is_file() {
        let meta = fs::metadata(&manifest_path).ok()?;
        if meta.len() > MAX_MANIFEST_BYTES {
            return None;
        }
        let text = fs::read_to_string(&manifest_path).ok()?;
        serde_json::from_str::<RawPetManifest>(&text).ok()?
    } else {
        RawPetManifest {
            id: None,
            display_name: None,
            name: None,
            description: None,
            sprite_version_number: None,
            spritesheet_path: None,
            spritesheet: None,
        }
    };

    let id = sanitize_id(raw.id.as_deref().unwrap_or(folder_name))?;
    let display_name = raw
        .display_name
        .or(raw.name)
        .map(|s| sanitize_label(&s, 64))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| id.clone());
    let description = raw
        .description
        .map(|s| sanitize_label(&s, 200))
        .filter(|s| !s.is_empty());

    let sheet_rel = raw
        .spritesheet_path
        .as_deref()
        .or(raw.spritesheet.as_deref());
    let spritesheet = resolve_spritesheet(dir, sheet_rel)?;
    let sprite_version = match raw.sprite_version_number {
        Some(1) => 1,
        Some(2) => 2,
        _ => 0, // Infer from loaded image geometry (9 rows = v1, 11 rows = v2).
    };

    Some(PetCatalogItem {
        id,
        display_name,
        description,
        sprite_version,
        spritesheet_path: spritesheet.to_string_lossy().into_owned(),
    })
}

fn sanitize_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return None;
    }
    if trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.chars().any(char::is_control)
    {
        return None;
    }
    Some(trimmed.to_owned())
}

fn sanitize_label(raw: &str, max_chars: usize) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

fn resolve_spritesheet(dir: &Path, explicit: Option<&str>) -> Option<PathBuf> {
    if let Some(rel) = explicit {
        let candidate = confined_child(dir, rel)?;
        return is_valid_sheet(&candidate).then_some(candidate);
    }
    for name in ["spritesheet.webp", "spritesheet.png"] {
        let candidate = dir.join(name);
        if is_valid_sheet(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn confined_child(dir: &Path, rel: &str) -> Option<PathBuf> {
    let trimmed = rel.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return None;
    }
    let rel_path = Path::new(trimmed);
    if rel_path.is_absolute() {
        return None;
    }
    let mut out = dir.to_path_buf();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    let canonical_dir = fs::canonicalize(dir).ok()?;
    let canonical_file = fs::canonicalize(&out).ok()?;
    if !canonical_file.starts_with(&canonical_dir) {
        return None;
    }
    Some(canonical_file)
}

fn is_valid_sheet(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_SPRITESHEET_BYTES {
        return false;
    }
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("webp") || ext.eq_ignore_ascii_case("png"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("termlevel-pets-{label}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn scans_valid_v1_and_v2_codex_pet_packages() {
        let root = temp_dir("valid");
        let pet_a = root.join("matrix-max");
        fs::create_dir_all(&pet_a).unwrap();
        fs::write(
            pet_a.join("pet.json"),
            r#"{
                "id": "matrix-max",
                "displayName": "Matrix Max",
                "description": "Guardian bot",
                "spriteVersionNumber": 2,
                "spritesheetPath": "spritesheet.webp"
            }"#,
        )
        .unwrap();
        fs::write(pet_a.join("spritesheet.webp"), b"RIFF0000WEBP").unwrap();

        let pet_b = root.join("alpha-cat");
        fs::create_dir_all(&pet_b).unwrap();
        fs::write(pet_b.join("spritesheet.png"), b"\x89PNG\r\n\x1a\n").unwrap();

        let items = scan_directory(&root);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "alpha-cat");
        assert_eq!(items[0].sprite_version, 0);
        assert_eq!(items[1].id, "matrix-max");
        assert_eq!(items[1].display_name, "Matrix Max");
        assert_eq!(items[1].sprite_version, 2);
        assert_eq!(items[1].description.as_deref(), Some("Guardian bot"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_path_traversal_and_non_image_sheets() {
        let root = temp_dir("security");
        fs::write(root.join("escape.png"), b"\x89PNG").unwrap();

        let bad_escape = root.join("bad-escape");
        fs::create_dir_all(&bad_escape).unwrap();
        fs::write(
            bad_escape.join("pet.json"),
            r#"{"id":"bad","spritesheetPath":"../escape.png"}"#,
        )
        .unwrap();

        let bad_ext = root.join("bad-ext");
        fs::create_dir_all(&bad_ext).unwrap();
        fs::write(
            bad_ext.join("pet.json"),
            r#"{"id":"bad-ext","spritesheetPath":"sheet.txt"}"#,
        )
        .unwrap();
        fs::write(bad_ext.join("sheet.txt"), b"hello").unwrap();

        let items = scan_directory(&root);
        assert!(items.is_empty());

        let _ = fs::remove_dir_all(&root);
    }
}
