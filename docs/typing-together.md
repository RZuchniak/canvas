# Typing together

**Frames and objects → Type together** opens a shared text box for one text object. Everyone who opens it types into the same text, and simultaneous typing is merged. There is no save button and no editing lease. **Edit** and typing on the canvas work as before, with leases.

## How it works

- The object's JSON stays the source of truth. The private `text_doc` table holds only the merge history: a [yrs](https://github.com/y-crdt/y-crdt) document in the module, mirrored by [Yjs](https://github.com/yjs/yjs) in the browser. `board_text_docs` shows it to people who can see the board.
- `merge_text` needs editor access. It applies an update and writes the resulting text into the object through the normal save path, so role, quota, lease and board-generation checks apply.
- A history has an `epoch`. When it no longer spells the object's text (ordinary edit, undo, restore) or has grown much larger than the text, the module starts a new one. An update made against an older epoch is not applied. The box carries the typing over when the text is unchanged, and otherwise shows the unsent version to reuse or discard.

## Limits

- Text objects only, one box at a time. Typing directly on the canvas is not merged.
- Other people's carets are not shown.
- These edits are not added to the board's undo history.
- Like **Edit**, it does not recalculate the object's text size or line wrapping.
- Needs a connection. Typing made while the box is open and offline is sent on reconnect; closing the page loses it.
- One update is limited to 64 KiB, and the object to the usual element size.
- Histories are not counted against the database content quota, are not exported or included in checkpoints, and are not removed when their object is deleted.
- Each instance needs the new module, which adds the `text_doc` table.

## Building and testing

`yrs` turns on a `fastrand` feature that needs a browser's random numbers, which a module cannot provide. The module uses the patched copy in `spacetimedb/vendor/fastrand`; see its `PATCH.md`.

The merge functions live in `crates/text-merge` so they can be tested without the SpacetimeDB test host:

```sh
cargo test --locked --manifest-path crates/text-merge/Cargo.toml
```

`merge_text` itself is covered by the two-browser test in `scripts/browser.spec.ts`, and the browser logic by `src/text-sync.test.ts`.
