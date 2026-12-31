# Published Noise test vectors

`cacophony.json` holds two vectors, every value unchanged, from the vector file of cacophony, a Haskell implementation of the Noise Protocol Framework. They are for the two protocols the phone relay uses:

- `Noise_IKpsk1_25519_ChaChaPoly_BLAKE2b`, for pairing
- `Noise_KK_25519_ChaChaPoly_BLAKE2b`, for reconnecting

Source: https://github.com/haskell-cryptography/cacophony/blob/8ee9d41e34a1a596cfa3ab12aa4069ff87dc1247/vectors/cacophony.txt

- Commit: `8ee9d41e34a1a596cfa3ab12aa4069ff87dc1247`, downloaded on 2026-12-31
- SHA-256 of the whole source file: `3bde7c09a6f349ee11c825c50fcc02649f8f02a47c857a459206b357f9386cae`
- Licence: the Unlicense (public domain), https://github.com/haskell-cryptography/cacophony/blob/8ee9d41e34a1a596cfa3ab12aa4069ff87dc1247/LICENSE

The private keys in it are published test values. Don't edit the vectors to make a test pass: a difference means that `src/shared/phone/noise.ts` no longer follows the standard.
