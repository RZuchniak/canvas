# Canvas

The user authorized implementing the full self-hosted collaborative board in docs/product-plan.md, with the SpacetimeDB module in Rust. The working name is Canvas. Use GPT-6.1 Sol at medium reasoning for delegated implementation agents, as requested by the user.

Pinned runtime/client/server SDK target: SpacetimeDB 2.12.0 (released version). Frontend React/TypeScript, Excalidraw 0.18.1 behind an adapter. Rust module must enforce all access control and transaction invariants. Do not implement browser-local-only persistence as a substitute for the requested backend.

Work only in the files assigned by the parent agent; coordinate contract changes with other agents. Parent owns toolchain installation, root package files, generated bindings, frontend store/transport, integration tests, and final verification. Do not install tools globally. Use work/ for temporary files. Keep tests meaningful: privacy, concurrency, retry, undo, reconnect, and export/restore.

This is a self-hosted deliverable. Do not register or publish it to a hosted website service. Document actual verification and remaining limits honestly.
