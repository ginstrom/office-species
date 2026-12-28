/** Status rules the window and main (core/attention.ts) both follow. */

/**
 * What the agent's status becomes the moment a message has been typed into its
 * terminal and Return pressed (0.5.3 bug 7).
 *
 * Only two things ever set `working`: a hook event from the agent's own CLI, and
 * the terminal parser, which runs only while that agent's terminal is open. The
 * app typing a task into an agent is a third fact, and the app is the one party
 * that knows it for certain. Without this an engine with no hook bridge (kimi,
 * cursor, copilot, custom) never read as working unless someone was looking at
 * its terminal, so the orchestrator could hand it a task, the card could read
 * "doing", and the row stayed grey with the header counting one agent active.
 *
 * Safe for every engine because the quiescence fallback takes `working` back
 * after the terminal has been silent, hooks or no hooks.
 *
 * Null means leave the status alone:
 *  - a slash command starts no turn (/clear, /model, /context), and /compact
 *    reports itself through PreCompact;
 *  - a breaker pinned agent stays `looping`, the pin outranks everything.
 */
export function statusAfterDelivery(
  text: string,
  breakerArmed: boolean,
  exited = false
): { status: 'working'; action: string } | null {
  const typed = text.trim();
  // Nothing is reading it — the process has ended. A card whose
  // process exited must not read "Working": no hook will ever take it off, and
  // the row then lies for as long as the agent is left alone. The drain's own
  // gate (canDeliverToAgent) refuses an exited agent, so this is the second
  // lock on the same door.
  if (!typed || typed.startsWith('/') || breakerArmed || exited) return null;
  return { status: 'working', action: 'reading a new message' };
}

/**
 * What a breaker pinned agent's status becomes the moment the breaker lets go
 * (0.5.6).
 *
 * The pin sets `looping`, and until now only the agent's next hook event took
 * it off. An agent that stopped because the breaker told it to sends no hook
 * event, so it read "looping" for as long as it stayed quiet, long after the
 * breaker itself was back to healthy.
 *
 * `working` and not `idle`: the app does not know which it is, and `idle` is
 * what lets the drain type. A silent terminal is taken to `idle` by the
 * quiescence sweep, the same evidence a finished turn is judged on, and a busy
 * one is corrected by its next hook event.
 *
 * Null means the agent was not pinned and nothing changes.
 */
export function statusWhenBreakerClears(status: string, exited = false): { status: 'working'; action: string } | null {
  // Not for an agent whose process is gone — see statusAfterDelivery.
  return status === 'looping' && !exited ? { status: 'working', action: 'breaker cleared' } : null;
}
