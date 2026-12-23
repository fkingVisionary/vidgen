import { FILE_SCAN_LIMITS, FileScanReport, type AnimationCheck, type FileScanFinding, type FileScanKind, type RenderSpec } from '@docengine/core';
import { CHUNK_TARGET_MS, FRAME_SCAN, assessDetections, assessFrames, msToFrame, planChunks, plannedFrames, scanFile, storySegments, type Detections, type FrameStats } from '@docengine/render';

/**
 * The finished story file decoded once and checked (FILECHECK-1, KI-897).
 *
 * Until this, the only check of the finished MP4 read its container (size, length, a sound stream): no frame was
 * decoded, so a frame nobody planned (a blank picture for a thirtieth of a second: KI-890; a shot's first frame with
 * the camera in the wrong place: KI-761) could only be found by someone watching. Each was fixed where it arose, but a
 * new cause of the same picture would ship unseen. So every finished file is read once, right after its probe, and
 * what a viewer would see is held against what the render spec plans:
 * - 'flash' and 'blank' (counted): the per-frame rules of @docengine/render's frame-scan;
 * - 'file-picture' (information): the master's black and frozen findings on this file. Their limits were set for an
 *   episode's master and have never been measured on a story file, so they do not count yet;
 * - 'file-sound' (information): silence, loudness, true peak. The sound is a stream copy of the mix the job already
 *   measures and counts;
 * - 'file-scan' (information): what was decoded and how long it took, or why the scan did not run.
 * Each finding is named by shot, frame, time and render chunk in the report's fileScan.
 *
 * The scan only reads the file. It never fails or changes a render: whatever goes wrong with it (ffmpeg will not
 * start or exits badly, its deadline passes, its log will not parse, the stream ends inside a frame) is 'file-scan'
 * not ok and nothing else, and the file is stored as before. Rendering the affected chunk again is not built: it
 * needs the owner's yes.
 */

/**
 * The scan's own deadline: the video's own length, and never under two minutes. Eight minutes of 1080p took 63 s on
 * four idle cores and 122 s on four busy ones, so half the length would be too near on a smaller machine, and a scan
 * that never finishes in time is a check that never runs.
 */
export const scanDeadlineMs = (durationMs: number) => Math.max(120_000, Math.round(durationMs));

/** How many shots a counted check's detail names. */
const NAMED = 6;
/** The detectors' findings a report always has room for: the flash and blank findings take the rest of the list. */
const DETECTOR_ROOM = 50;

const clip = (s: string, n: number = FILE_SCAN_LIMITS.detail) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** m:ss.ff on the video. */
const clock = (ms: number) => {
  const hundredths = Math.round(Math.max(0, ms) / 10);
  const m = Math.floor(hundredths / 6000);
  return `${m}:${((hundredths - m * 6000) / 100).toFixed(2).padStart(5, '0')}`;
};
const percent = (share: number) => `${Math.round(share * 100)}%`;
const finite = (x: number, otherwise: number) => (Number.isFinite(x) ? x : otherwise);
const WHERE_WORDS = { inside: 'inside the shot', start: "at the shot's first frames", end: "at the shot's last frames" } as const;

type Tally = NonNullable<FileScanReport['tally']>;
/** Every finding by kind: how many, over how many frames (a flash's or a blank's), in how many shots. */
function tallyOf(findings: readonly FileScanFinding[]): Tally {
  const shots = new Map<string, Set<string>>();
  const out: Tally = {};
  for (const f of findings) {
    const t = (out[f.kind] ??= { findings: 0, frames: 0, shots: 0 });
    t.findings++;
    t.frames += f.frames ?? 0;
    if (!shots.has(f.kind)) shots.set(f.kind, new Set());
    if (f.sceneId) shots.get(f.kind)!.add(f.sceneId);
    t.shots = shots.get(f.kind)!.size;
  }
  return out;
}

/**
 * The report of a scan that ran: the frames' findings and the detectors', each named by the scene on top there, its
 * shot, its time and the chunk of the render that holds it. Pure.
 */
export function storyFileReport(spec: RenderSpec, detections: Detections, stats: FrameStats, ms: number): FileScanReport {
  const plan = plannedFrames(spec);
  const chunks = planChunks(spec, CHUNK_TARGET_MS);
  const frameMs = (f: number) => Math.round((f * 1000) / spec.fps);
  const sceneAt = (frame: number) => spec.scenes[plan.sceneOf[Math.min(Math.max(0, frame), plan.total - 1)] ?? -1];
  const chunkOf = (frame: number) => chunks.find((c) => frame >= c.fromFrame && frame <= c.toFrame)?.index ?? chunks.at(-1)?.index ?? 0;
  const named = (scene: RenderSpec['scenes'][number] | undefined) => (scene ? { sceneId: scene.id, shotKey: scene.shotKey } : {});
  const label = (scene: RenderSpec['scenes'][number] | undefined) => scene?.shotKey ?? scene?.id ?? 'the video';

  const frames = assessFrames(stats, plan).map((f): FileScanFinding => {
    const scene = f.scene >= 0 ? spec.scenes[f.scene] : undefined;
    const atMs = frameMs(f.fromFrame);
    const run = `${f.frames} frame${f.frames > 1 ? 's' : ''}`;
    const detail =
      f.kind === 'blank'
        ? `${label(scene)}: ${run} blank at ${clock(atMs)} (${WHERE_WORDS[f.where]}): ${percent(f.measured)} of the picture one flat colour (${f.colour}), ${percent(f.threshold)} or more is blank for this shot`
        : `${label(scene)}: the picture flashes for ${run} at ${clock(atMs)} (${WHERE_WORDS[f.where]}): a change of ${f.measured} of 255 in a frame where the shot is steady, ${f.threshold} or more is a flash`;
    return {
      kind: f.kind,
      severity: 'blocking',
      ...named(scene),
      fromFrame: f.fromFrame,
      frames: f.frames,
      atMs,
      endMs: frameMs(f.fromFrame + f.frames),
      where: f.where,
      chunk: chunkOf(f.fromFrame),
      measured: f.measured,
      threshold: f.threshold,
      ...(f.colour ? { colour: f.colour } : {}),
      detail: clip(detail),
    };
  });

  // The master's own judgement, unchanged, on a timeline whose joins are the story's planned dips.
  const detectors = assessDetections(detections, storySegments(spec)).map((d): FileScanFinding => {
    const isRun = d.atMs !== undefined && d.endMs !== undefined;
    const scene = isRun ? sceneAt(msToFrame((d.atMs! + d.endMs!) / 2, spec.fps)) : undefined;
    return {
      kind: d.check,
      severity: d.severity,
      ...named(scene),
      ...(isRun ? { atMs: Math.round(d.atMs!), endMs: Math.round(d.endMs!), chunk: chunkOf(msToFrame(d.atMs!, spec.fps)) } : {}),
      measured: finite(d.measured, 0),
      threshold: d.threshold,
      detail: clip(`${isRun ? `${label(scene)}: ` : ''}${d.detail.replaceAll('the master', 'the video')}`),
    };
  });

  const tally = tallyOf([...frames, ...detectors]);
  const keptDetectors = detectors.slice(0, DETECTOR_ROOM);
  const findings = [...frames.slice(0, FILE_SCAN_LIMITS.findings - keptDetectors.length), ...keptDetectors];
  const { loudness } = detections;
  return {
    ran: true,
    frames: stats.frames,
    expectedFrames: plan.total,
    // Never under zero: the time is the wall clock's, and a clock set back while the scan ran would make the report one
    // its contract refuses (KI-897).
    ms: Math.max(0, Math.round(ms)),
    thresholds: { flatTolerance: FRAME_SCAN.flatTolerance, flash: FRAME_SCAN.flash, edge: FRAME_SCAN.edge, blank: FRAME_SCAN.blank },
    loudness: loudness ? { integratedLufs: finite(loudness.integratedLufs, -70), truePeakDb: Number.isFinite(loudness.truePeakDb) ? loudness.truePeakDb : null } : null,
    findings,
    tally,
    dropped: frames.length + detectors.length - findings.length,
  };
}

/**
 * Scans the finished file against its spec. Never throws for the scan's own sake: only the job's own abort (a cancel,
 * a shutdown) passes through, as from any other step; everything else comes back as a report that did not run.
 */
export async function scanStoryFile(file: string, spec: RenderSpec, signal: AbortSignal): Promise<FileScanReport> {
  signal.throwIfAborted();
  const started = Date.now();
  const limitMs = scanDeadlineMs(spec.durationMs);
  const deadline = AbortSignal.timeout(limitMs);
  // This is the report of last resort, so it must fit its contract whatever happened: the dashboard and a sample's
  // result read the whole stored render report through it, and one field out of it would hide the lot (KI-897).
  const notRun = (reason: string): FileScanReport => ({ ran: false, reason: clip(reason), ms: Math.max(0, Date.now() - started) });
  try {
    const { detections, stats } = await scanFile(file, spec.durationMs, AbortSignal.any([signal, deadline]));
    if (stats.frames === 0) return notRun('no frame of the file could be decoded');
    if (stats.partialBytes > 0) return notRun(`the picture stream ended inside a frame (${stats.partialBytes} bytes after ${stats.frames} whole frames)`);
    const report = storyFileReport(spec, detections, stats, Date.now() - started);
    // A report its contract would refuse would make the whole stored render report unreadable: say so here instead.
    const fits = FileScanReport.safeParse(report);
    return fits.success ? report : notRun(`the scan's report does not fit its contract (${fits.error.issues[0]?.path.join('.')}: ${fits.error.issues[0]?.message})`);
  } catch (e) {
    if (signal.aborted) throw e;
    return notRun(deadline.aborted ? `the scan passed its deadline of ${Math.round(limitMs / 1000)} s` : e instanceof Error ? e.message : String(e));
  }
}

const PICTURE_KINDS: readonly FileScanKind[] = ['black', 'black-total', 'freeze'];
const SOUND_KINDS: readonly FileScanKind[] = ['silence', 'loudness', 'true-peak', 'audio'];

/**
 * The scan's checks for the render's list. A scan that ran, on a file as long as its spec: 'flash' and 'blank'
 * (counted), 'file-picture', 'file-sound' and 'file-scan' (information: INFORMATION_CHECKS). A scan that did not run,
 * or a file more than a frame longer or shorter than its spec (its findings could name the wrong shots): 'file-scan'
 * alone, not ok. A check that did not run is neither a pass nor a fail, so the counted ones are left out then.
 */
export function fileScanChecks(r: FileScanReport): AnimationCheck[] {
  if (!r.ran) return [{ name: 'file-scan', ok: false, detail: `the finished file was not scanned (${r.reason ?? 'no reason given'}): the render stands as it is, unchecked for flash and blank frames` }];
  const decoded = r.frames ?? 0;
  const expected = r.expectedFrames ?? decoded;
  const found = r.findings ?? [];
  if (Math.abs(decoded - expected) > 1) {
    const kept = found.filter((f) => f.kind === 'flash' || f.kind === 'blank').length;
    return [{ name: 'file-scan', ok: false, detail: `${decoded} frames decoded where the spec plans ${expected}: the scan's findings could name the wrong shots, so its ${kept} flash and blank finding(s) are kept in the report and not counted` }];
  }
  // The whole count, whatever the list had room for (a report without its tally: the list's own).
  const tally = r.tally ?? tallyOf(found);
  const counted = (kind: 'flash' | 'blank', none: string, some: (runs: number, frames: number, shots: number) => string): AnimationCheck => {
    const t = tally[kind];
    if (!t?.findings) return { name: kind, ok: true, detail: none };
    const names = found.filter((f) => f.kind === kind).slice(0, NAMED).map((f) => `${f.shotKey ?? f.sceneId ?? 'the video'} at ${clock(f.atMs ?? 0)}`);
    return { name: kind, ok: false, detail: `${some(t.findings, t.frames, t.shots)}: ${names.join(', ')}${t.findings > names.length ? `, and ${t.findings - names.length} more` : ''}` };
  };
  const informed = (name: string, kinds: readonly FileScanKind[], none: string): AnimationCheck => {
    const of = found.filter((f) => kinds.includes(f.kind));
    const blocking = of.filter((f) => f.severity === 'blocking');
    const warnings = of.filter((f) => f.severity === 'warning');
    const said = [...blocking.map((f) => f.detail), ...(warnings.length ? [`not counted against it: ${warnings.map((f) => f.detail).join('; ')}`] : [])];
    return { name, ok: blocking.length === 0, detail: clip(said.length ? `${blocking.length ? '' : `${none}; `}${said.join('; ')}` : none, 900) };
  };
  const level = r.loudness ? `${r.loudness.integratedLufs} LUFS, true peak ${r.loudness.truePeakDb ?? '-inf'} dBTP` : 'no sound stream';
  return [
    counted('flash', `no flash frame in ${decoded} frames`, (runs, frames, shots) => `${runs} flash(es) of ${frames} frame(s) in ${shots} shot(s)`),
    counted('blank', `no blank frame in ${decoded} frames`, (_runs, frames, shots) => `${frames} blank frame(s) in ${shots} shot(s)`),
    informed('file-picture', PICTURE_KINDS, 'no black or frozen stretch in the finished file'),
    informed('file-sound', SOUND_KINDS, `${level}; no silent stretch in the finished file`),
    { name: 'file-scan', ok: true, detail: `${decoded} frames of the finished file decoded and checked in ${((r.ms ?? 0) / 1000).toFixed(1)} s${r.dropped ? `; ${r.dropped} finding(s) past the report's ${FILE_SCAN_LIMITS.findings} are counted, not listed` : ''}` },
  ];
}
