import { wordSpans } from '@docengine/voice';
import type { BenchFixture, FixtureLine } from '../bench/fixtures.ts';
import type { EffectiveGuide } from '../channel/service.ts';
import type { RenderInputs } from '../stage/inputs.ts';
import type { NarrationCharacters } from '../stage/narrator.ts';
import { isChartTreatment } from '../stage/plan.ts';
import { tileShots } from '../stage/spec.ts';
import type { CastIndex, ShotInput, StageWord } from '../stage/types.ts';
import { sameWord, writtenOf } from '../stage/written.ts';
import { stagesCharts, stagesMaps } from '../visual-policy.ts';
import type { SampleLine } from './narration.ts';

/**
 * What a sample is rendered from: the fixture's shots timed on its
 * narration as a storyboard's shots are timed on theirs (each shot starts
 * just before its line is heard and runs until the next one starts; the last
 * runs on a little after its last word), the narration's words with their
 * ids (w0, w1, …), the channel's guide and cast library index, and each
 * line's delivery emotion. Then tiled and given its openers as
 * loadRenderInputs does for a storyboard version. Pure.
 */

/** A shot starts this long before the first word of its line (the picture leads the voice a little). */
export const SAMPLE_LEAD_MS = 150;
/** The last shot runs this long after the last word. */
export const SAMPLE_TAIL_MS = 700;

/** The fixture's narration lines (refused where a shot has none, or a line names no shot of it). */
export function linesOf(fixture: BenchFixture): FixtureLine[] {
  const lines = fixture.narration ?? [];
  const keys = fixture.shots.map((s) => s.key);
  if (lines.length !== keys.length || lines.some((l, i) => l.shotKey !== keys[i])) throw new Error(`The fixture "${fixture.title.text}" has no narration line for each of its shots, in order`);
  return lines;
}

export function sampleRenderInputs(a: { fixture: BenchFixture; lines: readonly SampleLine[]; guide: EffectiveGuide; cast: CastIndex; characters?: NarrationCharacters | null }): Omit<RenderInputs, 'storyboard'> {
  const { fixture } = a;
  const said = linesOf(fixture);
  const byShot = new Map(a.lines.map((l) => [l.shotKey, l]));
  // Each word as the fixture's line writes it, with its punctuation, for the captions (SW-031); the bare word for the rest.
  const words: StageWord[] = [];
  for (const l of a.lines) {
    const text = said.find((x) => x.shotKey === l.shotKey)?.text ?? '';
    const spans = wordSpans(text);
    const written = spans.length === l.words.length ? writtenOf(text, spans) : [];
    l.words.forEach((w, i) => {
      const x = sameWord(w.word, written[i]);
      words.push({ id: `w${words.length}`, text: w.word, startMs: w.startMs, endMs: w.endMs, ...(x && x !== w.word ? { written: x } : {}) });
    });
  }
  const lastEnd = Math.max(...a.lines.map((l) => l.words.at(-1)?.endMs ?? l.endMs));
  const starts = fixture.shots.map((s, i) => {
    const line = byShot.get(s.key);
    if (!line?.words.length) throw new Error(`Shot ${s.key} has no narrated word`);
    if (i === 0) return 0;
    const prev = byShot.get(fixture.shots[i - 1]!.key)!;
    return Math.max(prev.words.at(-1)!.endMs, line.words[0]!.startMs - SAMPLE_LEAD_MS);
  });
  const shots: ShotInput[] = fixture.shots.map((s, i) => ({
    ...structuredClone(s),
    startMs: starts[i]!,
    endMs: i + 1 < starts.length ? starts[i + 1]! : lastEnd + SAMPLE_TAIL_MS,
    emotion: said[i]!.emotion,
  }));
  const tiled = tileShots(shots);
  // A text/motion treatment may be a chapter card only when it opens its section (as loadRenderInputs sets it), and a
  // map shot is a scene in its painted map set where the channel stages its maps (PILOT-FIX-5a; a fixture without one
  // has nothing to flag).
  const staged = tiled.shots.some((s) => s.treatment === 'MAP_ANIMATION') && stagesMaps(a.guide.content);
  // A chart, a diagram or a timeline is a scene with its people where the channel stages them (PILOT-FIX-6; a fixture
  // without one has nothing to flag).
  const charted = tiled.shots.some((s) => isChartTreatment(s.treatment)) && stagesCharts(a.guide.content);
  tiled.shots.forEach((s, i) => {
    s.opener = i === 0 || tiled.shots[i - 1]!.sectionKey !== s.sectionKey;
    if (staged) s.maps = false;
    if (charted) s.charts = false;
  });
  const { asked: _forAVideo, ...castOfSample } = a.cast;
  return {
    guide: a.guide,
    shots: tiled.shots,
    subjects: structuredClone(fixture.subjects),
    words,
    // The drawings the owner asked for again are the next video's to draw (KI-966): not the sample's, nor in its price.
    cast: castOfSample,
    sourced: new Map(),
    emotions: said.map((l) => l.emotion),
    notes: tiled.notes,
    // The voice's character timings, on the same clock as the words (the lively narrator's bilabials, SW-031).
    ...(a.characters ? { characters: a.characters } : {}),
  };
}

/** Words a second the estimate times an unnarrated fixture at (a calm narrator: about 150 a minute). */
const NOMINAL_MS_PER_WORD = 400;
const NOMINAL_GAP_MS = 300;

/** The fixture's lines on a nominal clock (no voice yet): what the estimate plans before the narration exists. */
export function nominalLines(fixture: BenchFixture): SampleLine[] {
  let clock = 0;
  return linesOf(fixture).map((l) => {
    const words = wordSpans(l.text).map((w) => {
      const at = clock;
      clock += NOMINAL_MS_PER_WORD;
      return { word: w.word, startMs: at, endMs: at + NOMINAL_MS_PER_WORD - 60 };
    });
    const line = { shotKey: l.shotKey, startMs: words[0]?.startMs ?? clock, endMs: words.at(-1)?.endMs ?? clock, words };
    clock += NOMINAL_GAP_MS;
    return line;
  });
}
