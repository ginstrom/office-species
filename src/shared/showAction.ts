/**
 * A HELD REQUEST AS LINES TO SHOW, for the phone's page and the desktop's card
 * (design 4.5). A person allows what they read, so every character of the input
 * is here, as itself or as a code, and nothing is shortened. An agent wrote all
 * of it: a screen shows it as plain text, left to right in the order it's
 * written, and a code so that it can't be taken for typed text.
 *
 * No React, no DOM.
 */
import type { ApprovalEngine } from './approval';

export type Part = { text: string } | { code: string };
export type Line = Part[];
/** The names a screen has its own words for. */
export type KnownField = 'command' | 'patch' | 'file' | 'oldText' | 'newText' | 'content';
export interface ShownField {
  /** Its path in the input: `a.b[0]`. */
  name: Line[];
  known: KnownField | null;
  value: Line[];
  /** Not text: a number, `true`, `null`, an empty list or object, or what is nested too deeply, as JSON. */
  literal: boolean;
  /** Text with nothing in it. */
  empty: boolean;
}
export type ActionKind = 'command' | 'file' | 'mcp' | 'other';
export interface ShownAction {
  kind: ActionKind;
  /** The engine's name for the tool. */
  tool: Line[];
  /** For `mcp`, as one line of text with its codes written out, for a sentence. */
  server?: string; mcpTool?: string;
  fields: ShownField[];
  /** The agent's own words for why. */
  reason?: Line[];
  /** Is anything in it written right to left? */
  rtl: boolean;
}

/**
 * Whatever changes the direction, takes no room, looks like a space or has no
 * shape of its own. A plain space and a line break stay.
 */
const HIDDEN = /(?![ \n])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\uFFFC\u{13441}\u{13442}\u{16FE4}\u{1D159}]/u;
/** Accents and vowel signs, which sit on the letter before them. Writing needs no more than a few on one. */
const MARK = /\p{M}/u;
const ENCLOSING = /\p{Me}/u;
const MARKS_ON_A_LETTER = 3;
/**
 * A line wraps between these pieces and never inside one, and letters can join
 * into a piece of any length, wider than the screen. Writing needs few in one.
 */
const PIECES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const LONGEST_PIECE = 6;
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

export const hasRtl = (text: string): boolean => RTL.test(text);
const codeOf = (char: string): string => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

export function showText(text: string): Line[] {
  return text.split('\n').map((line) => {
    const parts: Part[] = [];
    let plain = '';
    /** How many more marks may sit on the letter before. None after a space, a code or a line's start. */
    let room = 0;
    for (const { segment } of PIECES.segment(line)) {
      let length = 0;
      for (const char of segment) {
        // Stacked past a few they paint over other lines, around a letter they hide it, and alone they sit on the screen's own.
        const mark = MARK.test(char);
        const stray = mark && (ENCLOSING.test(char) || room <= 0);
        if (!HIDDEN.test(char) && !stray && ++length <= LONGEST_PIECE) {
          plain += char;
          room = mark ? room - 1 : char === ' ' ? 0 : MARKS_ON_A_LETTER;
          continue;
        }
        room = 0;
        if (plain) parts.push({ text: plain });
        parts.push({ code: codeOf(char) });
        plain = '';
      }
    }
    if (plain) parts.push({ text: plain });
    return parts;
  });
}

/** One line of text, for where no more can go. */
export const inOneLine = (text: string): string =>
  showText(text.replace(/\n/g, '\r')).flat().map((p) => ('code' in p ? p.code : p.text)).join('');

/** The tools whose kind is known (core/approvals.ts holds these and MCP). */
const KINDS: Record<ApprovalEngine, Record<string, ActionKind>> = {
  claude: { Bash: 'command', Monitor: 'command', Write: 'file', Edit: 'file' },
  codex: { Bash: 'command', apply_patch: 'file' }
};
/** Shown first, in this order. */
const KNOWN: Partial<Record<ActionKind, Record<string, KnownField>>> = {
  command: { command: 'command' },
  file: { file_path: 'file', old_string: 'oldText', new_string: 'newText', content: 'content', command: 'patch' }
};
/** Deeper than any tool's input is made. Past it, a part is shown as its JSON. */
const DEPTH = 8;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const under = (path: string, key: string): string => (/^[^.[\]"]+$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`);

/** No tool's input goes this deep. Electron passes at most 1000 levels to a window, and JSON a few thousand. */
export const DEEPEST = 200;
/** Is it nested past that? Looked at a level at a time: a function that calls itself would run out of stack. */
export function tooDeep(input: unknown): boolean {
  let level: unknown[] = [input];
  for (let depth = 0; depth <= DEEPEST; depth++) {
    level = level.flatMap((v) => (typeof v === 'object' && v !== null ? Object.values(v) : []));
    if (!level.length) return false;
  }
  return true;
}

/** Null: this can't be shown as an action, so it isn't one to allow. */
export function showAction({ engine, tool, input, reason }: { engine: ApprovalEngine; tool: string; input: unknown; reason?: string }): ShownAction | null {
  if (!tool || !isObject(input) || tooDeep(input)) return null;
  const mcp = /^mcp__(.+?)__(.+)$/s.exec(tool);
  const kind: ActionKind = mcp ? 'mcp' : Object.prototype.hasOwnProperty.call(KINDS[engine], tool) ? KINDS[engine][tool] : 'other';
  const known = KNOWN[kind] ?? {};
  let rtl = hasRtl(tool);
  const text = (s: string): Line[] => {
    rtl ||= hasRtl(s);
    return showText(s);
  };

  const fields: ShownField[] = [];
  const add = (path: string, value: unknown, depth: number, is: KnownField | null): void => {
    const plain = typeof value === 'string';
    if (!plain && typeof value === 'object' && value !== null && depth < DEPTH) {
      const inside: [string, unknown][] = Array.isArray(value)
        ? value.map((v, i) => [`${path}[${i}]`, v])
        : Object.entries(value).map(([k, v]) => [under(path, k), v]);
      if (inside.length) return void inside.forEach(([p, v]) => add(p, v, depth + 1, null));
    }
    fields.push({ name: text(path), known: is, value: text(plain ? value : JSON.stringify(value) ?? 'undefined'), literal: !plain, empty: value === '' });
  };

  // A command's `description` is the agent's words about it. Elsewhere it may be part of what is done.
  const said = kind === 'command' && !!reason && input.description === reason;
  const order = Object.keys(known);
  const rank = (key: string): number => (order.includes(key) ? order.indexOf(key) : order.length);
  for (const [key, value] of Object.entries(input).sort(([a], [b]) => rank(a) - rank(b))) {
    if (said && key === 'description') continue;
    add(under('', key).replace(/^\./, ''), value, 0, Object.prototype.hasOwnProperty.call(known, key) ? known[key] : null);
  }

  return {
    kind,
    tool: showText(tool),
    ...(mcp ? { server: inOneLine(mcp[1]), mcpTool: inOneLine(mcp[2]) } : {}),
    fields,
    ...(reason ? { reason: text(reason) } : {}),
    rtl
  };
}
