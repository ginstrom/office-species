/**
 * Prompts the app comes with, which people can read and change.
 *
 * Agents get them in English until someone edits them. The window shows them in
 * the language in use. So a default is translated on its way to the screen, and
 * goes back to English on its way to the config: `stored(shown(x)) === x`. Once
 * edited it's the person's own text, and it stays in the language they wrote it in.
 */
import { DEFAULT_RESPONSE_STYLE } from '@shared/responseStyle';
import { DEFAULT_COMPACTION_FOCUS, DEFAULT_WEBHOOK_SCHEMA, DEFAULT_WEBHOOK_SCHEMA_OBJECT } from '@shared/triggers';
import { HEARTBEAT_BODY, HEARTBEAT_LABEL } from '@shared/heartbeat';

type T = (key: string) => string;

function webhookSchema(t: T): string {
  const { properties, ...rest } = DEFAULT_WEBHOOK_SCHEMA_OBJECT;
  return JSON.stringify({ ...rest, properties: {
    message: { ...properties.message, description: t('defaults.webhookMessage') },
    title: { ...properties.title, description: t('defaults.webhookTitle') },
    kind: { ...properties.kind, description: t('defaults.webhookKind') },
    from: { ...properties.from, description: t('defaults.webhookFrom') }
  } }, null, 2);
}

/** The English each one is stored as, and what's shown for it. */
const DEFAULTS: Array<[string, (t: T) => string]> = [
  [DEFAULT_RESPONSE_STYLE, (t) => t('defaults.responseStyle')],
  [DEFAULT_COMPACTION_FOCUS, (t) => t('defaults.compactionFocus')],
  [HEARTBEAT_LABEL, (t) => t('schedulesSection.heartbeatLabel')],
  [HEARTBEAT_BODY, (t) => t('defaults.heartbeat')],
  [DEFAULT_WEBHOOK_SCHEMA, webhookSchema]
];

/** A stored prompt, as the person sees it. */
export function shown(value: string, t: T): string {
  const known = DEFAULTS.find(([english]) => english === value);
  return known ? known[1](t) : value;
}

/** What the person sees, as it's stored. */
export function stored(value: string, t: T): string {
  return DEFAULTS.find(([, text]) => text(t) === value)?.[0] ?? value;
}
