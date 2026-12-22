Upstream: fastrand 2.5.0 (Apache-2.0 OR MIT), unmodified except:

- `Cargo.toml`: the `js` feature no longer depends on `getrandom`.
- `src/global_rng.rs`: on wasm32-unknown-unknown with `js`, `random_seed` returns a fixed
  seed instead of calling `getrandom::fill`.

yrs only uses fastrand for observer ids and for `Doc::new` client ids. Canvas always creates
documents with `Doc::with_client_id`, so nothing here needs real entropy.
