import type { OrderMasterReport } from '@docengine/core';
import { orderMasterReportSchema } from '@docengine/core';
import { describe, expect, it, vi } from 'vitest';
import { masterTime, seekMasterMarker } from './studio-master-check.tsx';

const report: OrderMasterReport = {
  reportVersion: 1, width: 1280, height: 720, durationMs: 1_800_000,
  decodedFrames: 43_200, videoCodec: 'h264', audioCodec: 'aac',
  audioChannels: 2, sampleRate: 48000, trackDifferenceMs: 15,
  integratedLufs: -14.4, truePeakDb: -1.5, warningCount: 1, loudnessWarning: false, peakWarning: false,
  markers: [{ kind: 'freeze', startMs: 390000, endMs: 394000 }],
};
describe('technical master review', () => {
  it('validates bounds and strips private storage proof fields', () => {
    expect(orderMasterReportSchema.parse({ ...report, checksum: 'secret', sizeBytes: 3000 })).toEqual(report);
    for (const invalid of [
      { ...report, trackDifferenceMs: 151 }, { ...report, integratedLufs: Infinity },
      { ...report, warningCount: 0 }, { ...report, markers: [{ kind: 'freeze', startMs: 100, endMs: 99 }] },
      { ...report, markers: [{ kind: 'freeze', startMs: 1, endMs: report.durationMs + 1 }] },
    ]) expect(orderMasterReportSchema.safeParse(invalid).success).toBe(false);
  });

  it('seeks just before the measured moment only when the current cut is loaded', () => {
    const source = '/api/billing/orders/mine/preview/2/master';
    const player = { readyState: 1, currentTime: 0, duration: 1800, pause: vi.fn(), getAttribute: () => source } as unknown as HTMLVideoElement;
    expect(seekMasterMarker(player, report, 390000, source)).toBe(true);
    expect(player.pause).toHaveBeenCalledOnce();
    expect(player.currentTime).toBe(389.5);
    expect(seekMasterMarker(player, report, 100, source)).toBe(true);
    expect(player.currentTime).toBe(0);
    expect(seekMasterMarker(player, report, 390000, '/old-cut')).toBe(false);
    expect(seekMasterMarker(player, report, NaN, source)).toBe(false);
    expect(seekMasterMarker(player, report, report.durationMs, source)).toBe(false);
    expect(seekMasterMarker({ ...player, duration: 1801 } as HTMLVideoElement, report, 390000, source)).toBe(false);
    expect(seekMasterMarker({ ...player, readyState: 0 } as HTMLVideoElement, report, 390000, source)).toBe(false);
    expect(masterTime(390250)).toBe('6:30.2');
  });
});
