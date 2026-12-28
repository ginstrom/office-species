// S2's checks. Each shows a tick or a cross with the error's own text, and tells the Mac.
const standalone = matchMedia('(display-mode: standalone)').matches;
const $ = (selector) => document.querySelector(selector);
const stamp = (at) => new Date(at).toLocaleString('ja-JP');
const why = (error) => `${error?.name ?? 'Error'}: ${error?.message ?? error}`;
const mark = (ok) => (ok === null ? '・' : ok ? '✅ ' : '❌ ');

const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (res) => {
    if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`);
    return res.json();
  });
const report = (check, ok, detail, extra) =>
  post('/report', { check, ok, detail: `${detail}${standalone ? ' (in the installed app)' : ' (in a browser tab)'}`, ...extra }).catch(() => {});

/** `ok` is true, false, or null for "not yet". What's kept is shown again on the next start. */
function show(id, ok, detail, { keep = false, extra } = {}) {
  const line = $(`#${id} .state`);
  line.textContent = `${mark(ok)}${detail}`;
  line.className = `state ${ok === null ? '' : ok ? 'ok' : 'ng'}`;
  if (keep) localStorage.setItem(`s2.${id}`, JSON.stringify({ ok, detail }));
  if (ok !== null) report(id, ok, detail, extra);
}
function restore(id, otherwise) {
  const kept = JSON.parse(localStorage.getItem(`s2.${id}`) ?? 'null');
  const line = $(`#${id} .state`);
  line.textContent = kept ? `${mark(kept.ok)}${kept.detail}` : `・${otherwise}`;
  line.className = `state ${!kept || kept.ok === null ? '' : kept.ok ? 'ok' : 'ng'}`;
}

// The questions only a person can answer.
for (const ask of document.querySelectorAll('[data-ask]')) {
  const name = ask.dataset.ask;
  const press = (value) => ask.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === value)));
  press(localStorage.getItem(`s2.ask.${name}`));
  ask.addEventListener('click', (event) => {
    const value = event.target.dataset?.value;
    if (!value) return;
    localStorage.setItem(`s2.ask.${name}`, value);
    press(value);
    report(`you said, ${name}`, true, value);
  });
}

// Which phone and browser this is, for the table of results.
(async () => {
  let text = navigator.userAgent;
  try {
    const d = await navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion', 'fullVersionList']);
    const browser = d.fullVersionList.filter((b) => !/not.a.brand/i.test(b.brand)).map((b) => `${b.brand} ${b.version}`).join(', ');
    text = `${d.model || 'unknown phone'}, ${d.platform} ${d.platformVersion}, ${browser}`;
  } catch { /* the plain user agent will do */ }
  $('#device').textContent = text;
  report('device', true, text);
})();

// 1. Service worker. A certificate that isn't trusted makes this fail, even after clicking past the warning.
let registration;
(async () => {
  try {
    await navigator.serviceWorker.register('/sw.js');
    registration = await navigator.serviceWorker.ready;
    show('sw', true, '登録できました / Registered');
  } catch (error) {
    show('sw', false, why(error));
  }
})();

// 2. Installing.
let offer;
addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  offer = event;
  $('#installButton').hidden = false;
  show('install', null, 'インストールできます / Chrome offers to install');
  report('install offered', true, 'beforeinstallprompt fired');
});
$('#installButton').addEventListener('click', async () => {
  $('#installButton').hidden = true;
  await offer.prompt();
  const { outcome } = await offer.userChoice;
  report('install prompt', outcome === 'accepted', outcome);
});
addEventListener('appinstalled', () => show('install', true, 'Chrome が追加しました。アプリの一覧とアイコンを確かめてください / Chrome added it: now look in the app list, and at the icon'));
(async () => {
  // A shortcut opens this way too, so it doesn't show that Chrome installed an app.
  if (standalone) return show('install', true, 'アドレスバーなしで開いています。ショートカットでも同じなので、下の質問で確かめます / No address bar. A shortcut does this too: the questions below tell them apart');
  const installed = await navigator.getInstalledRelatedApps?.().catch(() => []) ?? [];
  if (installed.length) return show('install', true, `Chrome: インストール済み / Chrome says it's installed as ${installed.map((a) => a.platform).join(', ')}. Open it from its icon.`);
  if (!offer) $('#install .state').textContent = '・ブラウザで開いています / Open in the browser';
})();

// 3. A key that can't be exported.
const database = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('s2', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('keys');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const stored = async (mode, work) => {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', mode);
    const request = work(tx.objectStore('keys'));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
};
async function checkKey(justMade) {
  const kept = await stored('readonly', (keys) => keys.get('device'));
  if (!kept) return false;
  const { privateKey, publicKey } = kept.pair;
  const data = new TextEncoder().encode('office-species-s2');
  const algorithm = { name: 'ECDSA', hash: 'SHA-256' };
  const signature = await crypto.subtle.sign(algorithm, privateKey, data);
  if (!await crypto.subtle.verify(algorithm, publicKey, signature, data)) throw new Error('the signature does not verify');
  if (privateKey.extractable) throw new Error('the key can be exported');
  show('key', true, justMade
    ? `作りました(${stamp(kept.at)})。アプリを終了し、スマホを再起動して開き直してください / Made. Close the app, restart the phone, open again`
    : `${stamp(kept.at)} の鍵が残っていて署名できます / The key from then is still here and signs`,
  { extra: { keyMadeAt: kept.at } });
  return true;
}
$('#makeKey').addEventListener('click', async () => {
  try {
    if (await checkKey(false)) return;
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    await stored('readwrite', (keys) => keys.put({ pair, at: Date.now() }, 'device'));
    await navigator.storage?.persist?.();
    await checkKey(true);
  } catch (error) {
    show('key', false, why(error));
  }
});

// 4. The camera and the QR code.
let config, stream;
const video = $('#camera video');
function stopCamera() {
  stream?.getTracks().forEach((track) => track.stop());
  stream = undefined;
  video.hidden = true;
}
$('#scan').addEventListener('click', async () => {
  if (stream) {
    stopCamera();
    return restore('camera', 'まだ / Not yet');
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } });
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    show('camera', null, 'Mac の QR コードに向けてください / Point it at the QR code on the Mac');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const look = () => {
      if (!stream) return;
      if (video.videoWidth) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        context.drawImage(video, 0, 0);
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        const found = jsQR(data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' });
        if (found?.data) {
          stopCamera();
          const ours = found.data.startsWith(`${location.origin}/#s2-`);
          return show('camera', ours, ours ? '読み取れました / Read the code' : `別の QR コードです / Another code: ${found.data.slice(0, 80)}`, { keep: true });
        }
      }
      requestAnimationFrame(look);
    };
    look();
  } catch (error) {
    stopCamera();
    show('camera', false, why(error), { keep: true });
  }
});

// 5. Alerts. Permission has to be asked straight from the tap.
const bytes = (base64url) => Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
$('#allow').addEventListener('click', async () => {
  try {
    if (!('Notification' in window) || !registration?.pushManager) throw new Error('通知が使えません / No alerts here (is the service worker registered?)');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error(`許可されていません / Not allowed: ${permission}`);
    show('alerts', null, 'Google に登録しています / Registering with Google');
    // It can wait for ever, and a page that shows nothing looks like a dead button.
    const inTime = (promise) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('30秒待っても返事がありません / No answer in 30 seconds')), 30_000))]);
    const options = { userVisibleOnly: true, applicationServerKey: bytes(config.publicKey) };
    let subscription;
    try {
      subscription = await inTime(registration.pushManager.subscribe(options));
    } catch (error) {
      // A subscription made with an older key stands in the way.
      const old = error.name === 'InvalidStateError' && await inTime(registration.pushManager.getSubscription());
      if (!old) throw error;
      await old.unsubscribe();
      subscription = await inTime(registration.pushManager.subscribe(options));
    }
    $('#pushed').textContent = '';
    await post('/subscribe', subscription.toJSON());
    show('alerts', true, '15秒後に送ります / Sending in 15 seconds', { keep: true });
  } catch (error) {
    show('alerts', false, why(error), { keep: true });
  }
});
async function googleSaid() {
  const result = await fetch('/result').then((res) => res.json()).catch(() => null);
  if (!result) return;
  const taken = result.status >= 200 && result.status < 300;
  $('#pushed').textContent = `${taken ? '✅' : '❌'} Google: ${result.status ?? '—'} ${result.text} (${stamp(result.at)})`;
}
setInterval(() => { if (!document.hidden) googleSaid(); }, 3000);
googleSaid();

// 6. Where a tap on the alert lands. The service worker knows whether the app was open.
function tapped(how) {
  show(how, true, `通知から開きました(${stamp(Date.now())}) / Opened from the alert`, { keep: true });
  $(`#${how}`).scrollIntoView();
}
restore('closed', 'アプリを終了してから、通知をタップしてください / Close the app, then tap an alert');
restore('open', 'アプリを開いたまま、通知をタップしてください / With the app open, tap an alert');
navigator.serviceWorker?.addEventListener('message', (event) => { if (event.data?.tapped === 'open') tapped('open'); });
function fromAlert() {
  if (location.hash !== '#/tap/closed') return;
  history.replaceState(null, '', '/');
  tapped('closed');
}
fromAlert();
addEventListener('hashchange', fromAlert);

// 7. Badge.
async function badge(count) {
  try {
    if (!navigator.setAppBadge) throw new Error('このブラウザーにはありません / setAppBadge is not here (expected on Android)');
    await (count ? navigator.setAppBadge(count) : navigator.clearAppBadge());
    show('badge', true, count ? `${count} にしました。アイコンを見てください / Set to ${count}: look at the icon` : '消しました / Cleared', { keep: true });
  } catch (error) {
    show('badge', false, why(error), { keep: true });
  }
}
$('#setBadge').addEventListener('click', () => badge(3));
$('#clearBadge').addEventListener('click', () => badge(0));

restore('camera', 'まだ / Not yet');
restore('alerts', 'まだ / Not yet');
restore('badge', 'まだ / Not yet');
show('key', null, '確認中 / Checking');

fetch('/config').then((res) => res.json()).then(async (answer) => {
  config = answer;
  if (await checkKey(false)) return;
  if (standalone && config.keyMadeAt) show('key', false, `${stamp(config.keyMadeAt)} に作った鍵が消えています / The key made then is gone`);
  else show('key', null, 'まだ鍵がありません / No key yet');
}).catch((error) => show('key', false, why(error)));

document.addEventListener('visibilitychange', () => (document.hidden ? stopCamera() : googleSaid()));
