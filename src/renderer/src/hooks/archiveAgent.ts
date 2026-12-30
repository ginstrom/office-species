/** Archiving an agent from the window: its menu, the detail panel and the fullscreen header all come here. */
import { disposeTerminal } from '@/components/terminalPool';
import { useStore, type Agent } from '@/store/store';

/**
 * Ends its terminal if it has one, marks it archived in the registry, and takes
 * its card off the floor. The registry is told here as well as by the ending
 * terminal, since an agent that is asleep or has exited has none to end (#69).
 */
export async function endAndArchive({ id, ptyId }: Pick<Agent, 'id' | 'ptyId'>): Promise<void> {
  if (ptyId) {
    await window.cth.killPty(ptyId);
    disposeTerminal(ptyId);
  }
  try {
    await window.cth.hiveSetArchived(id, true);
  } catch (e) {
    // The next launch puts the registry right by the card.
    console.error('[archive] the registry could not be told:', e);
  }
  useStore.getState().archiveAgent(id);
}
