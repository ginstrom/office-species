const slug = (text: string | undefined): string =>
  (text ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');

/** An agent's name as Claude Code takes it for a session: Latin letters only. A
 *  name with none, such as ランバーグマ or クマ2, gives way to the agent's id. */
export function sessionLabel(name: string | undefined, id: string | undefined): string {
  const label = slug(name);
  return /[A-Za-z]/.test(label) ? label : slug(id) || label;
}
