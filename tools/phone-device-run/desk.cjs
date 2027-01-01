'use strict';
// The real built desktop, in a throwaway folder, driven over HTTP on this computer. Start relay.mjs first.
//   npm run build && node tools/phone-device-run/desk.cjs <control port> <en|ja>
//   curl 127.0.0.1:<control port>/<settings | on | newcode | code | digits | accept | decline | remove | state | section | shot | job | errors | quit>
// `code` is the QR code's text, for the development app's entry. A second one, on another port, is another computer to
// replace the first with. Linux has no keyring here, so it gets demo-phone.cjs's stand-in.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { office } = require('../demo-office.cjs'); const { words } = require('../app-driver.cjs');
const [port, code] = process.argv.slice(2); const text = words(code); const jsqr = require('jsqr');
const seal = () => (process.platform !== 'linux' && !process.argv.includes('--stand-in-seal') ? '' : `const { safeStorage } = require('electron'); const crypto = require('node:crypto');
  const aes = (make, bytes) => { const c = crypto[make]('aes-256-cbc', Buffer.alloc(32, 7), Buffer.alloc(16, 7)); return Buffer.concat([c.update(bytes), c.final()]); };
  safeStorage.isEncryptionAvailable = () => true;
  safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
  safeStorage.encryptString = (text) => aes('createCipheriv', Buffer.from(text, 'utf8'));
  safeStorage.decryptString = (bytes) => aes('createDecipheriv', bytes).toString('utf8');`);
(async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-device-run-'));
  const ui = await office({ code, out, seconds: 36000, workers: ['pig', 'frog'], watch: seal, env: { OFFICE_SPECIES_RELAY_ORIGIN: 'http://127.0.0.1:8787' }, config: { keepWorkingOnClose: true, autoUpdate: false } });
  const wait = async (js, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) { const v = await ui.run(js); if (v) return v; } return 'TIMEOUT'; };
  const named = (name) => wait(`(() => { const b = [...document.querySelectorAll('button, [role=tab]')].find((e) => [e.textContent.trim(), e.getAttribute('aria-label'), e.getAttribute('title')].includes(${JSON.stringify(name)})); b?.click(); return !!b; })()`);
  const click = (sel) => wait(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  const S1 = (sel) => `document.querySelector('${sel}')`;
  const act = {
    settings: async () => { await named(text.shell.settings); await named(text.settings.nav.phone); return wait(`!!${S1('[data-phone-section]')}`); },
    on: async () => { await click('[data-phone-connect-box] button'); return wait(`${S1('[data-phone-qr]')} ? 'qr' : ${S1('[data-phone-error]')}?.textContent`); },
    newcode: async () => { await ui.run('window.cth.phoneNewCode().then(()=>1)'); return 'ok'; },
    code: async () => {
      await wait(`!!${S1('[data-phone-qr]')}`);
      const px = await ui.run(`(async () => { const img = ${S1('[data-phone-qr]')}; await img.decode(); const c = Object.assign(document.createElement('canvas'), { width: 600, height: 600 }); const p = c.getContext('2d'); p.fillStyle = '#fff'; p.fillRect(0,0,600,600); p.drawImage(img,20,20,560,560); const { data } = p.getImageData(0,0,600,600); let d=''; for (let i=0;i<data.length;i+=4) d += data[i]<128?1:0; return d; })()`);
      return (jsqr.default ?? jsqr)(Uint8ClampedArray.from({ length: 1440000 }, (_, i) => (i % 4 < 3 && px[i >> 2] === '1' ? 0 : 255)), 600, 600)?.data ?? 'UNREADABLE';
    },
    digits: () => wait(`${S1('[data-phone-check]')}?.textContent`),
    accept: () => click('[data-phone-pair] button'),
    decline: () => wait(`(() => { const b = [...document.querySelectorAll('[data-phone-waiting] button')].at(-1); b?.click(); return b?.textContent; })()`),
    remove: async () => { await click('[data-phone-remove] button'); return click('[data-phone-confirm] button'); },
    state: () => ui.run('window.cth.phoneState().then((s) => JSON.stringify({ relay: s.relayStatus, phones: s.phones.map((p) => [p.name, p.mode, p.connected]), failed: s.pairingFailed }))'),
    section: () => ui.run(`${S1('[data-phone-section]')}?.innerText`),
    shot: async () => { await ui.picture(out + '/desk.png'); return out + '/desk.png'; },
    job: async () => { const id = 'job-' + Date.now(); await ui.hook('god', 'UserPromptSubmit', { prompt: 'Fix the login page' }); ui.mail('god', { to: 'pig', act: 'request', subject: 'Fix the login page', job: id }); await ui.reaches(id, 'assigned'); return id; },
    errors: () => JSON.stringify(ui.errors), quit: async () => { await ui.close(); setTimeout(() => process.exit(0), 200); return 'bye'; }
  };
  http.createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; try { const k = q.url.slice(1); r.end(String(k === 'run' ? await ui.run(b) : await act[k]()) + '\n'); } catch (e) { r.end('ERR ' + e.message + '\n'); } }).listen(+port, '127.0.0.1');
  console.log('ready', ui.at());
})().catch((e) => { console.error(e, e.log?.()); process.exit(1); });
