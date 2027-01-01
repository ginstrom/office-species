// The stand-in relay on 18787, behind a door on 8787 that can be shut. GET 127.0.0.1:47912/<cut | down | up | log | log50>:
// `cut` shuts out the phones, `down` everybody. The log says which sockets open and close, without their IDs.
// A request for a ticket is logged as `phone`, also when the desktop makes it.
import net from 'node:net'; import http from 'node:http';
const { startStandinRelay } = await import('../../relay/local/standin.mjs');
await startStandinRelay({ host: '127.0.0.1', port: 18787 });
const lines = []; const say = (x) => { const l = new Date().toISOString().slice(11, 23) + ' ' + x; lines.push(l); console.log(l); };
let mode = 'up', n = 0; const open = new Map();
net.createServer((a) => {
  const id = ++n; let role = null, b = null;
  a.on('error', () => {});
  a.once('data', (first) => {
    const path = first.toString('latin1').split(' ')[1] ?? ''; 
    role = /ws\/desktop|register|revoke|reset/.test(path) ? 'desktop' : 'phone';
    const kind = path.replace(/\?.*/, '').replace(/[A-Za-z0-9_-]{12,}/g, '*');
    if (mode === 'down' || (mode === 'cut' && role === 'phone')) { say(`#${id} ${role} ${kind} refused`); a.destroy(); return; }
    say(`#${id} ${role} ${kind} open`);
    b = net.connect(18787, '127.0.0.1'); open.set(id, { a, b, role });
    b.on('error', () => {}); b.write(first); a.pipe(b); b.pipe(a);
    const end = (who) => () => { if (open.delete(id)) say(`#${id} ${role} ${kind} closed by ${who}`); a.destroy(); b.destroy(); };
    a.on('close', end(role)); b.on('close', end('relay'));
  });
}).listen(8787, '127.0.0.1');
http.createServer((q, r) => { const d = q.url.slice(1);
  if (['up', 'cut', 'down'].includes(d)) { mode = d; say('== ' + d); for (const o of open.values()) if (d === 'down' || (d === 'cut' && o.role === 'phone')) { o.a.destroy(); } }
  r.end(d.startsWith('log') ? lines.slice(-(+d.slice(3) || 20)).join('\n') + '\n' : mode + '\n'); }).listen(47912, '127.0.0.1');
say('ready');
