import { RenderCaptionWord } from '@docengine/core';
import type { BillingOrder, Tx } from '@docengine/database';
import type { StorageProvider } from '@docengine/providers';
import { episodeCues, toSrt, toVtt } from '@docengine/render';
import type { Extra } from './billing-delivery-bundle.ts';
import { Creative } from './order-creative.ts';
import { revisedBoard } from './order-part-revision.ts';
import { episodeTracks } from './order-episode-engine.ts';
import { orderThumbnail } from './order-extras-thumbnail.ts';
import { unavailable } from './studio-review-delivery.ts';

type Selection = {
  kind: string; id: string; durationMs: number; version: number; mock: boolean;
  assetId: string; checksum: string; sizeBytes: string;
};
type Asset = { projectId: string | null; metadata: unknown; storageKey: string };
type Chapter = { startMs: number; title: string };
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const clean = (value: unknown) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim() : '';
const json = (name: Extra['name'], label: string, data: unknown): Extra => ({
  name, label, extension: 'json', type: 'application/json', content: JSON.stringify(data, null, 2) + '\n',
});

function stamp(startMs: number) {
  const seconds = Math.floor(startMs / 1000);
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map((n) => String(n).padStart(2, '0')).join(':');
}

// Read only fields meant for publication. Never use the project title, subject, notes or order as copy.
// Reject an accidental echo of the client's instructions even in a public-facing field.
function publicCopy(order: BillingOrder, additionalNotes: string[] = []) {
  const kit = obj(obj(order.creative).kit);
  const notes = list(order.sceneEdits).map((edit) => obj(edit).note);
  // Style and tone are ordinary words that may appear in the narration. They are never used as copy.
  const privateText = [order.brief, order.revisionNotes, kit.name, kit.audience, ...notes, ...additionalNotes]
    .map(clean).filter(Boolean).map((s) => s.toLowerCase());
  return (value: unknown) => {
    const text = clean(value);
    const lower = text.toLowerCase();
    if (!text || privateText.some((s) => lower === s || (s.length > 6 && lower.includes(s)))) return '';
    return text;
  };
}

async function rehearsalEpisode(db: Tx, order: BillingOrder, source: Selection, version: number, extras: Extra[]) {
  const board = Creative.safeParse(order.creative).data?.board;
  const plan = board?.episode;
  if (!board || !plan || order.kind !== 'EPISODE' || order.fulfillmentMode !== 'rehearsal' ||
    source.version !== version || order.targetSeconds !== plan.minutes * 60 ||
    source.durationMs !== order.targetSeconds * 1000) throw unavailable();

  // Rebuild the approved rehearsal's effective script with the same clock
  // and version as the preview. Never switch the original caption opt-in.
  const { privateNotes = [] } = await revisedBoard(db, order, board);
  const copy = publicCopy(order, [board.research, ...plan.parts.map(part => part.synopsis), ...privateNotes]);
  const narration = plan.parts.map(part => clean(part.narration)).filter(Boolean);
  // Check before cue splitting so a private phrase cannot straddle a caption boundary.
  // Suppress the whole optional track if a line copies instructions. Never substitute
  // trailer text, title cards, synopsis or production notes for missing narration.
  const optedIn = plan.deliveryCaptions === true && narration.length > 0 &&
    narration.every(text => copy(text)) && !!copy(narration.join(' '));
  const tracks = episodeTracks({ ...board, episode: { ...plan, deliveryCaptions: optedIn } });
  const chapters = tracks.chapters.map(({ startMs, title }, i) => ({
    startMs, title: copy(title) || 'Part ' + (i + 1),
  }));
  let lead = 'A private playback rehearsal with timed title cards and synthetic audio.';
  if (optedIn && tracks.srt.trim() && tracks.vtt.trim()) {
    extras.push(
      { name: 'srt', label: 'Estimated SRT captions', type: 'application/x-subrip', extension: 'srt', content: tracks.srt },
      { name: 'vtt', label: 'Estimated WebVTT captions', type: 'text/vtt', extension: 'vtt', content: tracks.vtt },
    );
    lead += ' Caption timings are estimated from the submitted narration. The audio contains no spoken voice.';
  }
  return { lead, chapters };
}

function chapterList(input: unknown, words: RenderCaptionWord[], ms: number, copy: ReturnType<typeof publicCopy>): Chapter[] {
  const chapters = list(input).flatMap((raw) => {
    const { startMs, title, firstWords } = obj(raw);
    if (typeof startMs !== 'number' || !Number.isSafeInteger(startMs) || startMs < 0 || startMs >= ms) return [];
    const label = copy(title) || copy(firstWords).split(' ').slice(0, 8).join(' ');
    return label ? [{ startMs, title: label.slice(0, 90) }] : [];
  }).sort((a, b) => a.startMs - b.startMs);
  if (chapters.length === 0 && words.length) {
    // No editorial chapter marks. Use the actual first spoken words near each time boundary.
    const interval = Math.max(10_000, Math.floor(ms / 3));
    for (let t = 0; t < ms && ms - t >= 10_000; t += interval) {
      const i = words.findIndex((word) => word.startMs >= t);
      if (i === -1) break;
      const title = copy(words.slice(i, i + 6).map((word) => word.text).join(' '));
      if (title) chapters.push({ startMs: t, title: title.slice(0, 90) });
    }
  }
  if (chapters[0]?.startMs !== 0) chapters.unshift({ startMs: 0, title: 'Opening' });
  return chapters.filter((item, i) => !i || item.startMs !== chapters[i - 1]!.startMs);
}

function captionWords(input: unknown, durationMs: number, copy: ReturnType<typeof publicCopy>) {
  const words = list(input).map((value) => {
    const { word, text, startMs, endMs } = obj(value);
    const result = RenderCaptionWord.safeParse({ text: clean(text ?? word), startMs, endMs });
    if (!result.success) throw unavailable();
    return result.data;
  });
  if (words.some((word, i) => word.startMs >= durationMs || word.endMs < word.startMs || (i > 0 && word.startMs < words[i - 1]!.startMs))) {
    throw unavailable();
  }
  if (words.length && !copy(words.map((word) => word.text).join(' '))) throw unavailable();
  return words;
}

/** Only the current production's public copy, rendered words, chapter marks and source citations can leave the studio. */
export async function orderExtras(db: Tx, storage: StorageProvider, source: Selection, asset: Asset, order: BillingOrder, path?: string) {
  const { id, kind, durationMs, mock } = source;
  const metadata = obj(asset.metadata);
  const copy = publicCopy(order);
  const extras: Extra[] = [];
  const credits = new Set<string>();
  const sources: { title: string; citation: string }[] = [];
  let title: string;
  let lead: string;
  let marks: unknown;
  let episodeChapters: Chapter[] | undefined;
  let words: RenderCaptionWord[] = [];
  const version = (order.previewVersion ?? 0) + 1;
  if (kind === 'rehearsal' || kind === 'commission') {
    if (metadata.orderId !== order.id || metadata.runId !== id || metadata.version !== version) throw unavailable();
    if (kind === 'rehearsal') {
      if (!mock || metadata.rehearsal !== true) throw unavailable();
      title = 'Playback rehearsal';
      if ('episode' in obj(obj(order.creative).board) || (order.kind === 'EPISODE' && 'board' in obj(order.creative))) {
        ({ lead, chapters: episodeChapters } = await rehearsalEpisode(db, order, source, version, extras));
      } else {
        lead = 'A private test video with four storyboard panels, a moving marker and synthetic audio for checking playback.';
        marks = ['Opening', 'Visual style', 'Story beat', 'Playback check'].map((name, i) => ({ startMs: i * 4000, title: name }));
      }
    } else {
      if (mock || metadata.sample !== true || obj(metadata.qa).passed !== true) throw unavailable();
      title = copy(metadata.title) || 'Animated short';
      lead = copy(metadata.description);
      words = captionWords(obj(metadata.captions).words, durationMs, copy);
    }
  } else if (kind === 'film' && !mock && asset.projectId && metadata.renderId === id) {
    const projectId = asset.projectId;
    const film = await db.animationRender.findFirst({
      where: { id, projectId, assetId: source.assetId, status: 'SUCCEEDED', checksPassed: true,
        project: { metadata: { path: ['orderId'], equals: order.id } } },
      select: { report: true, spec: true },
    });
    if (!film) throw unavailable();
    const pkg = await db.videoPackage.findFirst({
      where: { projectId, renderId: id, episodeCutId: null }, orderBy: { createdAt: 'desc' },
      select: { chosenTitle: true, description: true, chapters: true },
    });
    title = copy(pkg?.chosenTitle) || 'Animated film';
    lead = copy(pkg?.description);
    const report = obj(film.report);
    words = captionWords(obj(obj(film.spec).captions).words, durationMs, copy);
    marks = list(pkg?.chapters).length ? pkg?.chapters : report.chapters;
    for (const credit of list(obj(report.music).attributions)) if (copy(credit)) credits.add(copy(credit));
    const cited = await db.source.findMany({
      where: { projectId, retrievalStatus: 'RETRIEVED', duplicateOfId: null, citations: { some: {} } },
      select: { title: true, citation: true }, orderBy: { id: 'asc' },
    });
    for (const row of cited) {
      if (copy(row.title) && copy(row.citation)) sources.push({ title: copy(row.title), citation: copy(row.citation) });
    }
  } else throw unavailable();

  if (!mock) for (const credit of list(metadata.attributions)) if (copy(credit)) credits.add(copy(credit));
  if (words.length) {
    const cues = episodeCues([{ words, startMs: 0, durationMs }]);
    if (!cues.length) throw unavailable();
    extras.push(
      { name: 'srt', label: 'SRT captions', type: 'application/x-subrip', extension: 'srt', content: toSrt(cues) },
      { name: 'vtt', label: 'WebVTT captions', type: 'text/vtt', extension: 'vtt', content: toVtt(cues) },
    );
    if (!lead) {
      const spoken = words.map((w) => w.text).join(' ');
      lead = spoken.match(/^.{1,320}?[.!?](?= |$)/u)?.[0] || (spoken.length <= 320 ? spoken : '');
    }
  }
  const chapters = episodeChapters ?? chapterList(marks, words, durationMs, copy);
  const timeline = chapters.map((ch) => stamp(ch.startMs) + ' ' + ch.title).join('\n');
  const lines = [lead || 'An original animated story told through illustration, narration and sound.', timeline];
  if (sources.length) lines.push('Sources\n' + sources.map((s) => s.citation).join('\n'));
  if (credits.size) lines.push('Credits\n' + [...credits].join('\n'));
  const description = lines.join('\n\n').slice(0, 5000).trimEnd();
  extras.push(
    json('metadata', 'Video details', { title, description, tags: [], durationMs, version, mock }),
    { name: 'description', label: 'Description', extension: 'txt', type: 'text/plain', content: description + '\n' },
    json('chapters', 'Chapters', chapters),
  );
  if (sources.length || credits.size) extras.push(json('sources', 'Sources and credits', { sources, credits: [...credits] }));
  if (kind !== 'rehearsal' && !path) throw unavailable();
  const content = await orderThumbnail(storage, order.id, source.assetId, durationMs, path);
  extras.push({ name: 'thumbnail', label: 'PNG thumbnail', type: 'image/png', extension: 'png', content });
  return extras;
}
