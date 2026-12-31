'use strict';
/** The bytes a key signs: what for, in which session, and what. Both ends use this one. */
exports.statement = (purpose, handshakeHash, text) => {
  const head = new TextEncoder().encode(`office-species-${purpose}-v1\n`);
  const body = new TextEncoder().encode(`\n${text}`);
  const out = new Uint8Array(head.length + handshakeHash.length + body.length);
  out.set(head);
  out.set(handshakeHash, head.length);
  out.set(body, head.length + handshakeHash.length);
  return out;
};
