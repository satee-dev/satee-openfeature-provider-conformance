# Satee OpenFeature provider conformance suite

The behavior every Satee [OpenFeature](https://openfeature.dev) provider shares, written once for all languages.

- [SPEC.md](SPEC.md): the behavior in words, with every constant and where each rule comes from.
- [ONBOARDING.md](ONBOARDING.md): how a provider pins the suite and what its test harness does.
- `vectors/`, `fixtures/`, `scenarios/` and `capabilities.json`: the data a harness runs, each described by a schema
  in `schema/`.

`npm ci && npm run check` validates the data, rules in `/v3/` flag files included, against the schemas and SPEC.md's
rules. It then tests that the check refuses data that breaks them, and that each mistake a provider could make in
matching rules fails at least one targeting vector. `npm run cross-check` evaluates the rollout and targeting vectors
with flagd-core JS 5.0.0, the flagd library the Node provider pins, and fails on any of them where it disagrees. It also
hashes every path ID vector again with `shasum`, a SHA-256 independent of the one `npm run check` uses, and fails on any
body where the two differ. CI runs both on every pull request. `npm run generate:rollout-10000` rewrites
`vectors/rollout-10000.json` from the reference bucketing in `scripts/bucket.mjs`.

## Cross-check with flagd

Run this by hand after changing `vectors/targeting.json` or a fixture it names; CI does not run it. Give it four free
ports:

```sh
node scripts/cross-check-flagd.mjs 28311 28312 28313 28314
```

It downloads flagd 0.18.2, 0.19.0 and 0.20.0 from their GitHub releases, checks each archive against the SHA-256 pinned
in the script, and evaluates every targeting vector on each version, which takes a few minutes. It stops every flagd it
starts and deletes what it downloads. It runs on macOS and Linux, on arm64 and x86-64, and needs `tar`.

flagd answers differently from SPEC.md for some numbers, as SPEC.md says under "Plain flagd on the same file". The
script lists the vectors that show it. It fails on any other difference, and when a listed one no longer differs, so
add a new vector of that kind to the list.

## License

[MIT](LICENSE)
