//! The text history behind typing together. Pure functions over yrs, kept apart from the
//! SpacetimeDB module so that they can be tested natively.
//!
//! A history is a full yrs document state in update format v1. The same format is read and
//! written by Yjs in the browser.
pub const TEXT_ROOT: &str = "t";

pub fn doc_with(epoch: u32) -> yrs::Doc {
    // Never a random client ID: the module must stay deterministic.
    let mut options = yrs::Options::with_client_id(epoch as u64);
    // Browser strings count UTF-16 units; positions must agree with the Yjs clients.
    options.offset_kind = yrs::OffsetKind::Utf16;
    yrs::Doc::with_options(options)
}
pub fn seed(text: &str, epoch: u32) -> Vec<u8> {
    use yrs::{ReadTxn, Text, Transact};
    let doc = doc_with(epoch);
    let root = doc.get_or_insert_text(TEXT_ROOT);
    {
        let mut txn = doc.transact_mut();
        root.insert(&mut txn, 0, text);
    }
    let txn = doc.transact();
    txn.encode_state_as_update_v1(&yrs::StateVector::default())
}
/// Applies `update` (possibly empty) to `state`; returns the merged text and full state.
pub fn merge(state: &[u8], update: &[u8]) -> Result<(String, Vec<u8>), String> {
    use yrs::updates::decoder::Decode;
    use yrs::{GetString, ReadTxn, Transact};
    let doc = doc_with(0);
    let root = doc.get_or_insert_text(TEXT_ROOT);
    for bytes in [state, update] {
        if bytes.is_empty() {
            continue;
        }
        let update = yrs::Update::decode_v1(bytes).map_err(|_| "Invalid text update")?;
        doc.transact_mut()
            .apply_update(update)
            .map_err(|_| "Text update could not be applied")?;
    }
    let txn = doc.transact();
    let pending = txn.store().pending_update().is_some();
    if pending {
        return Err("Text update depends on history this board does not have".into());
    }
    Ok((
        root.get_string(&txn),
        txn.encode_state_as_update_v1(&yrs::StateVector::default()),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_round_trips_text_including_astral_characters() {
        let state = seed("héllo 😀\nworld", 3);
        let (text, _) = merge(&state, &[]).unwrap();
        assert_eq!(text, "héllo 😀\nworld");
    }
    #[test]
    fn two_writers_edit_the_same_history_and_both_edits_survive() {
        use yrs::{GetString, ReadTxn, Text, Transact};
        let base = seed("Hello world", 1);
        let writer = |client: u64, edit: &dyn Fn(&yrs::TextRef, &mut yrs::TransactionMut)| {
            use yrs::updates::decoder::Decode;
            let mut options = yrs::Options::with_client_id(client);
            options.offset_kind = yrs::OffsetKind::Utf16;
            let doc = yrs::Doc::with_options(options);
            let root = doc.get_or_insert_text(TEXT_ROOT);
            doc.transact_mut()
                .apply_update(yrs::Update::decode_v1(&base).unwrap())
                .unwrap();
            let before = doc.transact().state_vector();
            {
                let mut txn = doc.transact_mut();
                edit(&root, &mut txn);
            }
            let update = doc.transact().encode_state_as_update_v1(&before);
            let spelled = root.get_string(&doc.transact());
            (update, spelled)
        };
        let (a, a_text) = writer(100, &|t, txn| t.insert(txn, 0, "Oh! "));
        let (b, b_text) = writer(200, &|t, txn| t.insert(txn, 11, ", friend"));
        assert_eq!(a_text, "Oh! Hello world");
        assert_eq!(b_text, "Hello world, friend");
        let (after_a, state) = merge(&base, &a).unwrap();
        assert_eq!(after_a, "Oh! Hello world");
        let (merged, state) = merge(&state, &b).unwrap();
        assert_eq!(merged, "Oh! Hello world, friend");
        // Order and repetition do not matter.
        let (other, _) = merge(&merge(&base, &b).unwrap().1, &a).unwrap();
        assert_eq!(other, merged);
        let (again, again_state) = merge(&state, &a).unwrap();
        assert_eq!(again, merged);
        assert_eq!(again_state, state);
    }
    #[test]
    fn malformed_and_dependent_updates_are_refused_and_histories_are_not_interchangeable() {
        use yrs::{ReadTxn, Text, Transact};
        let base = seed("abc", 1);
        assert!(merge(&base, &[1, 2, 3, 4, 5]).is_err());
        // An update that builds on history this state does not have is refused, not guessed at.
        let doc = doc_with(7);
        let root = doc.get_or_insert_text(TEXT_ROOT);
        doc.transact_mut()
            .apply_update({ use yrs::updates::decoder::Decode; yrs::Update::decode_v1(&base).unwrap() })
            .unwrap();
        let before = doc.transact().state_vector();
        root.insert(&mut doc.transact_mut(), 1, "X");
        let update = doc.transact().encode_state_as_update_v1(&before);
        assert!(merge(&[], &update).is_err());
        // Two seeds of the same text are different histories: merging them doubles the text,
        // which is why updates carry an epoch.
        let other = seed("abc", 2);
        assert_eq!(merge(&base, &other).unwrap().0.len(), 6);
    }
}
