use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeSet, sync::OnceLock};

pub const GEOMETRY: u8 = 1;
pub const STYLE: u8 = 2;
pub const TEXT: u8 = 4;
pub const STRUCTURE: u8 = 8;
pub const ALL: u8 = GEOMETRY | STYLE | TEXT | STRUCTURE;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FieldContract {
    geometry: Vec<String>,
    style: Vec<String>,
    text: Vec<String>,
    bookkeeping: Vec<String>,
    text_dimensions: Vec<String>,
}
fn contract() -> &'static FieldContract {
    static CONTRACT: OnceLock<FieldContract> = OnceLock::new();
    CONTRACT.get_or_init(|| {
        serde_json::from_str(include_str!("../../../contracts/scene-fields.json"))
            .expect("valid checked-in field contract")
    })
}

pub fn field_group(key: &str, element: &Value) -> u8 {
    let c = contract();
    if c.bookkeeping.iter().any(|k| k == key) {
        return 0;
    }
    if element.get("type").and_then(Value::as_str) == Some("text")
        && c.text_dimensions.iter().any(|k| k == key)
    {
        return TEXT;
    }
    if c.geometry.iter().any(|k| k == key) {
        return GEOMETRY;
    }
    if c.style.iter().any(|k| k == key) {
        return STYLE;
    }
    if c.text.iter().any(|k| k == key) {
        return TEXT;
    }
    STRUCTURE
}
fn keys<'a>(a: &'a Value, b: &'a Value) -> BTreeSet<&'a str> {
    a.as_object()
        .into_iter()
        .flat_map(|v| v.keys())
        .chain(b.as_object().into_iter().flat_map(|v| v.keys()))
        .map(String::as_str)
        .collect()
}
pub fn changed_groups(before: &Value, after: &Value) -> u8 {
    if before.get("type") != after.get("type")
        || before
            .get("isDeleted")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            != after
                .get("isDeleted")
                .and_then(Value::as_bool)
                .unwrap_or(false)
    {
        return ALL;
    }
    keys(before, after)
        .into_iter()
        .filter(|key| before.get(*key) != after.get(*key))
        .fold(0, |mask, key| mask | field_group(key, before))
}
pub fn groups_equal(a: &Value, b: &Value, mask: u8) -> bool {
    keys(a, b)
        .into_iter()
        .all(|key| field_group(key, a) & mask == 0 || a.get(key) == b.get(key))
}
pub fn merge_groups(current: &Value, proposed: &Value, mask: u8) -> Result<Value, String> {
    if mask == 0
        || mask & !ALL != 0
        || !current.is_object()
        || !proposed.is_object()
        || current.get("id") != proposed.get("id")
    {
        return Err("Invalid grouped element patch".into());
    }
    if current.get("type") != proposed.get("type") && mask != ALL {
        return Err("Changing an element type requires all field groups".into());
    }
    let mut merged = current.clone();
    let target = merged.as_object_mut().unwrap();
    for key in keys(current, proposed) {
        if field_group(key, current) & mask != 0 {
            if let Some(value) = proposed.get(key) {
                target.insert(key.into(), value.clone());
            } else {
                target.remove(key);
            }
        }
    }
    for key in &contract().bookkeeping {
        if let Some(value) = proposed.get(key) {
            target.insert(key.clone(), value.clone());
        }
    }
    let version = current
        .get("version")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .checked_add(1)
        .ok_or("Element version overflow")?;
    target.insert(
        "version".into(),
        Value::from(version.max(proposed.get("version").and_then(Value::as_u64).unwrap_or(0))),
    );
    Ok(merged)
}

/// Group values are stamps of the full element revision at the last change.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldRevisions {
    pub geometry: u64,
    pub style: u64,
    pub text: u64,
    pub structure: u64,
}
impl FieldRevisions {
    pub fn uniform(revision: u64) -> Self {
        Self {
            geometry: revision,
            style: revision,
            text: revision,
            structure: revision,
        }
    }
    pub fn matches(&self, expected: &Self, mask: u8) -> bool {
        (mask & GEOMETRY == 0 || self.geometry == expected.geometry)
            && (mask & STYLE == 0 || self.style == expected.style)
            && (mask & TEXT == 0 || self.text == expected.text)
            && (mask & STRUCTURE == 0 || self.structure == expected.structure)
    }
    pub fn advance(&mut self, mask: u8, revision: u64) {
        if mask & GEOMETRY != 0 {
            self.geometry = revision;
        }
        if mask & STYLE != 0 {
            self.style = revision;
        }
        if mask & TEXT != 0 {
            self.text = revision;
        }
        if mask & STRUCTURE != 0 {
            self.structure = revision;
        }
    }
    pub fn rebase_matching(
        &mut self,
        old: &Self,
        new: &Self,
        expected_json: &Value,
        result_json: &Value,
    ) {
        for mask in [GEOMETRY, STYLE, TEXT, STRUCTURE] {
            if self.matches(old, mask) && groups_equal(expected_json, result_json, mask) {
                match mask {
                    GEOMETRY => self.geometry = new.geometry,
                    STYLE => self.style = new.style,
                    TEXT => self.text = new.text,
                    STRUCTURE => self.structure = new.structure,
                    _ => unreachable!(),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn stale_style_preserves_a_concurrent_move() {
        let before = json!({"id":"a","type":"rectangle","x":0,"strokeColor":"black","version":1});
        let moved = json!({"id":"a","type":"rectangle","x":100,"strokeColor":"black","version":2});
        let colored = json!({"id":"a","type":"rectangle","x":0,"strokeColor":"blue","version":2});
        assert_eq!(changed_groups(&before, &moved), GEOMETRY);
        assert_eq!(changed_groups(&before, &colored), STYLE);
        let merged = merge_groups(&moved, &colored, STYLE).unwrap();
        assert_eq!(merged["x"], 100);
        assert_eq!(merged["strokeColor"], "blue");
        assert_eq!(merged["version"], 3);
    }
    #[test]
    fn text_layout_dimensions_do_not_turn_a_text_change_into_a_move() {
        let before = json!({"id":"a","type":"text","text":"Hi","width":20,"height":20,"x":5});
        let after = json!({"id":"a","type":"text","text":"Hello","width":50,"height":20,"x":5});
        assert_eq!(changed_groups(&before, &after), TEXT);
        assert_eq!(field_group("width", &json!({"type":"rectangle"})), GEOMETRY);
    }
    #[test]
    fn style_undo_preserves_newer_text_and_geometry() {
        let current =
            json!({"id":"a","type":"text","text":"Teammate","x":100,"strokeColor":"blue"});
        let target = json!({"id":"a","type":"text","text":"Old","x":0,"strokeColor":"black"});
        let undo = merge_groups(&current, &target, STYLE).unwrap();
        assert_eq!(undo["text"], "Teammate");
        assert_eq!(undo["x"], 100);
        assert_eq!(undo["strokeColor"], "black");
    }
    #[test]
    fn deletion_and_type_changes_invalidate_all_groups() {
        let a = json!({"id":"a","type":"text","text":"Hi"});
        assert_eq!(
            changed_groups(
                &a,
                &json!({"id":"a","type":"text","text":"Hi","isDeleted":true})
            ),
            ALL
        );
        assert!(merge_groups(&a, &json!({"id":"a","type":"rectangle"}), STYLE).is_err());
    }
    #[test]
    fn revisions_allow_unrelated_changes_but_reject_same_group_or_deleted_targets() {
        let expected = FieldRevisions::uniform(1);
        let mut current = expected;
        current.advance(GEOMETRY, 2);
        assert!(current.matches(&expected, STYLE));
        assert!(!current.matches(&expected, GEOMETRY));
        current.advance(ALL, 3);
        assert!(!current.matches(&expected, TEXT));
    }
    #[test]
    fn inverse_rebases_only_matching_own_history_fields() {
        let desired = json!({"id":"a","type":"rectangle","x":0,"strokeColor":"black"});
        let current = json!({"id":"a","type":"rectangle","x":0,"strokeColor":"blue"});
        let mut older = FieldRevisions::uniform(1);
        let mut next = older;
        next.advance(GEOMETRY | STYLE, 5);
        older.rebase_matching(&FieldRevisions::uniform(1), &next, &desired, &current);
        assert_eq!(older.geometry, 5);
        assert_eq!(older.style, 1);
    }
    #[test]
    fn omitted_style_keys_are_removed_and_unknown_keys_stay_structural() {
        let current = json!({"id":"a","type":"rectangle","opacity":50,"customData":{"kept":true}});
        let patch = json!({"id":"a","type":"rectangle","customData":{"kept":false}});
        let merged = merge_groups(&current, &patch, STYLE).unwrap();
        assert!(merged.get("opacity").is_none());
        assert_eq!(merged["customData"]["kept"], true);
        assert_eq!(changed_groups(&current, &patch), STYLE | STRUCTURE);
    }
    #[test]
    fn editor_bookkeeping_does_not_create_a_semantic_command() {
        assert_eq!(
            changed_groups(
                &json!({"id":"a","version":1,"updated":1}),
                &json!({"id":"a","version":2,"updated":2})
            ),
            0
        );
    }
}
