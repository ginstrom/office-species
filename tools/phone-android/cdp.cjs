#!/usr/bin/env node
'use strict';
/**
 * Chrome on our emulator, through its debugging port.
 *
 *   node tools/phone-android/cdp.cjs <expression>   run it in the page that's showing, as if tapped
 */

const { execFileSync } = require('node:child_process');

const PORT = 9333;

function forward() {
  execFileSync('adb', ['-s', 'emulator-5590', 'forward', `tcp:${PORT}`, 'localabstract:chrome_devtools_remote']);
}

/** A connection to one page: `send(method, params)`. */
async function connect(page) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message);
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(new Error(`${method}: no answer in 45 seconds`)), 45_000);
    waiting.set(n, (m) => {
      clearTimeout(timer);
      if (m.error) reject(new Error(`${method}: ${m.error.message}`));
      else resolve(m.result);
    });
    socket.send(JSON.stringify({ id: n, method, params }));
  });
  return { send, close: () => socket.close() };
}

const pages = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((p) => p.type === 'page');

module.exports = { forward, connect, pages };

if (require.main === module) {
  (async () => {
    forward();
    // A tab behind the installed app's window can't ask for anything, so take the one on screen.
    let page, tab;
    for (const candidate of await pages()) {
      const open = await connect(candidate);
      const { result } = await open.send('Runtime.evaluate', { expression: 'document.visibilityState', returnByValue: true });
      if (result.value === 'visible') { page = candidate; tab = open; break; }
      open.close();
    }
    if (!page) throw new Error('No page is on screen');
    const { result, exceptionDetails } = await tab.send('Runtime.evaluate', { expression: process.argv[2], awaitPromise: true, returnByValue: true, userGesture: true });
    console.log(page.url);
    console.log(exceptionDetails ? exceptionDetails.text : JSON.stringify(result.value));
    tab.close();
  })().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
