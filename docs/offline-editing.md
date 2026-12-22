# Offline editing

A board that is already open stays editable when the connection drops. The server is still the only authority: unsent edits wait in browser storage and go through the same reducer and revision checks as any other edit. No module change is involved.

## What happens

- While disconnected, changed objects are written to an outbox (`canvas.outbox:…`, keyed by server, database, identity and board). Each keeps the field revisions it was first edited against.
- On reconnect, edits to field groups nobody else changed are sent as one command.
- An object whose edited group changed on the server, or that was deleted there, is held back with everything linked to it (bindings, bound text, frames). The board offers **Keep mine**, **Keep server version** and **Download mine**.
- Editing pauses on that board until the outbox is empty.

## Limits

- The app must already be open on the board. Loading Canvas with no network is not supported.
- Edits are sent when their board is next open. Other boards with waiting edits show no reminder.
- At most 500 changed objects per board can wait.
- Undo, redo, comments, image uploads and other actions still need a connection.
- Offline, text typed by two people into the same object is a clash to choose between, not a merge. ([Typing together](typing-together.md) merges it while both are connected.)
- Edit leases are not held while disconnected.
- A connection lost while a save is in flight uses the existing interrupted-command recovery, which pauses editing until it is resolved.
- Clearing browser storage discards waiting edits.
