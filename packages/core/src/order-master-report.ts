import { z } from 'zod';

// A measured technical check, not an artistic verdict. The proof's internal
// checksum and size are stripped before sending this report to the browser.
const marker = z.object({
  kind: z.enum(['black', 'freeze', 'silence']),
  startMs: z.int().nonnegative(),
  endMs: z.int().positive(),
}).refine(row => row.endMs > row.startMs);
export const ORDER_MASTER_MARKER_LIMIT = 12;
export const orderMasterReportSchema = z.object({
  reportVersion: z.literal(1),
  durationMs: z.int().positive().max(8_000_000),
  width: z.int().positive(),
  height: z.int().positive(),
  decodedFrames: z.int().min(2),
  videoCodec: z.literal('h264'),
  audioCodec: z.literal('aac'),
  audioChannels: z.int().min(1).max(2),
  sampleRate: z.int().positive(),
  trackDifferenceMs: z.int().min(0).max(150),
  integratedLufs: z.number(),
  truePeakDb: z.number(),
  warningCount: z.int().nonnegative(),
  loudnessWarning: z.boolean(),
  peakWarning: z.boolean(),
  markers: z.array(marker).max(ORDER_MASTER_MARKER_LIMIT),
}).refine(row => row.warningCount >= row.markers.length &&
  row.markers.every(mark => mark.endMs <= row.durationMs));
export type OrderMasterReport = z.infer<typeof orderMasterReportSchema>;
