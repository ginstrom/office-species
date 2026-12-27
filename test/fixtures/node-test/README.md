# `node --test` output

Printed by a sample project made for these tests, with `sample-a.cjs` as `test/a.test.cjs` and
`sample-load.cjs` as `test/load.test.cjs`:

    node --test --test-reporter=tap test/*.test.cjs
    node --test --test-reporter=spec test/*.test.cjs

| File | Printed by |
|---|---|
| `node22-tap.txt`, `node22-spec.txt` | Node 22.14.0 |
| `node26-tap.txt`, `node26-spec.txt` | Node 26.13.0 |

`node22-tap-names.txt` and `node22-spec-names.txt` are Node 22.14.0 with `sample-names.cjs` alone, as
`test/n.test.cjs`: names that hold a line break, and a test that prints without one.

The sample's folder is written as `/work/sample`. Node 20 and 24 were not installed.
