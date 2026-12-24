/** A notice on the meeting room's wall. It's up on Mondays, and whenever something is scheduled for one. */
import { Container, Graphics, Text } from 'pixi.js';
import { sign } from '@shared/language';
import { floorStack } from '@/i18n/localeFonts';
import { mondayMatters, type Mission } from './jokePlans';

const W = 27, H = 15;

export class MondayNotice {
  readonly container = new Container();
  private readonly text: Text;

  constructor(at: { x: number; y: number }) {
    const paper = new Graphics()
      .rect(0, 0, W, H).fill(0x4a343c)
      .rect(1, 1, W - 2, H - 2).fill(0xfff8ea)
      .rect(1, 1, W - 2, 2).fill(0xe2574c)
      .rect(W / 2 - 1, -1, 2, 2).fill(0x8c4a3f);
    this.text = new Text({ text: '', style: { fontFamily: floorStack(), fontSize: 7, fontWeight: 'bold', fill: 0x4a343c }, resolution: 4 });
    this.text.anchor.set(0.5);
    this.text.position.set(W / 2, H / 2 + 1);
    this.container.addChild(paper, this.text);
    this.container.position.set(at.x, at.y);
    this.container.eventMode = 'none';
    this.container.visible = false;
  }

  update(missions: readonly Mission[], today = new Date().getDay()): void {
    const words = sign('monday');
    this.container.visible = !!words && mondayMatters(missions, today);
    if (!words || this.text.text === words) return;
    this.text.text = words;
    this.text.scale.set(Math.min(1, (W - 4) / this.text.width));
  }
}
