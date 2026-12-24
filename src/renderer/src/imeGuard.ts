/**
 * Enter and Escape belong to the input method while it's converting: Enter picks
 * the kanji, and Escape takes it back. A text box that listens for them would
 * send or close with the text half-typed. This stops them for the whole window,
 * so that a new box can't forget to. The browser still gives the key to the
 * input method. The terminal and the editor do their own composing.
 */
import { isComposingKey } from '@shared/imeGuard';

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== 'Escape' && e.keyCode !== 229) return;
  if (!isComposingKey(e) || (e.target instanceof Element && e.target.closest('.xterm, .monaco-editor'))) return;
  e.stopImmediatePropagation();
}, true);
