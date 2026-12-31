/** Getting a phone paired: QR scan or opened link, explicit Connect tap, and Noise verification digits. */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RelayInvitation } from '../../shared/phone/relayProtocol';
import type { Pairing } from '../connection';
import type { PhonePlatform } from '../platform/types';
import { readPairInvitation } from '../scan';
import { Steps } from './Settings';

const WIDEST = 640;

interface Props {
  pairing: Pairing | null;
  paired: boolean;
  platform: PhonePlatform;
  connect: () => void;
  scanned: (invitation: RelayInvitation) => void;
  scanError: () => void;
  cancel: () => void;
}

export function PairingScreen({ pairing, paired, platform, connect, scanned, cancel }: Props) {
  const { t } = useTranslation();
  const install = platform.install();
  if (install.state === 'unsupported') {
    return (
      <article>
        <h1>{t('phone.pair.title')}</h1>
        <p>{t('phone.pair.unsupported')}</p>
        <Steps ids={install.steps} />
      </article>
    );
  }
  // A code used in a browser tab would be wasted: the installed app doesn't share its storage.
  if (install.state === 'needs-install') {
    return (
      <article>
        <h1>{t('phone.pair.installTitle')}</h1>
        <p>{t('phone.pair.install')}</p>
        <Steps ids={install.steps} />
      </article>
    );
  }
  if (pairing?.step === 'confirm-connect') {
    return (
      <article>
        <h1>{t('phone.pair.title')}</h1>
        <p>{t('phone.pair.connectIntro')}</p>
        <button type="button" onClick={connect}>{t('phone.pair.connect')}</button>
        <button type="button" onClick={cancel}>{t('common.cancel')}</button>
      </article>
    );
  }
  if (pairing?.step === 'confirm-replace') {
    return (
      <article>
        <h1>{t('phone.pair.replaceTitle')}</h1>
        <p className="notice">{t('phone.pair.replaceBody', { name: pairing.currentName || 'Office Species' })}</p>
        <button type="button" onClick={connect}>{t('phone.pair.replaceConfirm')}</button>
        <button type="button" onClick={cancel}>{t('common.cancel')}</button>
      </article>
    );
  }
  if (pairing?.step === 'connecting' || pairing?.step === 'check') {
    return (
      <article>
        <h1>{t('phone.pair.title')}</h1>
        {pairing.step === 'check' ? (
          <>
            <p className="digits" data-office>{pairing.check}</p>
            <p>{t('phone.pair.compare')}</p>
          </>
        ) : <p role="status">{t('phone.pair.connecting')}</p>}
        <button type="button" onClick={cancel}>{t('common.cancel')}</button>
      </article>
    );
  }
  return (
    <article>
      <h1>{t('phone.pair.title')}</h1>
      {pairing?.step === 'failed' && <p className="notice" role="alert">{t(`phone.pair.failed.${pairing.why}`)}</p>}
      <p>{t('phone.pair.intro')}</p>
      <Scanner found={scanned} />
      {paired && <button type="button" onClick={cancel}>{t('common.cancel')}</button>}
    </article>
  );
}

/** The camera is asked for only after a tap, and let go as soon as the page is left. */
function Scanner({ found }: { found: (invitation: RelayInvitation) => void }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(false);
  const [problem, setProblem] = useState<'camera' | 'other' | null>(null);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!on) return;
    let over = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    const canvas = document.createElement('canvas');
    const allowInsecureLocalhost =
      location.protocol === 'http:' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
    const stop = (): void => {
      over = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
    const look = (): void => {
      const view = video.current;
      if (over || !view) return;
      if (view.videoWidth) {
        const scale = Math.min(1, WIDEST / view.videoWidth);
        canvas.width = Math.round(view.videoWidth * scale);
        canvas.height = Math.round(view.videoHeight * scale);
        const picture = canvas.getContext('2d', { willReadFrequently: true })!;
        picture.drawImage(view, 0, 0, canvas.width, canvas.height);
        const read = readPairInvitation(picture.getImageData(0, 0, canvas.width, canvas.height), location.origin, {
          allowInsecureLocalhost
        });
        if (read && 'invitation' in read) {
          stop();
          setOn(false);
          return found(read.invitation);
        }
        if (read) setProblem('other');
      }
      timer = window.setTimeout(look, 200);
    };
    const left = (): void => { if (document.visibilityState === 'hidden') setOn(false); };
    document.addEventListener('visibilitychange', left);
    void (async () => {
      try {
        const got = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (over) return got.getTracks().forEach((track) => track.stop());
        stream = got;
        video.current!.srcObject = got;
        await video.current!.play();
        look();
      } catch {
        if (over) return;
        setProblem('camera');
        setOn(false);
      }
    })();
    return () => {
      document.removeEventListener('visibilitychange', left);
      stop();
    };
  }, [on]);

  return (
    <>
      {problem && <p className="notice" role="alert">{t(problem === 'camera' ? 'phone.pair.noCamera' : 'phone.pair.otherCode')}</p>}
      {on && <video ref={video} className="camera" muted playsInline aria-label={t('phone.pair.scan')} />}
      <button type="button" onClick={() => { setProblem(null); setOn(!on); }}>{t(on ? 'common.cancel' : 'phone.pair.scan')}</button>
    </>
  );
}
