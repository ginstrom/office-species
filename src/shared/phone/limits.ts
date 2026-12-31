/** The numbers both ends of the phone protocol go by. */
export const PHONE_LIMITS = { fromPhoneBytes: 65536, phones: 5, codeDigits: 8, codeMs: 120_000, codeTries: 5, nonceMs: 30_000,
  commandMs: 30_000, beatMs: 15_000, staleMs: 30_000, retryMs: [1000, 2000, 4000, 8000, 15000], connectsPerMinute: 20, failedTries: 5, failedWaitMs: 60_000,
  tellChars: 4000, steerChars: 2000, answerChars: 4000, actionBytes: 16384, setupMs: 600_000, port: 47820,
  /** The setup page (plain HTTP): beside the office, so one network rule names both. */
  setupPort: 47821,
  recordDays: 30, recordMax: 1000, holdMs: 540_000, awayMs: 120_000,
  /** Relay outer frame cap, jittered reconnect backoff bounds, and max pending outbound bytes before dropping slow consumers. */
  relayFrameBytes: 262_144, relayBackoffMinMs: 1_000, relayBackoffMaxMs: 60_000, relayPendingBytes: 1_048_576 };
