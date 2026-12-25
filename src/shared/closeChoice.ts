/**
 * What happens when somebody closes the last window or quits. Agents run in
 * this app's own terminals, so they go on for as long as the app does, with its
 * window hidden or not. Quitting stops them. No imports, so a test can run it.
 */
export type CloseIntent = 'close' | 'quit';

export interface CloseAsk {
  intent: CloseIntent;
  /** Terminals running. */
  running: number;
  /** A window is there to draw the question. */
  canAsk: boolean;
  /** A hidden window can be brought back. */
  canHide: boolean;
  /** The person chose to always keep working when the window closes. */
  always: boolean;
}

/** What the dialog is told. */
export interface CloseRequest {
  intent: CloseIntent;
  ptyCount: number;
  canHide: boolean;
  /** The setting that also keeps the screen on. */
  screenOn: boolean;
}

/** Let it go, hide the window, or ask. Quitting always asks: it's the one that stops people's work. */
export function closeChoice({ intent, running, canAsk, canHide, always }: CloseAsk): 'go' | 'hide' | 'ask' {
  if (running <= 0 || !canAsk) return 'go';
  return intent === 'close' && canHide && always ? 'hide' : 'ask';
}

/**
 * On a Mac the Dock brings a window back. Elsewhere opening the app again does,
 * but that reaches the main app and never an extra floor, which is a process of
 * its own.
 */
export const canHide = (platform: string, floorProcess: boolean): boolean => platform === 'darwin' || !floorProcess;
