/**
 * An icon beside the clock while the window is hidden: who is working, who
 * needs an answer, and the way back. Some Linux desktops have nowhere to put
 * one, so opening the app again always works too.
 */
import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import type { Glance } from '../shared/glance';
import icon from '../../build/icon.png?asset';

export interface TrayWiring {
  text: (key: string, values?: Record<string, unknown>) => string;
  name: () => string;
  show: () => void;
  quit: () => void;
}

function picture(): NativeImage {
  const whole = nativeImage.createFromPath(icon);
  if (process.platform !== 'darwin') return whole.resize({ width: 32, height: 32 });
  // The menu bar is 18 points tall inside, and most Macs draw two pixels a point.
  const out = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) out.addRepresentation({ scaleFactor, buffer: whole.resize({ width: 18 * scaleFactor, height: 18 * scaleFactor, quality: 'best' }).toPNG() });
  return out;
}

export class BackgroundTray {
  private tray: Tray | null = null;
  private now: Glance = { working: 0, needYou: 0, jobs: 0 };
  private drawn = '';

  constructor(private w: TrayWiring) {}

  /** Call when a window hides or comes back. */
  set(hidden: boolean): void {
    if (!hidden) { this.tray?.destroy(); this.tray = null; this.drawn = ''; return; }
    if (!this.tray) {
      try {
        this.tray = new Tray(picture());
        this.tray.on('click', () => { if (process.platform !== 'darwin') this.w.show(); });
      } catch (error) { console.warn('[tray] no icon here:', error); return; }
    }
    this.draw();
  }

  glance(now: Glance): void { this.now = now; this.draw(); }

  /** Draw it again, in case the language changed. */
  draw(): void {
    if (!this.tray) return;
    const { text } = this.w;
    const { working, needYou, jobs } = this.now;
    const lines = [
      ...(needYou ? [text('native.tray.needYou', { count: needYou })] : []),
      working ? text('native.tray.working', { count: working }) : text('native.tray.nobody'),
      ...(jobs ? [text('native.tray.jobs', { count: jobs })] : [])
    ];
    const show = text('native.tray.show');
    const quit = text('native.menu.quitApp');
    const drawn = [this.w.name(), ...lines, show, quit].join('\n');
    // Setting the menu again closes it under somebody's pointer.
    if (drawn === this.drawn) return;
    this.drawn = drawn;
    this.tray.setToolTip([this.w.name(), ...lines].join('\n'));
    if (process.platform === 'darwin') this.tray.setTitle(needYou ? String(needYou) : '');
    this.tray.setContextMenu(Menu.buildFromTemplate([
      ...lines.map((label) => ({ label, enabled: false })),
      { type: 'separator' as const },
      { label: show, click: () => this.w.show() },
      { label: quit, click: () => this.w.quit() }
    ]));
  }
}
