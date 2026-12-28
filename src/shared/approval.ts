/** An engine's permission request that waits for a phone (core/approvals.ts), as the window sees it too. Types only. */
export type ApprovalEngine = 'claude' | 'codex';

export interface Held {
  id: string; digest: string; agent: string;
  /** The sub agent that asks, by the engine's own ID. */
  helper?: string;
  engine: ApprovalEngine; cwd: string; tool: string;
  /** What the engine gave its hook, whole. An agent wrote it: it's shown as plain text. */
  input: unknown;
  /** The agent's own words for why. */
  reason?: string;
  at: number; until: number;
  /** Only on one in the list of dropped ones: its Codex turn had ended, so nothing ran and its terminal asks nothing. */
  dropped?: true;
}
