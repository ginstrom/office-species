# phone-06: The server

[Index](index.md) · [Design](../../designs/phone.md) · Tier: see the index

**Goal of the plan:** see from a phone what the office is doing and who's waiting, and answer from there, over your own network with nothing hosted.

**This step:** the HTTPS and WebSocket server that phones talk to, and the setup page that hands out the certificate.

**Read first:** [constraints.md](constraints.md): `C-SETUP`, `C-CHECKS`, `C-TESTS`, `C-MODULES`, `C-SAFE`, `C-UNTRUSTED`, `C-GIT`. [contracts.md](contracts.md): P1, P2, P3, P6, P8.

## Requirements

From the [design](../../designs/phone.md), 4.1, 4.3, 5.3 and 5.5:

- Off means no open port. On binds to the chosen address only, port 47820 or the next free one, which is then kept. If the address goes away, wait for it. **Never listen on all addresses.** TLS 1.3 only.
- `GET` serves the phone app's files. The WebSocket is at `/office`. Everything else is 404.
- `Host` must be the office's own address and port. `Origin` must be its own origin.
- The files carry a strict content policy: own scripts only, no framing, connections only to the office. The camera is allowed for the page itself, for scanning.
- 5 phones, one connection each, and the newest wins. 20 new connections a minute for each address, and after 5 failed tries that address waits a minute.
- A phone proves itself by signing `signedText` with its key. The nonce is random, used once, for 30 seconds. No cookies and no tokens.
- A heartbeat every 15 seconds. `bye` says why the office is going.
- Removing a phone closes its connection at once. When it tries again, it gets `bye: removed` and nothing else.
- **The setup page** is plain HTTP, open for 10 minutes or until pairing finishes, and only on a VPN address. It has the certificate and the steps, and nothing else.

## Dependencies

- **phone-01:** `renewServer`, `daysLeft`. **phone-05:** `DeviceStore`. **phone-04:** the protocol and `TrustSteps`.
- `ws` 8 is in the app.
- The snapshot comes from phone-07 through a function you take as a parameter: `snapshotFor(session): { n: number; snapshot: PhoneSnapshot }`. Test with a made-up one.

## Guidance

- `src/main/phone/server.ts` and `setupPage.ts`. Put the session's rules (hello, auth, pair, welcome, front, replaced) in a class that takes messages and returns messages, so most tests need no socket.
- An address counts as VPN if it's on a tunnel interface: `utun*` on a Mac, `wt*`, `wg*`, `tun*` or `tailscale*` on Linux. NetBird's interface on Linux is usually `wt0`. Check on a Mac what NetBird's looks like, if it's there. `os.networkInterfaces()` is passed in. Offer private ranges, CGNAT (`100.64.0.0/10`, which NetBird uses) and unique local IPv6, and never a public address.
- Renew the server certificate when it has less than 30 days left, without dropping connections: `setSecureContext`. Your own certificate is read again when its files change.
- Serve files from an exact list made at start, never from a path in the request. `index.html`, the worker and the manifest are `no-cache`. Files with a hash in their name can be cached for long.
- The app's files come from a folder you're given. phone-09 makes it.
- The setup page's address is on another port. It picks iPhone or Android from the browser, with a link to the other, and shows the fingerprint. Use `iosTrust` and `androidTrust`. Its text is `native.phone`, which phone-09 writes, so take a `text(key)` function. No script on it.
- Nothing slow in a message handler. A phone that doesn't read is closed when its buffer passes a limit.

**From phone-05** (P6 in contracts.md): answer `full` before `tryCode` when `list()` already has `PHONE_LIMITS.phones` entries and none has the phone's public key. Send `bye: removed` only when `state()` is `ready`: in `no-sealing` an empty list doesn't mean a phone was removed. The store doesn't expire a waiting request, so call `decline` when the pairing connection closes or `newCode` has replaced it.

**From phone-01:** a TLS client inside Electron can't check this chain (BoringSSL has no IP name constraints). Don't check the server from main with Node's TLS; tests under `node` are fine. `renewServer` makes a new key with each certificate, and `daysLeft` is below zero once expired.

## Verification

`test/phone-server.test.cjs`, on loopback, with a chain from `makeChain('127.0.0.1')`:

- **A3:** no port when off, closed after `stop`. It isn't reachable on another local address. The address disappearing and coming back.
- A wrong `Host`, a wrong or missing `Origin`, a nonce used twice or late, a signature for another office, run or origin, and one by another key.
- **A5:** removed while connected, and when it comes back. Permission changed while connected gives a new `welcome`.
- Replaced by a newer connection. The sixth phone. The connection and failure limits.
- 64 KB plus one byte, a broken frame, a phone that never answers `hello`.
- `..`, an absolute path, an encoded slash, `POST`, and a plain HTTP request on the TLS port.
- The setup page: absent on an address that isn't a VPN, closed after 10 minutes and after pairing, and the certificate it gives has the fingerprint that the desktop shows.
- `stop('quit')` sends `bye` before closing, and finishes within a second even if a phone hangs.

Then types and all tests.

**For the reviewer:** try to get anything but the app's files without a paired key.

## Done when

- [x] The tests above pass
- [x] Nothing is logged that `C-SAFE` forbids
- [x] Status updated in the index

## Execution record

| Check | Run ID | Result |
| --- | --- | --- |
| Baseline: devices, cert, protocol tests | #490 | 81 pass |
| `test/phone-server.test.cjs` | #529 | 54 pass |
| `npm run typecheck` | #540 | exit 0 |
| `npm run test:focused`, on the Mac, so `phone-cert` too | #537 | 1593 pass, 7 skipped |
| Build and smoke test | not run | Nothing in the app imports the new files yet, so the bundle is as before |
| Paid calls | none | |
| Review round 1: new tests, red | #568 | 9 of 63 fail |
| Review round 1: `test/phone-server.test.cjs` | #569 | 64 pass |
| Review round 1: `npm run typecheck` | #570 | exit 0 |
| Review round 1: `npm run test:focused` | #572 | 1603 pass, 7 skipped |

| Round | Found | Fixed | Disputed (reason) |
| --- | --- | --- | --- |
| 1 | 2 blocking (B1 held refusals lock phones out, B2 ping flood), 7 minor (N1 to N7) | all 9 | none |

Deviations:

- Added `sessions.ts` (the rules, no socket) and `addresses.ts` beside `server.ts` and `setupPage.ts`.
- P8: `setup` returns a Promise (a port of its own is only known once it listens); `own`, `onPairing` and `check` are added. contracts.md says the rest.
- The 20 connections a minute are WebSocket connections that passed the `Host` and `Origin` checks, not the page's file requests. Open sockets are capped at 32 for each address and 100 in all. The reviewer accepted this, given the cap for each address.
- Failed tries are a wrong code, a bad or late signature, an unknown device and junk before signing. A success clears the count. `full` isn't one.
- `start` refuses a public address.
- What NetBird's interface looks like on this Mac wasn't checked: it isn't installed. `utun*` covers its usual one.
- Tests were written a module at a time (rules, then server and setup page), each seen failing before its code existed, not one behavior at a time. `listAddresses`, the renewal fallback and TLS 1.3 after renewal were tested after the code, and so was `setup` over a damaged root.
- A certificate that can't be renewed is kept until it expires. Only then is a new chain made, which phones have to trust again.
- A ping ends a phone's connection, since a browser can't send one. The setup page has no cap for each address: it holds 32 sockets in all, and is open only on a VPN.

Hand-off:

**From the phone-01 review:** `renewServer` throws for an address its intermediate doesn't permit. Catch and log it (`C-SAFE`), and call `makeChain` for a new address. The macOS-only forged-certificate test never runs in CI (Linux), so run `test/phone-cert.test.cjs` on a Mac after any change to the certificate encoding.
