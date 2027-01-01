# Phone Relay Cryptography & Noise Security Review

**Status:** Accepted for Stage 1 (`relay-01`), 31 December 2026  
**Scope:** Electron main (Node 20) and hosted phone PWA (mobile Safari / Chrome) over an untrusted Cloudflare Worker + Durable Object WebSocket relay.  
**References:** [Phone relay design](../designs/phone-relay.md) · [Noise Protocol Framework Rev. 34](https://noiseprotocol.org/noise.html)

---

## 1. Threat Model & Security Goals (`C-E2E`)

The Cloudflare Worker and SQLite Durable Object (`relay.<domain>`) are treated as **untrusted network intermediaries** that can observe metadata (route ID, channel ID, timing, frame sizes), drop, delay, duplicate, reorder, swap across channels, or inject WebSocket frames.

The end-to-end cryptographic layer must guarantee:

1. **Confidentiality & integrity:** The relay cannot read or forge inner office messages (`FromOffice` / `FromPhone`).
2. **Mutual authentication:** After QR pairing, neither the relay nor an unauthenticated peer can impersonate the desktop or a paired phone.
3. **Pairing secret binding:** During initial pairing, a peer that does not hold the ≥256-bit QR fragment secret (`s`) cannot complete a handshake or trigger a verification prompt on the desktop, even if it knows the public `routeId` and `desktopPublicKey`.
4. **Forward secrecy & replay/reorder/channel-confusion resistance:** Each connection establishes fresh ephemeral X25519 keys and uses directional AEAD cipher states with strict sequential 64-bit counters (`n = 0, 1, 2, ...`). Replayed, reordered, bit-flipped, or cross-channel frames fail AEAD verification immediately.
5. **No custom cryptography:** All primitives and handshake state transitions follow the Noise Protocol Framework Revision 34 specification verbatim.

---

## 2. Library Evaluation

Every candidate was evaluated for compatibility with **Node 20 (Electron main)**, **modern mobile browsers (Vite PWA bundle)**, **PSKs for QR-pinned pairing**, **handshake hash (`h`) access for verification codes**, and **maintenance/audit posture**.

| Candidate | Primitives & Runtime | PSK Pairing & `h` Access | Electron / Browser Fit | Verdict |
|---|---|---|---|---|
| **`libsodium-wrappers` (`^0.8.4`, already in `package.json`) + spec-exact Noise Rev. 34 engine (`src/shared/phone/noise.ts`)** | `jedisct1/libsodium` C library compiled to constant-time WASM/JS (`crypto_scalarmult` X25519, `crypto_aead_chacha20poly1305_ietf`, `crypto_generichash` BLAKE2b-512, `randombytes_buf`) | Supports `IKpsk1`, `IKpsk2`, `IK`, `KK`, and exact `h` extraction per Noise Rev. 34 | Already installed; zero native N-API addons (`electron-rebuild` unaffected); identical synchronous API in Node 20 and browser once `sodium.ready` resolves | **Selected** |
| `noise-handshake` (`4.2.1`, Holepunch) | `sodium-universal` → `sodium-native` (native C++ N-API) in Node, `sodium-javascript` (pure JS) in browser | Supports `psk0` only ("Other psk positions are not currently supported") | Pulls native N-API bindings into Electron and pure-JS crypto in browser; lacks `psk1`/`psk2` | Rejected |
| `@chainsafe/libp2p-noise` (`17.0.0`) | `@noble/curves`, `@noble/ciphers`, `@noble/hashes` + 10 `@libp2p/*` / protobuf deps | Hardcodes `Noise_XX_25519_ChaChaPoly_SHA256` with libp2p peer-ID signatures; no PSK patterns | Heavy libp2p coupling; incompatible with QR-pinned `IKpsk1` / `KK` | Rejected |
| `noise-c.wasm` (`0.4.0`) | Emscripten WASM build of `rweather/noise-c` | Full Noise support | Unmaintained since 2019; Emscripten async glue complicates Electron CJS + Vite PWA bundling | Rejected |
| `noise-protocol` (`3.0.2`, emilbayes) | `sodium-universal` v4 + `hmac-blake2b` | Basic patterns only | Unmaintained since 2020; legacy `sodium-universal` v4 native dependency | Rejected |
| `@noble/{curves,ciphers,hashes}` | Audited pure-JS primitives | Requires custom Noise state machine | Adds 3 new dependencies when `libsodium-wrappers` (constant-time WASM) is already present | Not needed |

### Selection Details: `Noise_*_25519_ChaChaPoly_BLAKE2b` over `libsodium-wrappers`

- **DH (`25519`):** `crypto_scalarmult` / `crypto_scalarmult_base`. `libsodium` enforces RFC 7748 clamping and rejects weak/all-zero low-order points.
- **AEAD (`ChaChaPoly`):** `crypto_aead_chacha20poly1305_ietf_{encrypt,decrypt}` (RFC 8439, 32-byte key, 16-byte Poly1305 tag, 12-byte nonce formatted per Noise Rev. 34 §12.1 as `0x00000000 || uint64le(n)`).
- **Hash (`BLAKE2b`):** `crypto_generichash(64, input, null)` (`HASHLEN = 64`, `BLOCKLEN = 128`, RFC 7693). Selected over `SHA256` because `libsodium-wrappers` 0.8.4 slim build includes `crypto_generichash` (BLAKE2b) natively in WASM without needing the larger `-sumo` bundle or async `SubtleCrypto` calls inside the synchronous Noise state machine. `HMAC-BLAKE2b` and `HKDF` follow Noise Rev. 34 §4.3 and §12.2 verbatim.
- **Verification:** `test/phone-relay-crypto.test.cjs` cross-checks `BLAKE2b-512`, `HMAC-BLAKE2b`, `HKDF`, X25519, and `ChaCha20-Poly1305` against Node's independent `node:crypto` OpenSSL implementations, alongside Noise handshake transcripts.

---

## 3. Selected Handshake Patterns & Prologue Binding

Every handshake uses a deterministic, length-prefixed binary `prologue` constructed identically on desktop and phone:

```
prologue = "office-species-noise-v1" || len+opening || len+utf8(mode) || len+utf8(routeId) || len+utf8(channelId)
```

where each length is one byte, `opening` is the phone's 5 opening bytes, `mode` is `'pair'` or `'session'`, `routeId` is the installation's opaque relay route ID, and `channelId` is `'pair'` during pairing or the device's assigned `channelId` on reconnect. The phone is always the Noise **Initiator** and the desktop is always the Noise **Responder**.

Both handshake messages come behind an opening, sent in the clear (`src/shared/phone/channel.ts`): `'O'`, `'S'`, `use`, `min`, `max`. The last three are one byte each: the protocol version the sender uses, and the lowest and highest it can speak. `RELAY_PROTOCOL_VERSION` is `2`, and so is the lowest.

- **The phone's opening** is in the prologue, so a changed one makes the handshake fail. The phone takes `use` from the QR code, and later from its pairing record.
- **The desktop's opening** comes too late for the prologue. The desktop repeats its `min` and `max` in the encrypted payload of its handshake message, and the phone ends the connection if they differ.
- **A desktop that can't speak `use`** answers with its opening alone and closes. That isn't authenticated, so the phone only shows that one end needs an update, keeps its pairing and tries again.

### 3.1 Initial QR-Pinned Pairing: `Noise_IKpsk1_25519_ChaChaPoly_BLAKE2b`

Before connecting, the phone scans the QR URL fragment (`X1`):

```
https://phone.<domain>/#v=1&r=<routeId>&t=<pairingTicket>&k=<desktopPubKeyB64u>&s=<pairingSecretB64u>&l=<lang>
```

- `k` (`desktopPubKeyB64u`): 32-byte X25519 static public key of the desktop (`s_desktop`).
- `s` (`pairingSecretB64u`): 32-byte (256-bit) single-use CSPRNG pairing secret (`psk`), never sent to the relay Worker.

Pattern tokens:

```
<- s
...
-> e, es, s, ss, psk
<- e, ee, se
```

**Why `IKpsk1` rather than `IKpsk2`:**
- In `IKpsk2`, the PSK is mixed at the end of Message 2 (`<- e, ee, se, psk`). Consequently, Message 1 (`-> e, es, s, ss`) does not authenticate the QR secret `s`: any attacker or malicious relay knowing only the public `routeId` and `k` could send a synthetic Message 1, pass `readMessage`, reply with Message 2, and cause the desktop to display a bogus pairing verification code on the user's screen.
- In `IKpsk1`, `psk` is mixed via `MixKeyAndHash(psk)` at the end of Message 1 (`-> e, es, s, ss, psk`) right after `es` and `ss`. The desktop's `readMessage(msg1)` immediately verifies `psk`, `s_desktop`, `s_phone`, and `prologue` before sending Message 2 or surfacing a verification code to the user.
- Message 2 (`<- e, ee, se`) mixes fresh desktop ephemerals (`ee`, `se`), providing full forward secrecy and KCI resistance while proving to the phone that the responder holds both `s_desktop` and `psk`.

### 3.2 Subsequent Reconnects: `Noise_KK_25519_ChaChaPoly_BLAKE2b`

Once paired, both ends hold each other's pinned static X25519 public key (`s_desktop` in phone IndexedDB; `s_phone` in desktop sealed `DeviceStore` keyed by `channelId`).

Pattern tokens:

```
-> s
<- s
...
-> e, es, ss
<- e, ee, se
```

- Neither static public key is transmitted on the wire during reconnects.
- The desktop looks up the expected `s_phone` from the outer relay envelope's `channelId` (`X2`) and binds `channelId` inside the Noise `prologue`.
- If a malicious relay swaps two phones' sockets or replays a handshake across channels, `es` / `ss` / `prologue` immediately fail decryption in `readMessage(msg1)`.
- Both messages incorporate fresh ephemerals (`e_phone`, `e_desktop`), yielding fresh directional session keys on every reconnect.

---

## 4. Verification-Code Derivation

At handshake completion (`Split()`), both parties hold the identical 64-byte final handshake hash `h`, which commits to the Noise protocol name, `prologue` (the phone's opening, `mode`, `routeId`, `channelId`), both static public keys (`s_desktop`, `s_phone`), both ephemerals (`e_phone`, `e_desktop`), and the QR pairing secret (`psk`).

Both sides independently derive a 6-digit Short Authentication String (SAS) locally without transmitting it over the relay:

1. Compute a 32-byte domain-separated digest: `d = BLAKE2b-256("office-species-verify-v1" || h)`.
2. Read successive 32-bit big-endian unsigned integers `u` from `d` using rejection sampling (`limit = floor(2^32 / 10^6) * 10^6 = 4_294_000_000`; re-hash `d = BLAKE2b-256(d)` in the <10^-29 case all 8 words exceed `limit`) so all `1,000,000` codes (`000000`–`999999`) are strictly uniform with zero modulo bias.
3. Format as `String(u % 1_000_000).padStart(6, '0')`.

Because `h` binds `psk`, `s_desktop`, `s_phone`, and `prologue`, matching codes confirm both devices authenticated the same QR secret and key exchange.

---

## 5. Transport Framing, Replay & Tamper Handling

- **Directional ciphers:** Initiator sends on `c1` and receives on `c2`; Responder sends on `c2` and receives on `c1`.
- **Strict sequential nonces:** Each `CipherState` maintains a monotonic 64-bit counter `n` starting at `0` (`MAX_NONCE = 2^64 - 1`, reserved for Noise `REKEY` and forbidden for transport messages).
- **Ordered-stream replay/reorder rejection:** Because WebSockets provide an ordered stream per channel, the receiver expects counter `n` without transmitting the nonce on the wire. Replaying frame `k`, reordering frame `k+1` ahead of `k`, dropping a frame, or flipping any ciphertext/tag bit fails AEAD authentication (`decrypt` throws) and leaves `n` unincremented (per Noise Rev. 34 §5.1). Callers must close and re-handshake the channel on any transport decryption error.
- **Outer envelope bounds (`X2`):** Compact binary multiplexing header (`version = 0x02`, `kind`, `channelId`, `connection`) caps total outer frames at `PHONE_LIMITS.relayFrameBytes` (`65_608` bytes): one whole Noise message of up to 65,535 bytes behind the longest header.
- **Messages in parts:** After the handshake each message is split into parts of a marker byte (`1`: more follow, `0`: the last) and up to 65,518 bytes. Each part is encrypted on its own and is one frame. Every part but the last is full. A whole message may have 1,048,576 bytes from the office (17 parts) and 65,536 from a phone (2 parts), and has to be whole within 30 seconds of its first part. Anything else ends the connection.
- **Connection numbers (`X2`):** The relay numbers each socket it accepts, and both ends drop frames that don't carry the channel's current number, so a late frame can't reach a newer connection. The number is routing data outside the Noise channel and proves nothing: a relay that lies about it can only drop frames or misdeliver ciphertext that fails authentication.

---

## 6. Key Storage & Browser TCB Acceptance (`C-STORAGE`)

- **Desktop (Electron main):** `desktopSecretKey` and per-device channel metadata are stored inside the `safeStorage`-encrypted sealed store (`<userData>/phone/secrets.json`, preserving Linux `ownSealOnly`).
- **Phone PWA (IndexedDB):** Standard Noise handshakes over X25519 + ChaCha20-Poly1305 + BLAKE2b cannot use non-exportable WebCrypto `CryptoKey` handles: `SubtleCrypto` does not expose raw X25519 DH outputs for Noise `HKDF-BLAKE2b` key-chaining and does not support `ChaCha20-Poly1305` in mobile Safari/Chromium. Therefore, the phone's 32-byte X25519 static secret key (`deviceSecretKey`) is stored as extractable bytes in a versioned IndexedDB record (`office-species-phone` v2).
- **Accepted Threat Model:** The hosted PWA origin (`phone.<domain>`) is already inside the Trusted Computing Base (TCB): any attacker able to execute JavaScript in that origin can already read decrypted office state and issue commands during an active session, even if the static key were non-exportable. To protect that TCB, the PWA requires:
  1. Strict Content Security Policy (`script-src 'self'`, no `unsafe-inline`, no third-party scripts or analytics).
  2. Text-only rendering of agent output and approval fields (`SavedView` stripped via `withoutActions()`).
  3. Reviewed releases, protected Cloudflare Pages deploy credentials, and tested Service Worker rollback.
  4. Approvals kept disabled by default until Stage 5 hosted-code deployment controls receive explicit sign-off (`C-GATES`).
