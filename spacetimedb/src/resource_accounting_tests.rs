use super::*;
use spacetimedb::test_utils::{TestAuth, TestContext};

fn element(id: &str, json: &str) -> Element {
    Element {
        id: id.into(),
        board_id: "b".into(),
        element_id: id.into(),
        json: json.into(),
        revision: 1,
        deleted: false,
    }
}

#[test]
fn legacy_initialization_boundary_and_failed_write_roll_back_exactly() {
    let t = TestContext::new().unwrap();
    t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
        // Simulate an upgraded database: content exists without an accounting row.
        ctx.db.element().insert(element("old", "123456"));
        ctx.db.resource_policy().insert(ResourcePolicy {
            id: 0,
            json: serde_json::json!({"database_content_bytes":10}).to_string(),
        });
        Ok(())
    })
    .unwrap();
    assert!(t.db.content_usage().id().find(0).is_none());
    t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
        content_insert_element(ctx, element("new", "1234"));
        check_content_budget(ctx)?;
        assert_eq!(content_usage(ctx).bytes, 10);
        assert_eq!(content_usage(ctx).bytes, database_content_bytes(ctx));
        Ok(())
    })
    .unwrap();
    assert!(
        t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
            content_update_element(ctx, element("new", "12345"));
            check_content_budget(ctx)
        })
        .is_err()
    );
    assert_eq!(t.db.content_usage().id().find(0).unwrap().bytes, 10);
    assert_eq!(
        t.db.element().id().find("new".to_string()).unwrap().json,
        "1234"
    );
    t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
        content_update_element(ctx, element("old", "1"));
        assert!(content_delete_element(ctx, "new"));
        assert!(!content_delete_element(ctx, "missing"));
        assert_eq!(content_usage(ctx).bytes, 1);
        assert_eq!(content_usage(ctx).bytes, database_content_bytes(ctx));
        Ok(())
    })
    .unwrap();
}

#[test]
fn failed_first_write_does_not_leave_an_initialized_counter() {
    let t = TestContext::new().unwrap();
    t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
        ctx.db.element().insert(element("legacy", "123456"));
        ctx.db.resource_policy().insert(ResourcePolicy {
            id: 0,
            json: serde_json::json!({"database_content_bytes":6}).to_string(),
        });
        Ok(())
    })
    .unwrap();
    assert!(
        t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
            content_insert_element(ctx, element("new", "1"));
            check_content_budget(ctx)
        })
        .is_err()
    );
    assert!(t.db.content_usage().id().find(0).is_none());
    assert_eq!(t.db.element().count(), 1);
    t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
        assert_eq!(content_usage(ctx).bytes, 6);
        check_content_budget(ctx)
    })
    .unwrap();
}

#[test]
fn legacy_first_update_and_first_delete_initialize_before_the_mutation() {
    for delete in [false, true] {
        let t = TestContext::new().unwrap();
        t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
            ctx.db.element().insert(element("legacy", "123456"));
            Ok(())
        })
        .unwrap();
        t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
            if delete {
                assert!(content_delete_element(ctx, "legacy"));
                assert_eq!(content_usage(ctx).bytes, 0);
            } else {
                content_update_element(ctx, element("legacy", "1"));
                assert_eq!(content_usage(ctx).bytes, 1);
            }
            assert_eq!(content_usage(ctx).bytes, database_content_bytes(ctx));
            Ok(())
        })
        .unwrap();
    }
}

#[test]
fn production_payload_writes_cannot_bypass_accounting_wrappers() {
    for source in [
        include_str!("lib.rs"),
        include_str!("generations.rs"),
        include_str!("archival.rs"),
        include_str!("workspace.rs"),
        include_str!("resources.rs"),
        include_str!("uploads.rs"),
        include_str!("organization.rs"),
        include_str!("portable_import.rs"),
    ] {
        let compact: String = source.chars().filter(|c| !c.is_whitespace()).collect();
        for table in [
            "element",
            "history",
            "field_history",
            "snapshot",
            "archive_record",
            "comment",
            "comment_reply",
            "draft",
            "action_item",
        ] {
            for suffix in [".insert(", ".id().update(", ".id().delete("] {
                assert!(
                    !compact.contains(&format!(".{table}(){suffix}")),
                    "Direct {table}{suffix} write bypasses content accounting"
                );
            }
        }
    }
}

#[test]
fn all_nine_payload_tables_follow_insert_update_delete_accounting() {
    let t = TestContext::new().unwrap();
    t.with_reducer_tx(TestAuth::internal(), |ctx| -> Result<(), String> {
        macro_rules! roundtrip {
            ($table:ident, $insert:ident, $update:ident, $delete:ident, $row:expr, $field:ident) => {{
                $insert(ctx, $row);
                assert_eq!(content_usage(ctx).bytes, database_content_bytes(ctx));
                let mut row = ctx.db.$table().id().find("x".to_string()).unwrap();
                row.$field.push_str("é😀"); // byte lengths, not characters
                $update(ctx, row);
                assert_eq!(content_usage(ctx).bytes, database_content_bytes(ctx));
                assert!($delete(ctx, "x"));
                assert_eq!(content_usage(ctx).bytes, database_content_bytes(ctx));
            }};
        }
        let author = ctx.sender();
        roundtrip!(element, content_insert_element, content_update_element, content_delete_element,
            element("x", "{}"), json);
        roundtrip!(history, content_insert_history, content_update_history, content_delete_history,
            History { id:"x".into(), board_id:"b".into(), actor:author, sequence:1,
                undone:false, before_json:"[]".into(), after_json:"[]".into() }, before_json);
        roundtrip!(field_history, content_insert_field_history, content_update_field_history,
            content_delete_field_history, FieldHistory { id:"x".into(), board_id:"b".into(),
                changes_json:"[]".into() }, changes_json);
        roundtrip!(snapshot, content_insert_snapshot, content_update_snapshot, content_delete_snapshot,
            Snapshot { id:"x".into(), board_id:"b".into(), label:"s".into(), created_at:0,
                author_name:"a".into(), elements_json:"[]".into() }, elements_json);
        roundtrip!(archive_record, content_insert_archive_record, content_update_archive_record,
            content_delete_archive_record, ArchiveRecord { id:"x".into(), board_id:"b".into(),
                kind:"history".into(), source_id:"s".into(), sha256:"hash".into(), size:2,
                state:"pending".into(), created_at:0, not_before:0, watermark:0,
                payload_json:"{}".into() }, payload_json);
        roundtrip!(comment, content_insert_comment, content_update_comment, content_delete_comment,
            Comment { id:"x".into(), board_id:"b".into(), author_id:author, author_name:"a".into(),
                body:"text".into(), x:0.0, y:0.0, element_id:String::new(), resolved:false,
                created_at:0 }, body);
        roundtrip!(comment_reply, content_insert_comment_reply, content_update_comment_reply,
            content_delete_comment_reply, CommentReply { id:"x".into(), board_id:"b".into(),
                thread_id:"t".into(), author_id:author, author_name:"a".into(), body:"reply".into(),
                created_at:0 }, body);
        roundtrip!(draft, content_insert_draft, content_update_draft, content_delete_draft,
            Draft { id:"x".into(), board_id:"b".into(), author_id:author, body:"draft".into() }, body);
        roundtrip!(action_item, content_insert_action_item, content_update_action_item,
            content_delete_action_item, ActionItem { id:"x".into(), board_id:"b".into(),
                body:"action".into(), assignee:"a".into(), done:false }, body);
        assert_eq!(content_usage(ctx).bytes, 0);
        Ok(())
    }).unwrap();
}
