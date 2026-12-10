import { TARGET_STREAM } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { MASTER_MAX_BYTES, UHD_MASTER_CRF, UHD_MAX_KBPS, UHD_MIN_KBPS, cutMasterOf, cutWatchOf, masterFor, masterMaxrateKbps, masterResolutionRecorded, masterSizeOf, masterStreamOf, masterUpscaled, sameMasterSize } from './master.ts';

/**
 * The finished episode's picture (SW-055): '1080p' is the segments' own stream; '2160p' twice its size each way, at its
 * own quality, under a bitrate cap that keeps the file inside one upload.
 */

const HD = TARGET_STREAM.video;
const MIN = 60_000;

describe('the master of a cut (masterFor)', () => {
  it('at 1080p is the segments\' stream, encoded as it always was (no quality or cap of its own)', () => {
    expect(masterFor(HD, '1080p', 35 * MIN)).toEqual({ resolution: '1080p', video: HD, scale: 1 });
  });

  it('at 2160p is 3840×2160 from 1920×1080, the rest of the stream the same, at CRF 20 under a cap from its length', () => {
    const m = masterFor(HD, '2160p', 35 * MIN);
    expect(m.video).toEqual({ ...HD, width: 3840, height: 2160 });
    expect(m).toMatchObject({ resolution: '2160p', scale: 2, crf: UHD_MASTER_CRF });
    expect(m.maxrateKbps).toBe(masterMaxrateKbps(35 * MIN));
    // A 35-minute episode: about 16.6 Mb/s at most, above the 12.7 Mb/s CRF 20 measured on the pilot's drawings.
    expect(m.maxrateKbps).toBeGreaterThan(15_000);
    expect(m.maxrateKbps).toBeLessThan(18_000);
  });

  it('never makes a file its single upload cannot take: the cap, the buffer, the sound and the container stay under MASTER_MAX_BYTES', () => {
    for (const minutes of [5, 20, 35, 60, 90]) {
      const m = masterFor(HD, '2160p', minutes * MIN);
      if (m.scale === 1) continue;
      const sec = minutes * 60;
      const bytes = ((m.maxrateKbps! * (sec + 2) + 192 * sec) * 1000) / 8 / 0.98;
      expect(bytes, `${minutes} minutes`).toBeLessThanOrEqual(MASTER_MAX_BYTES);
    }
  });

  it('caps a short master at UHD_MAX_KBPS, and makes one too long for UHD_MIN_KBPS at 1080p, saying why', () => {
    expect(masterFor(HD, '2160p', 5 * MIN).maxrateKbps).toBe(UHD_MAX_KBPS);
    const long = masterFor(HD, '2160p', 120 * MIN);
    expect(long).toMatchObject({ resolution: '2160p', video: HD, scale: 1 });
    expect(long.crf).toBeUndefined();
    expect(long.note).toContain('at 120 minutes a 2160p master would not fit one upload of 4.5 GB');
    expect(masterMaxrateKbps(120 * MIN)).toBeLessThan(UHD_MIN_KBPS);
  });

  it('never upscales a portrait target', () => {
    const portrait = { ...HD, width: 1080, height: 1920 };
    expect(masterFor(portrait, '2160p', 1 * MIN)).toEqual({ resolution: '2160p', video: portrait, scale: 1 });
  });
});

describe("what a cut's manifest records (cutMasterOf, masterSizeOf, masterResolutionRecorded, masterStreamOf)", () => {
  const uhd = masterFor(HD, '2160p', 35 * MIN);
  const recorded = { target: { video: HD }, master: cutMasterOf(uhd) };

  it('records the resolution, the size, the scale and the encode', () => {
    expect(cutMasterOf(uhd)).toEqual({ resolution: '2160p', width: 3840, height: 2160, scale: 2, crf: UHD_MASTER_CRF, maxrateKbps: uhd.maxrateKbps });
    expect(cutMasterOf(masterFor(HD, '1080p', MIN))).toEqual({ resolution: '1080p', width: 1920, height: 1080, scale: 1 });
  });

  it("reads a master's size from its record, else from the segments' target (every master before SW-055), else nothing", () => {
    expect(masterSizeOf(recorded)).toEqual({ width: 3840, height: 2160 });
    expect(masterSizeOf({ target: { video: HD } })).toEqual({ width: 1920, height: 1080 });
    expect(masterSizeOf({})).toBeNull();
    expect(masterSizeOf(null)).toBeNull();
    expect(masterResolutionRecorded(recorded)).toBe('2160p');
    expect(masterResolutionRecorded({ target: { video: HD } })).toBe('1080p');
    expect(masterResolutionRecorded(null)).toBe('1080p');
  });

  it("holds QA to the recorded size: the segments' stream at the master's size", () => {
    expect(masterStreamOf(recorded, HD)).toEqual({ ...HD, width: 3840, height: 2160 });
    expect(masterStreamOf({ target: { video: HD } }, HD)).toEqual(HD);
    expect(masterStreamOf(null, HD)).toBe(HD);
  });

  it('matches two masters only at the same size (nothing recorded matches only nothing recorded)', () => {
    expect(sameMasterSize({ width: 3840, height: 2160 }, { width: 3840, height: 2160 })).toBe(true);
    expect(sameMasterSize({ width: 3840, height: 2160 }, { width: 1920, height: 1080 })).toBe(false);
    expect(sameMasterSize(null, { width: 1920, height: 1080 })).toBe(false);
    expect(sameMasterSize(null, null)).toBe(true);
  });
});

describe("an upscaled master's copy to watch (KI-751: cutWatchOf, masterUpscaled)", () => {
  const id = '6f1c2d4e-8a9b-4c0d-9e1f-2a3b4c5d6e7f';
  it('reads the copy a manifest records, and nothing from a manifest without one or with a malformed one', () => {
    const watch = { assetId: id, width: 1920, height: 1080, crf: 23, maxrateKbps: 8000 };
    expect(cutWatchOf({ watch })).toEqual(watch);
    expect(cutWatchOf({})).toBeNull();
    expect(cutWatchOf(null)).toBeNull();
    expect(cutWatchOf({ watch: { ...watch, assetId: 'not-a-uuid' } })).toBeNull();
    expect(cutWatchOf({ watch: { assetId: id } })).toBeNull();
  });

  it('knows an upscaled master by its recorded scale: a 2160p master has a copy to watch, a 1080p one (or one made before SW-055) is its own', () => {
    expect(masterUpscaled({ master: cutMasterOf(masterFor(HD, '2160p', 35 * MIN)) })).toBe(true);
    expect(masterUpscaled({ master: cutMasterOf(masterFor(HD, '1080p', 35 * MIN)) })).toBe(false);
    // A 2160p episode too long for one upload is mastered at the segments' size: its own copy.
    expect(masterUpscaled({ master: cutMasterOf(masterFor(HD, '2160p', 120 * MIN)) })).toBe(false);
    expect(masterUpscaled({})).toBe(false);
    expect(masterUpscaled(null)).toBe(false);
  });
});
