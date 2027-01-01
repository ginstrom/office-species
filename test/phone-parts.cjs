'use strict';
// For tests that speak as one end of a phone connection themselves: messages in parts, as both ends send them.

const loadTs = require('./load-ts.cjs');
const { createJoiner, splitMessage } = loadTs('src/shared/phone/channel.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/** The encrypted frames of one message. Text goes as it is, anything else as JSON. */
const sealed = (session, message) =>
  splitMessage(textEncoder.encode(typeof message === 'string' ? message : JSON.stringify(message))).map((part) => session.encrypt(part));

/** Takes one connection's frames, and returns a message that's whole, or else null. */
function opener(session, maxBytes = PHONE_LIMITS.officeMessageBytes) {
  const joiner = createJoiner(maxBytes);
  return (frame) => {
    const whole = joiner.push(session.decrypt(frame));
    return whole && JSON.parse(textDecoder.decode(whole));
  };
}

module.exports = { sealed, opener };
