export type RelayMetricEvent =
  | 'register'
  | 'ticket_mint'
  | 'ws_connect_attempt'
  | 'ws_connect_accepted'
  | 'ws_connect_rejected'
  | 'ws_disconnect'
  | 'frames_sampled'
  | 'frame_dropped'
  | 'rate_limited'
  | 'route_frame_limit'
  | 'channel_frame_limit'
  | 'frame_oversized'
  | 'slow_consumer'
  | 'channel_revoked'
  | 'installation_reset'
  | 'installation_expired'
  | 'kill_switch_blocked'
  | 'budget_warning';

export interface RelayMetricFields {
  role?: 'desktop' | 'pair' | 'phone';
  outcome?: 'ok' | 'rejected';
  reason?: string;
  status?: number;
  code?: number;
  frames?: number;
  bytes?: number;
  closedCount?: number;
  percent?: number;
  workerRequests?: number;
  objectRequests?: number;
  rowsWritten?: number;
}

/**
 * Emit structured aggregate telemetry while strictly excluding payloads,
 * URLs, tokens, addresses, and stable route/channel identifiers (`C-LOGGING`).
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
  if (fields.percent !== undefined) entry.percent = fields.percent;
  if (fields.workerRequests !== undefined) entry.workerRequests = fields.workerRequests;
  if (fields.objectRequests !== undefined) entry.objectRequests = fields.objectRequests;
  if (fields.rowsWritten !== undefined) entry.rowsWritten = fields.rowsWritten;
  console.log(JSON.stringify(entry));
}
