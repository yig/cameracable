import { describe, expect, it } from 'vitest';
import { CrashMark, defaultSettings, lighter, loadSettings, saveSettings } from './settings';

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('settings', () => {
  it('remembers choices and ignores damaged ones', () => {
    const store = memory();
    const s = { ...defaultSettings(true), enhance: true, resolution: '1280', frameRate: '30' };
    saveSettings(store, s);
    expect(loadSettings(store, defaultSettings(true))).toEqual(s);
    store.setItem('cameracable.settings', '{"enhance":"yes","resolution":"99","frameRate":"7"}');
    expect(loadSettings(store, defaultSettings(true))).toEqual(defaultSettings(true));
    store.setItem('cameracable.settings', 'not json');
    expect(loadSettings(store, defaultSettings(false))).toEqual(defaultSettings(false));
  });

  it('gets lighter step by step until nothing is left', () => {
    let s = defaultSettings(false);
    const seen: string[] = [];
    for (let next = lighter(s); next; next = lighter(s)) {
      s = next;
      seen.push(`${+s.enhance}${+s.superRes}${+s.sharpen} ${s.resolution}`);
    }
    expect(seen).toEqual(['101 3840', '000 3840', '000 1920', '000 1280']);
  });
});

describe('CrashMark', () => {
  it('reports a page that died while running, once', () => {
    const store = memory();
    new CrashMark(store).beat(1000);
    const next = new CrashMark(store);
    expect(next.crashed(5000)).toBe(true);
    expect(next.crashed(5000)).toBe(false);
  });

  it('does not report a page that stopped properly, or long ago', () => {
    const store = memory();
    const m = new CrashMark(store);
    m.beat(1000);
    m.stop();
    expect(m.crashed(2000)).toBe(false);
    m.beat(1000);
    expect(m.crashed(1000 + 3600_000)).toBe(false);
  });
});
