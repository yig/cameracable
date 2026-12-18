interface WakeLockSentinelLike {
  release(): Promise<void>;
  addEventListener(type: 'release', cb: () => void): void;
}

type NavigatorWithWakeLock = Navigator & {
  wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
};

/**
 * Keeps the display awake while enabled, re-acquiring the lock when the page
 * becomes visible again (browsers drop it when the tab is hidden). Does
 * nothing where the Screen Wake Lock API is missing.
 */
export class KeepAwake {
  private sentinel: WakeLockSentinelLike | null = null;
  private wanted = false;

  constructor() {
    document.addEventListener('visibilitychange', () => {
      if (this.wanted && document.visibilityState === 'visible' && !this.sentinel) {
        void this.acquire();
      }
    });
  }

  static get supported(): boolean {
    return (navigator as NavigatorWithWakeLock).wakeLock !== undefined;
  }

  async enable(): Promise<void> {
    this.wanted = true;
    await this.acquire();
  }

  async disable(): Promise<void> {
    this.wanted = false;
    const s = this.sentinel;
    this.sentinel = null;
    await s?.release().catch(() => undefined);
  }

  private async acquire(): Promise<void> {
    const api = (navigator as NavigatorWithWakeLock).wakeLock;
    if (!api || this.sentinel) return;
    try {
      const s = await api.request('screen');
      this.sentinel = s;
      s.addEventListener('release', () => {
        if (this.sentinel === s) this.sentinel = null;
      });
    } catch {
      // Denied (e.g. low battery or not visible); try again on next visibility change.
    }
  }
}
