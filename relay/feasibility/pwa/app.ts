import {
  FeasibilityPhoneClient,
  type FeasibilityState,
  IndexedDbFeasibilityStore,
  captureAndStripInvitation,
  deriveDefaultRelayOrigin
} from './client';

// Strip any QR invitation fragment from history BEFORE any network or crypto work.
const isLocalPage =
  window.location.protocol === 'http:' &&
  (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
const captured = captureAndStripInvitation(
  window.location.href,
  (cleanPath) => {
    window.history.replaceState(null, '', cleanPath);
  },
  { allowInsecureLocalhost: isLocalPage }
);

const statusPhaseEl = document.getElementById('status-phase')!;
const verifyCodeEl = document.getElementById('verify-code')!;
const pingRttEl = document.getElementById('ping-rtt')!;
const pongCountEl = document.getElementById('pong-count')!;
const echoRttEl = document.getElementById('echo-rtt')!;
const reconnectInfoEl = document.getElementById('reconnect-info')!;
const errorBoxEl = document.getElementById('error-box')!;
const inviteCardEl = document.getElementById('invite-card')!;
const btnConnectInvite = document.getElementById('btn-connect-invite') as HTMLButtonElement;
const relayOriginInput = document.getElementById('relay-origin-input') as HTMLInputElement;
const btnSaveRelay = document.getElementById('btn-save-relay') as HTMLButtonElement;
const btnReconnect = document.getElementById('btn-reconnect') as HTMLButtonElement;
const btnForget = document.getElementById('btn-forget') as HTMLButtonElement;
const btnPing = document.getElementById('btn-ping') as HTMLButtonElement;
const chkAutoPing = document.getElementById('chk-auto-ping') as HTMLInputElement;
const echoTextInput = document.getElementById('echo-text-input') as HTMLInputElement;
const btnEcho = document.getElementById('btn-echo') as HTMLButtonElement;
const eventLogEl = document.getElementById('event-log')!;

function appendLog(message: string): void {
  const item = document.createElement('li');
  const time = new Date().toISOString().slice(11, 19);
  item.textContent = `[${time}] ${message}`;
  eventLogEl.prepend(item);
  while (eventLogEl.children.length > 50) {
    eventLogEl.removeChild(eventLogEl.lastElementChild!);
  }
}

function renderState(state: FeasibilityState): void {
  statusPhaseEl.textContent = state.phase;
  statusPhaseEl.setAttribute('data-phase', state.phase);

  const code = state.sessionVerificationCode ?? state.pairingVerificationCode ?? '—';
  verifyCodeEl.textContent = code;
  pingRttEl.textContent = state.lastPingRttMs !== null ? `${state.lastPingRttMs} ms` : '—';
  pongCountEl.textContent = String(state.pongCount);
  echoRttEl.textContent = state.lastEchoRttMs !== null ? `${state.lastEchoRttMs} ms` : '—';

  if (state.phase === 'reconnecting' && state.nextRetryMs !== null) {
    reconnectInfoEl.textContent = `#${state.reconnectAttempt} (${Math.round(state.nextRetryMs / 1000)}s)`;
  } else {
    reconnectInfoEl.textContent = state.reconnectAttempt > 0 ? `#${state.reconnectAttempt}` : '—';
  }

  if (state.lastError) {
    errorBoxEl.textContent = state.lastError;
    errorBoxEl.classList.remove('hidden');
  } else {
    errorBoxEl.textContent = '';
    errorBoxEl.classList.add('hidden');
  }

  const isConnected = state.phase === 'connected';
  btnPing.disabled = !isConnected;
  btnEcho.disabled = !isConnected;
  btnReconnect.disabled = !state.paired;
}

async function main(): Promise<void> {
  const store = new IndexedDbFeasibilityStore();
  const defaultRelay = deriveDefaultRelayOrigin(window.location.origin);
  const client = new FeasibilityPhoneClient({
    relayOrigin: defaultRelay,
    store,
    onStateChange: renderState,
    onLog: appendLog,
    onProbe: (probe) => {
      appendLog(`Received desktop encrypted probe #${probe.seq} (${probe.text.length} chars)`);
    }
  });

  client.enableAutoReconnect(true);
  const existingPairing = await client.init();
  relayOriginInput.value = client.getRelayOrigin();
  renderState(client.getState());

  if (captured.error) {
    appendLog(`Invitation rejected: ${captured.error}`);
    errorBoxEl.textContent = captured.error;
    errorBoxEl.classList.remove('hidden');
  } else if (captured.invitation) {
    inviteCardEl.classList.remove('hidden');
    appendLog('QR invitation ready; tap Connect to pair');
  } else if (existingPairing) {
    appendLog('Restored paired device from IndexedDB; reconnecting with Noise KK');
    void client.startAutoConnect();
  }

  btnConnectInvite.addEventListener('click', async () => {
    if (!captured.invitation) return;
    btnConnectInvite.disabled = true;
    try {
      await client.connectWithInvitation(captured.invitation);
      inviteCardEl.classList.add('hidden');
    } catch (err) {
      appendLog(`Pairing failed: ${err instanceof Error ? err.message : 'unknown'}`);
      btnConnectInvite.disabled = false;
    }
  });

  btnSaveRelay.addEventListener('click', async () => {
    try {
      await client.setRelayOrigin(relayOriginInput.value.trim());
      appendLog('Saved relay origin');
    } catch {
      appendLog('Invalid relay URL');
    }
  });

  btnReconnect.addEventListener('click', () => {
    void client.connectPaired().catch((err) => {
      appendLog(`Reconnect failed: ${err instanceof Error ? err.message : 'unknown'}`);
    });
  });

  btnForget.addEventListener('click', () => {
    void client.resetPairing();
  });

  btnPing.addEventListener('click', () => {
    void client.sendEdgePing().catch((err) => {
      appendLog(`Edge ping error: ${err instanceof Error ? err.message : 'unknown'}`);
    });
  });

  btnEcho.addEventListener('click', () => {
    const text = echoTextInput.value.trim() || 'Stage 1 test';
    void client.sendEncryptedEcho(text).catch((err) => {
      appendLog(`Echo error: ${err instanceof Error ? err.message : 'unknown'}`);
    });
  });

  let autoPingTimer: ReturnType<typeof setInterval> | null = null;
  chkAutoPing.addEventListener('change', () => {
    if (autoPingTimer) {
      clearInterval(autoPingTimer);
      autoPingTimer = null;
    }
    if (chkAutoPing.checked) {
      autoPingTimer = setInterval(() => {
        if (client.getState().phase === 'connected') {
          void client.sendEdgePing().catch(() => {});
        }
      }, 30_000);
      appendLog('Enabled 30s edge auto-ping');
    } else {
      appendLog('Disabled 30s edge auto-ping');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      client.triggerImmediateReconnectIfNeeded();
      void client.sendVisibilityFront(true);
    } else {
      void client.sendVisibilityFront(false);
    }
  });

  window.addEventListener('online', () => {
    appendLog('Browser online event; checking connection');
    client.triggerImmediateReconnectIfNeeded();
  });
}

void main();
