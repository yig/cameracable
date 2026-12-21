import { byId, setLabel } from '../app/dom';
import { copyText } from './copy';

/** The address of the calibration page, to open, copy or share (AirDrop, a message). */
export class CalibrationCard {
  private readonly card = byId('calibrate-card');
  private readonly link = byId<HTMLAnchorElement>('calibrate-link');
  private readonly copyButton = byId<HTMLButtonElement>('copy-link');
  private readonly shareButton = byId<HTMLButtonElement>('share-link');
  private labelTimer = 0;

  constructor(url: string) {
    this.link.href = url;
    this.link.textContent = url;
    this.copyButton.addEventListener('click', () => void this.copy());
    this.shareButton.hidden = typeof navigator.share !== 'function';
    this.shareButton.addEventListener('click', () => {
      // (Rejects when the user closes the share sheet.)
      navigator.share({ title: 'CameraCable calibration', url }).catch(() => undefined);
    });
  }

  show(on: boolean): void {
    this.card.hidden = !on;
  }

  private async copy(): Promise<void> {
    const ok = await copyText(this.link.href);
    // Without a clipboard, select the address so it can be copied by hand.
    if (!ok) getSelection()?.selectAllChildren(this.link);
    setLabel(this.copyButton, ok ? 'Copied' : 'Selected');
    window.clearTimeout(this.labelTimer);
    this.labelTimer = window.setTimeout(() => setLabel(this.copyButton, 'Copy'), 2000);
  }
}
