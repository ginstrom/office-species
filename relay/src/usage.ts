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

/** Tells the admission object of one sampled request, or of `amount` rows. What is lost makes the estimate low, nothing else. */
export function reportSample(
  env: RelayEnv,
  ctx: { waitUntil(promise: Promise<unknown>): void } | undefined,
  kind: keyof Usage,
  amount: number = ADMISSION.sampleEvery
): void {
  const used: Usage = { worker: 0, object: 0, rows: 0, [kind]: amount };
  const sent = (async () => admissionStub(env).report(used))().catch(() => undefined);
  ctx?.waitUntil(sent);
}

/** Samples rows written, by chance too, so that each row counts for one on average. */
export function sampleRows(
  env: RelayEnv,
  ctx: { waitUntil(promise: Promise<unknown>): void } | undefined,
  rows: number
): void {
  if (rows > 0 && sampled(ADMISSION.sampleEvery / rows)) {
    reportSample(env, ctx, 'rows', Math.max(rows, ADMISSION.sampleEvery));
  }
}
