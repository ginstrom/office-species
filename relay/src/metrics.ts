export type RelayMetricEvent =
  | 'register'
  | 'ticket_mint'
  | 'ws_connect_attempt'
  | 'ws_connect_accepted'
  | 'ws_connect_rejected'
  | 'ws_disconnect'
  | 'frame_forwarded'
  | 'frame_dropped'
  | 'rate_limited'
  | 'frame_oversized'
  | 'slow_consumer'
  | 'channel_revoked'
  | 'installation_reset'
  | 'kill_switch_blocked';

export interface RelayMetricFields {
  role?: 'desktop' | 'pair' | 'phone';
  outcome?: 'ok' | 'rejected';
  reason?: string;
  status?: number;
  code?: number;
  frames?: number;
  bytes?: number;
  closedCount?: number;
}

/**
 * Emit structured aggregate telemetry while strictly excluding payloads,
 * URLs, tokens, invite codes, and stable route/channel identifiers (`C-LOGGING`).
 */
export function emitMetric(event: RelayMetricEvent, fields: RelayMetricFields = {}): void {
  const entry: Record<string, string | number> = {
    ts: Date.now(),
    event
  };
  if (fields.role !== undefined) entry.role = fields.role;
  if (fields.outcome !== undefined) entry.outcome = fields.outcome;
  if (fields.reason !== undefined) entry.reason = fields.reason;
  if (fields.status !== undefined) entry.status = fields.status;
  if (fields.code !== undefined) entry.code = fields.code;
  if (fields.frames !== undefined) entry.frames = fields.frames;
  if (fields.bytes !== undefined) entry.bytes = fields.bytes;
  if (fields.closedCount !== undefined) entry.closedCount = fields.closedCount;
  console.log(JSON.stringify(entry));
}
