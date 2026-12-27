'use strict';
// So that a check fails and says why, and never just hangs.

/** The promise's answer, or a failure that names what was waited for. */
function within(what, promise, ms = 20_000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms / 1000} s waiting for ${what}`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** A limit on a whole run: past it the process exits with 1, and so runs its `exit` handlers. `at` notes the step it's on. */
function runLimit(name, ms) {
  let step = 'the start';
  setTimeout(() => {
    console.error(`${name} was stopped after ${ms / 1000} s, its limit. It was at: ${step}`);
    process.exit(1);
  }, ms).unref();
  return { at: (now) => { step = now; } };
}

module.exports = { within, runLimit };
