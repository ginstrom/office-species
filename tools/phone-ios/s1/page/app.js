// S1's checks, one at a time. Each shows a tick or a cross with the error's own text.
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const $ = (selector) => document.querySelector(selector);
const stamp = (at) => new Date(at).toLocaleString('ja-JP');
const why = (error) => `${error?.name ?? 'Error'}: ${error?.message ?? error}`;

const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (res) => {
    if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`);
    return res.json();
  });

/** `ok` is true, false, or null for "not yet". What's kept is shown again on the next start. */
function show(id, ok, detail, { keep = false, extra } = {}) {
  const line = $(`#${id} .state`);
  line.textContent = `${ok === null ? '・' : ok ? '✅ ' : '❌ '}${detail}`;
  line.className = `state ${ok === null ? '' : ok ? 'ok' : 'ng'}`;
  if (keep) localStorage.setItem(`s1.${id}`, JSON.stringify({ ok, detail }));
  if (ok !== null) post('/report', { check: id, ok, detail: `${detail}${standalone ? '' : ' (not from the Home Screen)'}`, ...extra }).catch(() => {});
}
function restore(id, otherwise) {
  const kept = JSON.parse(localStorage.getItem(`s1.${id}`) ?? 'null');
  const line = $(`#${id} .state`);
  line.textContent = kept ? `${kept.ok === null ? '・' : kept.ok ? '✅ ' : '❌ '}${kept.detail}` : `・${otherwise}`;
  line.className = `state ${!kept || kept.ok === null ? '' : kept.ok ? 'ok' : 'ng'}`;
}

// 1. Home Screen.
show('home', standalone, standalone ? 'ホーム画面から / From the Home Screen' : 'ブラウザで開いています / Open in the browser');
$('#install').hidden = standalone;

// 2. Service worker.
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
navigator.serviceWorker?.addEventListener('message', (event) => { if (event.data?.open?.endsWith('#/open/test')) tapped('open'); });

// 3. A key that can't be exported.
const database = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('s1', 1);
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
  const data = new TextEncoder().encode('office-species-s1');
  const algorithm = { name: 'ECDSA', hash: 'SHA-256' };
  const signature = await crypto.subtle.sign(algorithm, privateKey, data);
  if (!await crypto.subtle.verify(algorithm, publicKey, signature, data)) throw new Error('the signature does not verify');
  if (privateKey.extractable) throw new Error('the key can be exported');
  show('key', true, justMade
    ? `作りました(${stamp(kept.at)})。アプリを終了し、iPhone を再起動して開き直してください / Made. Close the app, restart the phone, open again`
    : `${stamp(kept.at)} の鍵が残っていて署名できます / The key from then is still here and signs`,
  { extra: standalone ? { keyMadeAt: kept.at } : undefined });
  return true;
}
$('#makeKey').addEventListener('click', async () => {
  try {
    if (await checkKey(false)) return;
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    await stored('readwrite', (keys) => keys.put({ pair, at: Date.now() }, 'device'));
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
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    show('camera', null, 'QR コードに向けてください / Point it at the QR code');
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
          const ours = found.data.startsWith(`${location.origin}/#s1-`);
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
    if (!('Notification' in window) || !registration?.pushManager) throw new Error('この開き方では通知が使えません / No alerts when opened this way');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error(`許可されていません / Not allowed: ${permission}`);
    show('alerts', null, 'Apple に登録しています / Registering with Apple');
    // It can wait for ever, and a page that shows nothing looks like a dead button.
    const inTime = (promise) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('30秒待っても Apple の返事がありません / No answer from Apple in 30 seconds')), 30_000))]);
    const subscribe = () => inTime(registration.pushManager.subscribe(options));
    const options = { userVisibleOnly: true, applicationServerKey: bytes(config.publicKey) };
    let subscription;
    try {
      subscription = await subscribe();
    } catch (error) {
      // A subscription made with an older key stands in the way.
      const old = error.name === 'InvalidStateError' && await inTime(registration.pushManager.getSubscription());
      if (!old) throw error;
      await old.unsubscribe();
      subscription = await subscribe();
    }
    $('#apple').textContent = '';
    await post('/subscribe', subscription.toJSON());
    show('alerts', true, '許可できました。15秒後に送ります。画面をロックしてください / Allowed. Sending in 15 seconds: lock the phone', { keep: true });
  } catch (error) {
    show('alerts', false, why(error), { keep: true });
  }
});
async function appleSaid() {
  const result = await fetch('/result').then((res) => res.json()).catch(() => null);
  if (!result) return;
  const taken = result.status >= 200 && result.status < 300;
  $('#apple').textContent = `${taken ? '✅' : '❌'} Apple: ${result.status ?? '—'} ${result.text} (${stamp(result.at)})`;
}
setInterval(() => { if (!document.hidden) appleSaid(); }, 3000);
appleSaid();

// 6. Where a tap on the alert lands.
function tapped(how) {
  show(how, true, `通知から開きました(${stamp(Date.now())}) / Opened from the alert`, { keep: true });
  $(`#${how}`).scrollIntoView();
}
function fromAlert(how) {
  if (location.hash !== '#/open/test') return;
  history.replaceState(null, '', '/');
  tapped(how);
}
restore('closed', 'アプリを終了してから、通知をタップしてください / Close the app, then tap an alert');
restore('open', 'アプリを開いたまま、通知をタップしてください / With the app open, tap an alert');
// A new start has nothing in sessionStorage, so this tells a closed app from an open one that was reloaded.
fromAlert(sessionStorage.getItem('s1.running') ? 'open' : 'closed');
sessionStorage.setItem('s1.running', '1');
addEventListener('hashchange', () => fromAlert('open'));

// 7. Badge.
async function badge(count) {
  try {
    if (!navigator.setAppBadge) throw new Error('setAppBadge is not here');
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

document.addEventListener('visibilitychange', () => (document.hidden ? stopCamera() : appleSaid()));
