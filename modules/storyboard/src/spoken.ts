import { HEDGE_PATTERN } from '@docengine/core';
import { DISPUTED_PATTERN, MYTH_PATTERN, UNVERIFIED_PATTERN } from '@docengine/script';
import { rangeOf } from './timing.ts';
import type { PlannedShot } from './draft.ts';
import type { Spine } from './spine.ts';

/**
 * The spoken marking (SW-039): on a channel whose profile marks a legend, an uncertain account or a fiction in words
 * (visual.honestyLabels 'spoken'), no label is drawn on the scene, and the narration heard over the shot must say what
 * the picture is: a later tale, a legend, something nobody can confirm, something to imagine. Code reads it from the
 * words (a phrase list, stated as such: it finds the ways a narrator says it, and a test list holds it), never from a
 * model. The patterns the script's own checks accept for a disputed, unverified or mythical claim (and, for uncertain
 * material, for a probable one) count too, so a line the script's checks passed is a line this passes.
 *
 * What each marking needs:
 * - 'legend' (a LABELLED_LEGEND shot): the words tell it as a tale, a legend, a rumour, a claim nobody can confirm or
 *   the records do not back, or as something to picture; never "probably", which would make a legend likely.
 * - 'uncertain' (a map, timeline or diagram of uncertain material): any of those, or a probable claim's hedge.
 * - 'fiction' (a fictional device the script promised to label): the words say it is imagined or made up.
 * - 'versions' (a COMPETING_VERSIONS shot whose beat shows one account): the words say the accounts differ, or that
 *   the one given cannot be confirmed — the other version is heard, not drawn (KI-596).
 */
export type SpokenNeed = 'legend' | 'uncertain' | 'fiction' | 'versions';

/** A later tale, a legend, a rumour, what nobody can confirm, what the records do not say: said as such. */
const LEGEND_WORDS =
  /\b(later (?:tales?|stories|retellings?|versions?|legends?|chroniclers?|accounts? (?:say|said|claim|claimed))|(?:a|the|one) (?:later |old |tall )?tale|tales? (?:say|said|tell|told|claim|claimed|grew|grow)|legend has it|(?:the )?legend (?:says|said|goes|tells)|(?:as|so) (?:the )?(?:legend|story) goes|the story goes|(?:so|or so) (?:they|people) say|it'?s said|it is said|it was said|(?:is|was|are|were) said to|(?:people|townsfolk|some) (?:said|say|told|tell|claimed|claim|whispered|swore)|rumou?r(?:s|ed)?|gossip|nobody (?:really )?knows|no one (?:really )?knows|(?:nobody|no one) can (?:prove|say|confirm|check|know)|(?:nobody|no one) (?:ever )?(?:proved|confirmed|checked)|we (?:don't|do not|can't|cannot|may never|will never|'ll never) (?:really )?know|the records? (?:don't|do not|doesn't|does not|never|can't|cannot) (?:say|show|confirm|back|mention|record)|(?:they|the records?) don'?t say so|there'?s no record|no record (?:says|shows|confirms|of)|reportedly|supposedly|allegedly|apparently|or so (?:it|the story) goes)\b/i;

/** Words that ask the viewer to picture what is shown, or say it is made up: a fiction, or a legend pictured. */
const IMAGINED_WORDS =
  /\b(imagine|imagined|imagining|picture (?:this|it|that|him|her|them|a|an|the|someone|yourself)|let'?s (?:say|imagine|picture|pretend|call)|suppose|pretend|made[- ]up|invented|imaginary|fictional|fictitious|a composite|our (?:guide|stand-in|witness|companion)|a stand-in|call (?:him|her|them)|we'?ll call|someone like|for the sake of (?:the )?(?:story|argument))\b/i;

/** The phrase in these words that marks them as `need` asks (its words, as found), or null. */
export function spokenMarking(text: string, need: SpokenNeed): string | null {
  const t = text.replace(/[‘’]/g, "'");
  const patterns: RegExp[] =
    need === 'fiction'
      ? [IMAGINED_WORDS]
      : need === 'versions'
        ? [DISPUTED_PATTERN, UNVERIFIED_PATTERN, LEGEND_WORDS]
        : need === 'legend'
        ? [LEGEND_WORDS, MYTH_PATTERN, UNVERIFIED_PATTERN, DISPUTED_PATTERN, IMAGINED_WORDS]
        : [LEGEND_WORDS, MYTH_PATTERN, UNVERIFIED_PATTERN, DISPUTED_PATTERN, IMAGINED_WORDS, HEDGE_PATTERN];
  for (const p of patterns) {
    const m = p.exec(t);
    if (m) return m[0];
  }
  return null;
}

/**
 * The words heard over a shot, as the spoken marking reads them: every sentence the shot's words belong to, whole
 * ("Later tales said fifteen died a day." over a shot that starts at "fifteen" is read as the whole sentence: a hedge
 * governs the sentence it opens). A silence-only shot, or one whose cut points do not resolve, has none.
 */
export function wordsHeardOver(spine: Spine, shot: Pick<PlannedShot, 'narration'>): string {
  if (!shot.narration) return '';
  const r = rangeOf(spine, shot.narration);
  if (typeof r === 'string') return '';
  const sentences = new Set(spine.words.slice(r.from.position, r.to.position).map((w) => `${w.blockKey}\u0000${w.sentence}`));
  const spans = new Map<string, { blockKey: string; start: number; end: number }>();
  for (const w of spine.words) {
    const id = `${w.blockKey}\u0000${w.sentence}`;
    if (!sentences.has(id)) continue;
    const s = spans.get(id);
    if (!s) spans.set(id, { blockKey: w.blockKey, start: w.start, end: w.end });
    else {
      s.start = Math.min(s.start, w.start);
      s.end = Math.max(s.end, w.end);
    }
  }
  return [...spans.values()]
    .map((s) => {
      const text = spine.block(s.blockKey)?.block.text ?? '';
      let end = s.end;
      while (end < text.length && !/\s/.test(text[end] ?? ' ')) end++; // the sentence's closing mark ("fire." "so?")
      return text.slice(s.start, end);
    })
    .join(' ');
}

/** Why a shot's words do not mark it as `need` asks (null: they do; the reason names the need in words). */
export function spokenMarkingMissing(words: string, need: SpokenNeed): string | null {
  if (spokenMarking(words, need)) return null;
  const what =
    need === 'versions'
      ? 'that the accounts differ ("the accounts differ", "others say", "it is disputed", "reportedly")'
      : need === 'fiction' ? 'that it is imagined or made up ("picture this", "imagine", "let\'s say")' : need === 'legend' ? 'that it is a later tale or a legend ("a later tale", "legend has it", "the story goes", "nobody can prove it")' : 'that it is uncertain ("probably", "reportedly", "nobody knows", "the accounts differ")';
  return `the narration over it does not say ${what}, and the channel marks it in words (no label is drawn)`;
}
