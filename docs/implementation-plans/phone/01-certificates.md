# phone-01: Certificates (spike S4)

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** settle the certificate library in Electron 32, then build the module that makes and renews certificates.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SAFE`, `C-GIT`. [contracts.md](contracts.md): P3.

## Requirements

From the [design](../../designs/phone.md), 5.3:

| | Valid | Key |
|---|---|---|
| Root, installed on the phone | 5 years | Used once, then thrown away. Never written to disk, never returned |
| Intermediate | 5 years | Returned, to be sealed by phone-05 |
| Server | 90 days, renewed at 30 | The same |

- The root and the intermediate each carry a **critical name constraint** that permits only the one IP address (`/32` or `/128`) and excludes every DNS name. Both are limited to server use. The intermediate has path length 0. The limit has to be on the intermediate, because Android's Chrome ignored it on the root.
- The server certificate names the IP address as an IP, and works with TLS 1.3.
- Your own certificate: a name, a chain file and a key file. Check that they match, cover the name and haven't expired. Read only. The key is never copied.

## Dependencies

None. `ws` is already here. The design's candidates are `@peculiar/x509` 3.1.0 (MIT, an ES module that asks for Node 20.19 or later) and `node-forge` 1.4.5 (BSD-3-Clause).

## Guidance

**The spike, first.** Main is built as CommonJS with `externalizeDepsPlugin()` in `electron.vite.config.ts`, and Electron 32 has Node 20. An ES module that's left external may not load there. Find out whether bundling it (the plugin's `exclude`) works, for both the certificate library and `web-push` 4 (MPL-2.0), which phone-11 needs. Try the built app and a packaged one, on this Mac and in a Linux container or CI-like environment. Prove it with a chain that Node's own TLS client accepts for the address, and refuses for another address and for any DNS name. If `@peculiar/x509` fails, use `node-forge`. Write what you found in the execution record, in a few lines.

**Then** `src/main/phone/cert.ts`, as in P3. ECDSA P-256 throughout, unless a phone needs otherwise. Give the certificates a clear name with the address in it, since people see it when they remove it.

**Packages:** add all four now, so `package.json` changes once: the certificate library, `web-push`, `qrcode` 1.5.4 (MIT) and `jsqr` 1.4.0 (Apache-2.0), with types where they exist. The app's credits page has every licence in full: see `src/renderer/src/components/credits.ts`. Check whether MPL-2.0 needs a link to the source there.

**Not here:** sealing and storage (phone-05), and the server (phone-06).

## Verification

`test/phone-cert.test.cjs`, on loopback with Node's TLS:

- A client with only the root accepts the server at its address.
- It refuses a certificate made under our intermediate for another address, for any DNS name, or by a second CA under it. Make those in the test.
- Renewal keeps the root, and an old client still connects.
- IPv4 and IPv6. `daysLeft` at the edges. Each error of `readOwnCertificate`.
- The returned object has no root key.

Then all tests, types, licences and build (`C-CHECKS`).

## Done when

- [x] The library choice and the bundling are proven in a packaged app, and recorded
- [x] The tests above pass
- [x] The credits have the new packages
- [x] Status updated in the index

## Execution record

**Spike S4.** `@peculiar/x509` 3.1.0 works, so `node-forge` isn't needed (it also has no ECDSA). It needs `reflect-metadata` loaded first. Name constraints are built with `@peculiar/asn1-x509`.

- Electron 32.3.3 has Node 20.18.1, which can't `require()` an ES module: left external, the built app stops on `ERR_REQUIRE_ESM`. Listing `@peculiar/x509`, `@peculiar/asn1-x509`, `@peculiar/asn1-schema` and `web-push` in `externalizeDepsPlugin`'s `exclude` bundles them and their dependencies, and that loads.
- `web-push` 4 has no default export: `import * as webpush from 'web-push'`.
- Built and packaged on this Mac (arm64), and packaged in a Linux arm64 container (`node:22-bookworm`): Node's TLS client accepted the chain from the packaged server and refused another address and a DNS name. x64 Linux wasn't tried.
- A TLS client **inside Electron** (BoringSSL) refuses the chain with `unsupported name constraint type`. Phones use their own verifiers, and the server doesn't verify its own chain.

**Name constraints.** Root and intermediate permit `iPAddress` (`/32` or `/128`) and `dNSName office-species.invalid`, and exclude `dNSName ""`. The review found that Apple's verifier ignores the empty exclusion: with only that, a forged `bank.example` certificate was accepted. The permitted name closes it for Apple, and the exclusion still counts for OpenSSL. `phone-cert.test.cjs` checks Apple's verifier on macOS (`security verify-cert`, no keychain change); it's skipped on Linux, so a change to the encoding has to be tested on a Mac. **Not yet tried on a phone:** each track has to show that a forged DNS certificate is refused, on the iOS simulator and in Android Chrome.

The packaged checks used a temporary entry (`src/main/phone/spike.ts`, not committed) run with `ELECTRON_RUN_AS_NODE=1`.

| Check | Run ID | Result |
| --- | --- | --- |
| All tests before the change | #105 | 1359 passed, 7 skipped |
| Spike, ES modules left external | #131 | `ERR_REQUIRE_ESM` |
| Spike, built app | #149 | ok |
| Spike, packaged Mac app | #154 | ok |
| Spike and `phone-cert` tests, Linux, packaged | #155 | ok, 14 passed |
| All tests | #188 | 1375 passed, 7 skipped |
| Types, build | #172, #176 | ok |
| Licences, strings | #191, #192 | ok |
| App starts, `walk-locale` qps and ja | #181, #184, #185 | ok |
| Review fixes: red | #215, #220 | 4, then 5 failed (forgeries first lacked server use, which Apple asks for) |
| Review fixes: `phone-cert` | #222 | 18 passed |
| Review fixes: all tests, types | #228, #224 | 1379 passed, 7 skipped; ok |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 4: Apple ignores the DNS exclusion (blocking); renewal for an unpermitted address; a name in the subject only was accepted; unrelated certificates set the expiry | 4 | none |

Deviations:

- Three packages beyond the four: `reflect-metadata`, `@peculiar/asn1-x509`, `@peculiar/asn1-schema`.
- The credits list the direct packages, without new strings (`src/locales/` isn't this step's to edit). Their dependencies' licence files ship inside the app, as for other libraries.
- `LICENSE-MPL-2.0` was added, from mozilla.org: `web-push` ships only a pointer to it. Each package links to its source; `web-push`'s link names the version, and `phone-credits.test.cjs` fails if it falls behind.
- `readOwnCertificate` reports a certificate that isn't valid yet as `expired`. It matches the name against the alternative names only, and takes the expiry from the server certificate and those in the file that signed it, not from others.
- `renewServer` throws for an address the intermediate doesn't permit.

Hand-off: notes are in phone-06 and phone-11.
