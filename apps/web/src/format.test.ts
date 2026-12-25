import { afterEach, describe, expect, it } from 'vitest';
import { aboutLocal, aboutLocalOf, displayCurrency, formatRuntime, formatUsd, localMoney, localRateWords, setDisplayCurrency, withLocal, type DisplayCurrency } from './format.ts';

const AUD: DisplayCurrency = { currency: 'AUD', rate: 1.45 };
const UNSET: DisplayCurrency = { currency: 'AUD', rate: null };

afterEach(() => setDisplayCurrency(null));

describe("a project's runtime", () => {
  const p = { runtimeSec: null, targetMinutesMin: 4, targetMinutesMax: 7 };
  it('is the length it aims at until it has one of its own: the same length its Script page asks for (KI-972)', () => {
    expect(formatRuntime(p)).toBe('target 4–7 min');
    expect(formatRuntime({ ...p, aimMaxMinutes: null })).toBe('target 4–7 min');
    expect(formatRuntime({ ...p, aimMaxMinutes: 6 })).toBe('target 4–6 min');
    expect(formatRuntime({ ...p, aimMaxMinutes: 6, runtimeSec: 305 })).toBe('5:05');
  });
});

describe("the owner's own currency", () => {
  it('shows nothing extra while no rate is set', () => {
    expect(displayCurrency()).toEqual(UNSET);
    expect(localMoney(31)).toBeNull();
    expect(aboutLocal(31)).toBeNull();
    expect(aboutLocalOf(31, 66)).toBeNull();
    expect(withLocal('$31.00', 31)).toBe('$31.00');
    expect(withLocal(formatUsd(0.0123), 0.0123)).toBe('$0.0123');
    expect(localRateWords()).toBeNull();
  });

  it('rounds so it never reads as exact: cents under 10, whole units from 10, a fraction of a cent said as such', () => {
    expect(localMoney(31, AUD)).toBe('A$45');
    expect(localMoney(65.52, AUD)).toBe('A$95');
    expect(localMoney(3, AUD)).toBe('A$4.35');
    expect(localMoney(6.89, AUD)).toBe('A$9.99');
    expect(localMoney(6.9, AUD)).toBe('A$10');
    expect(localMoney(830.69, AUD)).toBe('A$1,205');
    expect(localMoney(0.0123, AUD)).toBe('A$0.02');
    expect(localMoney(0.004, AUD)).toBe('less than A$0.01');
    expect(localMoney(0, AUD)).toBe('A$0');
    expect(localMoney(-2, AUD)).toBe('-A$2.90');
    expect(localMoney(null, AUD)).toBeNull();
    expect(localMoney(Number.NaN, AUD)).toBeNull();
  });

  it('labels it approximate', () => {
    expect(aboutLocal(31, AUD)).toBe('about A$45');
    expect(aboutLocal(0.001, AUD)).toBe('less than A$0.01');
    expect(withLocal('$31.00', 31, AUD)).toBe('$31.00 (about A$45)');
    expect(aboutLocalOf(31, 66, AUD)).toBe('about A$45 of A$96');
    expect(aboutLocalOf(31, null, AUD)).toBe('about A$45');
    expect(localRateWords(AUD)).toBe('Approximate, at A$1.45 to the US dollar');
  });

  it('writes other currencies by their sign or their code', () => {
    expect(aboutLocal(10, { currency: 'NZD', rate: 1.7 })).toBe('about NZ$17');
    expect(aboutLocal(10, { currency: 'EUR', rate: 0.92 })).toBe('about €9.20');
    expect(aboutLocal(10, { currency: 'SEK', rate: 10.5 })).toBe('about SEK 105');
  });

  it('takes the setting from the server, and anything malformed shows nothing', () => {
    setDisplayCurrency({ currency: 'AUD', rate: 1.45 });
    expect(displayCurrency()).toEqual(AUD);
    expect(withLocal('$31.00', 31)).toBe('$31.00 (about A$45)');
    for (const bad of [null, undefined, {}, { currency: 'AUD', rate: null }, { currency: 'AUD', rate: 0 }, { currency: 'AUD', rate: -1 }, { currency: 'AUD', rate: '1.45' }, { currency: 'A$', rate: 1.45 }, { currency: 'AUD', rate: Number.POSITIVE_INFINITY }]) {
      setDisplayCurrency(bad);
      expect(displayCurrency(), JSON.stringify(bad)).toEqual(UNSET);
    }
  });
});
