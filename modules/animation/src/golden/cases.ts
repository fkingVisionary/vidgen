import { CARTOON_STYLE_PACK, historyEconomicsGuide, type ChannelStyleGuideContent, type ShotSpec } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { characterPrompt, objectStyle, posePrompt, propPrompt, setPrompt, withoutLighting } from '../cast/prompts.ts';
import { qaPrompt, qaSystemPrompt } from '../cast/qa.ts';
import { artDirectionPrompt, artDirectionSystemPrompt, castReviewPrompt, castReviewSystemPrompt } from '../stage/direction.ts';
import { lookPrompt, lookSystemPrompt } from '../stage/look.ts';
import { castBrief, choreographyPrompt, choreographySystemPrompt, planBrief } from '../stage/prompts.ts';
import { assembleSpec } from '../stage/spec.ts';
import { surfacesSystemPrompt } from '../stage/surfaces.ts';
import type { CastIndex, CastPlan, ShotInput, StageWord } from '../stage/types.ts';

/**
 * The History & Economics golden cases: every prompt (and the render spec)
 * the animation engine builds, computed for the default channel profile.
 * Their outputs were written to history-economics.json from the code as it
 * was before the channel profile reached these prompts (Stage 2B), so the
 * test that recomputes them proves the History & Economics channel, and
 * every project in no channel, still gets byte-identical prompts. Never
 * regenerate the JSON to make that test pass: a difference is a change to
 * the History & Economics channel's videos.
 */

const AT = '2026-12-01T00:00:00.000Z';
const base = historyEconomicsGuide(AT);
const withPacing = (onScreenText: 'none' | 'marks' | 'words'): ChannelStyleGuideContent => ({ ...base, pacing: { ...base.pacing, onScreenText, jokesPerMinute: 4 } });
const withRules: ChannelStyleGuideContent = {
  ...base,
  rules: [
    ...base.rules,
    { id: 'visual-golden-rule', area: 'visual', text: 'Golden visual rule (test).', source: 'manual', createdAt: AT },
    { id: 'pacing-golden-rule', area: 'pacing', text: 'Golden pacing rule (test).', source: 'manual', createdAt: AT },
    { id: 'other-golden-rule', area: 'other', text: 'Golden other rule (test).', source: 'manual', createdAt: AT },
  ],
};
const noBanned: ChannelStyleGuideContent = { ...base, visualStyle: { ...base.visualStyle, bannedLooks: [] } };

export const GOLDEN_GUIDES: Record<string, ChannelStyleGuideContent> = { base, marks: withPacing('marks'), words: withPacing('words'), none: withPacing('none'), rules: withRules, noBanned };

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'Shows the trade (golden).',
    description: 'Traders haggle over a bulb in a tavern at night (golden).',
    composition: 'Wide (golden).',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: 'PUSH_IN', intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A smoky tavern with wooden tables' },
    objects: [{ name: 'a clay pipe', basis: 'PERIOD_GENERIC', claimKeys: [] }],
    lighting: 'Candle light (golden).',
    mood: 'Feverish (golden).',
    transitionIn: 'CUT',
    transitionOut: 'CUT',
    continuity: { subjectKeys: [], notes: [] },
    mustShow: [{ detail: 'the bulb', claimKeys: [], origin: 'STORYBOARD' }],
    mustAvoid: [{ text: 'modern clothes', origin: 'STORYBOARD' }],
    specifics: [],
    overlays: [],
    uncertaintyDevice: 'NONE',
    dataSpec: null,
    depiction: 'RECONSTRUCTED',
    styleOverrides: {},
    notes: [],
    ...o,
  };
}

const words: StageWord[] = Array.from({ length: 8 }, (_, i) => ({ id: `w${i}`, text: `word${i}`, startMs: 1000 + i * 400, endMs: 1000 + i * 400 + 350 }));
const detail = { role: 'PRIMARY' as const, action: 'haggles', interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null };
const PIETER = subject('CS01', { name: 'Pieter', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', era: 'Haarlem, 1637', clothing: 'a brown coat' });
const CATS = subject('CS02', { name: 'Jacob Cats', kind: 'CHARACTER', castKind: 'REAL_PERSON', basis: 'DOCUMENTED', era: 'the 1630s', clothing: 'a black coat' });
const subjects = [PIETER, CATS];
const shots: ShotInput[] = [
  { key: 'SH001', sectionKey: 'SC01', startMs: 1000, endMs: 2600, treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: 'RECONSTRUCTION', spec: spec(), subjects: [{ subjectKey: 'CS01', detail }], beatFunctions: [], beatTitle: 'The tavern (golden)', sourcedImage: null },
  { key: 'SH002', sectionKey: 'SC01', startMs: 2600, endMs: 4200, treatment: 'DOCUMENT_ANIMATION', infoClass: 'DOCUMENTED', spec: spec({ uncertaintyDevice: 'ABSENCE', description: 'An empty canal (golden).' }), subjects: [], beatFunctions: [], beatTitle: null, sourcedImage: null },
];
const cast: CastIndex = {
  characters: [{ key: 'pieter', name: 'Pieter', description: 'a plump trader', basis: 'FICTION', nameLabel: false, poses: ['point'] }],
  props: [{ key: 'tulip-bulb', name: 'Tulip bulb', description: 'a brown bulb' }],
  sets: [{ key: 'tavern', name: 'Tavern', description: 'a tavern interior' }],
};
const plan: CastPlan = {
  source: 'ai',
  period: 'Haarlem, 1637',
  characters: [{ key: 'pieter', name: 'Pieter', subjectKey: 'CS01', basis: 'FICTION', reuse: true, description: 'a plump trader', costume: 'a brown coat', features: 'a red nose', role: 'guide', genericFigure: null, group: null }],
  props: [{ key: 'tulip-bulb', name: 'Tulip bulb', description: 'a brown bulb', reuse: true, sizeVsPerson: 0.1 }],
  sets: [{ key: 'tavern', name: 'Tavern', description: 'a tavern interior', reuse: true, shots: ['SH001', 'SH002'] }],
  notes: [],
};

const pack = CARTOON_STYLE_PACK;
const anchored = { pack, anchored: true };
const thijs = { name: 'Thijs', description: 'a lanky young florist at night, dimly lit', basis: 'FICTION' as const, costume: 'a green doublet in candlelight', features: 'a red nose' };
const real = { name: 'Rembrandt van Rijn', description: 'the painter', basis: 'REAL_LABELLED' as const, genericFigure: 'a painter in a dark smock', costume: 'a smock', features: 'a brush' };

/** Every case: a name and the text it builds for the default profile. */
export function goldenCases(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, g] of Object.entries(GOLDEN_GUIDES)) {
    out[`choreographySystemPrompt/${name}`] = choreographySystemPrompt(g);
    out[`lookSystemPrompt/${name}/anchored`] = lookSystemPrompt(g, true);
    out[`lookSystemPrompt/${name}/plain`] = lookSystemPrompt(g, false);
    out[`qaSystemPrompt/${name}`] = qaSystemPrompt(g);
    out[`castReviewSystemPrompt/${name}`] = castReviewSystemPrompt(g);
    for (const character of [true, false]) for (const set of [true, false]) out[`artDirectionSystemPrompt/${name}/${character ? 'c' : '-'}${set ? 's' : '-'}`] = artDirectionSystemPrompt(g, { character, set });
  }
  out['choreographyPrompt/plan'] = choreographyPrompt({ title: 'Golden', section: 'SC01', shots, words, subjects, cast, guide: GOLDEN_GUIDES.words!, plan, fixes: new Map([['SH001', ['spread them apart']]]) });
  out['choreographyPrompt/no-plan'] = choreographyPrompt({ title: 'Golden', section: 'SC01', shots, words, subjects, cast, guide: base });
  out['planBrief'] = planBrief(plan, cast);
  out['castBrief'] = castBrief(cast);
  out['artDirectionPrompt'] = artDirectionPrompt({ title: 'Golden', period: 'Haarlem, 1637', shots, words, subjects, cast });
  out['castReviewPrompt/anchored'] = castReviewPrompt({ period: 'Haarlem, 1637', items: [{ kind: 'character', key: 'pieter', bytes: new Uint8Array() }, { kind: 'set', key: 'tavern', bytes: new Uint8Array() }], anchored: true });
  out['castReviewPrompt/plain'] = castReviewPrompt({ period: 'Haarlem, 1637', items: [], anchored: false });
  out['lookPrompt'] = lookPrompt([{ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 3000, brief: 'Traders haggle (golden).' }, { id: 'x', shotKey: null, startMs: 3000, endMs: 4000, brief: '' }]);
  for (const kind of ['character', 'pose', 'prop', 'set'] as const) {
    out[`qaPrompt/${kind}/anchored`] = qaPrompt({ kind, description: 'a trader (golden)', period: 'Haarlem, 1637', anchored: true });
    out[`qaPrompt/${kind}/plain`] = qaPrompt({ kind, description: 'a trader (golden)', period: null, anchored: false });
  }
  for (const [name, style] of [
    ['pack', pack],
    ['anchored', anchored],
  ] as const) {
    const c = characterPrompt(style, thijs);
    out[`characterPrompt/${name}/prompt`] = c.prompt;
    out[`characterPrompt/${name}/negative`] = c.negativePrompt;
    const r = characterPrompt(style, real);
    out[`characterPrompt/${name}/real/prompt`] = r.prompt;
    out[`characterPrompt/${name}/real/negative`] = r.negativePrompt;
    const bare = characterPrompt(style, { name: 'Anna', description: 'a woman', basis: 'GENERIC' });
    out[`characterPrompt/${name}/bare/prompt`] = bare.prompt;
    const p = posePrompt(style, { basis: 'FICTION', costume: 'a green doublet at dusk', features: 'a red nose' }, 'pointing at a moonlit canal');
    out[`posePrompt/${name}/prompt`] = p.prompt;
    out[`posePrompt/${name}/negative`] = p.negativePrompt;
    const pr = posePrompt(style, { basis: 'REAL_LABELLED' }, 'shocked');
    out[`posePrompt/${name}/real/prompt`] = pr.prompt;
    out[`posePrompt/${name}/real/negative`] = pr.negativePrompt;
    const prop = propPrompt(style, 'a clay pipe glowing at night');
    out[`propPrompt/${name}/prompt`] = prop.prompt;
    out[`propPrompt/${name}/negative`] = prop.negativePrompt;
    const set = setPrompt(style, 'a still canal at night between brick houses, moonlit');
    out[`setPrompt/${name}/prompt`] = set.prompt;
    out[`setPrompt/${name}/negative`] = set.negativePrompt;
  }
  out['objectStyle/pack'] = objectStyle(pack.promptFragment);
  out['objectStyle/figures-only'] = objectStyle('giant heads, stick arms');
  out['withoutLighting'] = withoutLighting('a still canal at night, moonlit, under candlelight and dim lamplight');
  out['surfacesSystemPrompt'] = surfacesSystemPrompt();
  out['assembleSpec'] = JSON.stringify(
    assembleSpec({
      scenes: [
        { id: 'SH001', shotKey: 'SH001', startMs: 1000, endMs: 2600, template: 'motion', params: { kind: 'kinetic', text: 'Golden' } },
        { id: 'SH002', shotKey: 'SH002', startMs: 2600, endMs: 4200, template: 'motion', params: { kind: 'kinetic', text: 'Golden two' } },
      ],
      shots,
      words,
      title: { text: 'Golden', subtitle: 'A test' },
      width: 640,
      height: 360,
    }),
  );
  return out;
}
