import { ADMISSION, type Usage } from './admission';
import type { AdmissionDO } from './admissionDo';
import type { RelayEnv } from './env';

const ADMISSION_NAME = 'admission';

export function admissionStub(env: RelayEnv): DurableObjectStub<AdmissionDO> {
  return env.ADMISSION.get(env.ADMISSION.idFromName(ADMISSION_NAME));
}

/** True for one call in `every`. By chance: a count would be lost each time the object sleeps. */
export function sampled(every: number): boolean {
  return Math.random() * every < 1;
}

/** Tells the admission object of one sampled request. What is lost makes the estimate low, nothing else. */
export function reportSample(
  env: RelayEnv,
  ctx: { waitUntil(promise: Promise<unknown>): void } | undefined,
  kind: keyof Usage
): void {
  const used: Usage = { worker: 0, object: 0, [kind]: ADMISSION.sampleEvery };
  const sent = (async () => admissionStub(env).report(used))().catch(() => undefined);
  ctx?.waitUntil(sent);
}
