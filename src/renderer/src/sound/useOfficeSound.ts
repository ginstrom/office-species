/** Tells the player what's going on. Mounted once, by the main window. */
import { useEffect } from 'react';
import { Audit, moodOf, soundOf } from '@shared/sound';
import { useRealtimeMichael } from '@/realtime/session';
import type { HarnessConfig } from '@/store/config';
import { onJobEvents } from '@/store/jobs';
import { useStore } from '@/store/store';
import { onCue } from './cues';
import { onSpeak, setChatter } from './speak';
import { useWindowHidden } from './useWindowHidden';
import { SoundPlayer } from './player';
import { WebSpeakers } from './webAudio';

const player: SoundPlayer = new SoundPlayer(new WebSpeakers(() => player.ended()));

const WORKING = new Set(['thinking', 'working', 'compacting', 'looping']);

const audit = new Audit();

const lookRound = (): void => {
  const { agents } = useStore.getState();
  audit.keep(new Set(agents.map((a) => a.id)));
  player.office(moodOf({ working: agents.filter((a) => WORKING.has(a.status)).length, auditing: audit.on, hour: new Date().getHours() }));
};

export function useOfficeSound(config: HarnessConfig | null): void {
  const hidden = useWindowHidden();
  const microphone = useRealtimeMichael().status !== 'off';
  const open = config?.onboardingComplete === true;

  useEffect(() => { player.settings(open ? config?.sound : undefined); setChatter(soundOf(config?.sound).chatter); }, [open, config?.sound]);
  useEffect(() => { player.surroundings({ hidden, microphone }); }, [hidden, microphone]);
  useEffect(() => {
    if (!open) return;
    lookRound();
    const timer = setInterval(lookRound, 5000);
    const offCues = onCue((cue) => player.cue(cue));
    const offSpeak = onSpeak((what, occasion) => player.speak(what, occasion));
    // The sounds of taking and finishing work come with their cut-ins (JobCutIns.tsx).
    // These call for someone, so they don't wait for the window to be seen.
    const offJobs = onJobEvents((events) => { if (events.some((e) => e.kind === 'question')) player.cue('approval.asked'); });
    const offStore = useStore.subscribe((now, was) => {
      if (now.agents !== was.agents && now.agents.some((a) => a.blockReason && !was.agents.find((b) => b.id === a.id)?.blockReason)) player.cue('approval.asked');
    });
    // Before the button's own handler, which may open something with a sound of its own.
    const click = (e: MouseEvent): void => {
      if ((e.target as Element | null)?.closest?.('button, [role=button], [role=tab], [role=switch], input[type=checkbox], summary')) player.cue('click');
    };
    window.addEventListener('click', click, true);
    const offBreaker = window.cth.onBreakerState?.((s) => {
      if (audit.see(s.agentId, s.level)) player.cue('budget');
      lookRound();
    });
    return () => { clearInterval(timer); offCues(); offSpeak(); offJobs(); offStore(); offBreaker?.(); window.removeEventListener('click', click, true); };
  }, [open]);
}
