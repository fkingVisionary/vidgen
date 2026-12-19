import type { BillingOrderKind, OrderCreative, StudioKit } from '@docengine/core';
import { orderDirection, type Treatment } from './studio-treatment.ts';
import { directionIssue } from './studio-memory-model.ts';

export const defaultKit: StudioKit = { name: '', audience: '', tone: '', look: 'editorial', voice: 'studio', color: '#087867' };
export const looks = {
  editorial: { label: 'Editorial', detail: 'Bold shapes and crisp edges' },
  paper: { label: 'Cut paper', detail: 'Layers and warm textures' },
  cinematic: { label: 'Cinematic', detail: 'Deep shadows and contrast' },
};
export const voices = {
  studio: { label: 'Studio', detail: 'Clear and measured', rate: 0.98, pitch: 1 },
  warm: { label: 'Warm', detail: 'Relaxed and intimate', rate: 0.88, pitch: 0.9 },
  bright: { label: 'Bright', detail: 'Lively and expressive', rate: 1.12, pitch: 1.12 },
};
export const scriptLimit = (kind: BillingOrderKind) => kind === 'SAMPLE' ? 700 : 5000;
export const validColor = (color: string) => /^#[0-9a-f]{6}$/i.test(color);

export type Draft = OrderCreative & {
  treatment?: Treatment; kind: BillingOrderKind; brief: string; standard: boolean; minutes: string; style: string;
};

export function cleanKit(kit: StudioKit): StudioKit {
  return { name: kit.name.trim(), tone: kit.tone.trim(), audience: kit.audience.trim(), look: kit.look, voice: kit.voice, color: kit.color.toUpperCase() };
}

export function kitError(kit: StudioKit) {
  if (!validColor(kit.color)) return 'Use a six-digit hex colour such as #087867.';
  if (kit.name.length > 80 || kit.audience.length > 200 || kit.tone.length > 120) return 'Shorten your brand name, audience or tone.';
  return '';
}

export function stepError(step: number, draft: Draft) {
  if (step === 0) {
    if (!draft.brief.trim()) return 'Tell us what the video should cover.';
    if (draft.brief.length > 5000) return 'Keep your video brief within 5,000 characters.';
    if (!draft.standard && draft.kind === 'EPISODE' && (!/^\d+$/.test(draft.minutes) || +draft.minutes < 1 || +draft.minutes > 120)) {
      return 'Choose a whole number of minutes between 1 and 120.';
    }
  }
  if (step === 1) {
    if (!draft.standard && draft.style.length > 500) return 'Keep your custom direction within 500 characters.';
    const issue = kitError(draft.kit) || (draft.direction ? directionIssue(draft.direction) : '');
    if (issue) return issue;
    const direction = orderDirection(draft);
    const length = direction?.visuals.length ?? 0;
    if (direction && direction.narration.length > 300) return 'Shorten your narration preferences by ' + (direction.narration.length - 300) + ' characters to leave room for the soundtrack.';
    if (length > 500) return 'Shorten your visual preferences or opening by ' + (length - 500) + ' characters to fit the 500-character limit.';
  }
  if (step === 2 && draft.script.length > scriptLimit(draft.kind)) return 'Shorten the script to ' + scriptLimit(draft.kind).toLocaleString('en-US') + ' characters before continuing.';
  return '';
}

/** Never include client-side prices, credits, approval or automation settings in a quote request. */
export function quotePayload(draft: Draft) {
  const kit = cleanKit(draft.kit);
  const direction = orderDirection(draft);
  const shared = { kind: draft.kind, brief: draft.brief.trim(), creative: {
    kit, script: draft.script.trim(), ...(direction && { direction }),
  } };
  if (draft.standard) return { ...shared, standard: true };
  const style = draft.style.trim() || [looks[kit.look].label, voices[kit.voice].label + ' narration', kit.tone].filter(Boolean).join(' · ');
  return { ...shared, style, targetSeconds: draft.kind === 'SAMPLE' ? 30 : Number(draft.minutes) * 60 };
}

const excerpt = (text: string, max: number) => {
  const words = text.trim().replace(/\s+/g, ' ');
  return words.length > max ? words.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : words;
};

/** Deterministic writing prompts. No claim to research a topic or invent facts. */
export function topicIdeas(brief: string) {
  const subject = excerpt(brief, 95).replace(/[.?!]+$/, '');
  if (!subject) return [
    'Why do city streets stay warm long after sunset?',
    'Follow a letter on the first overnight mail train.',
    'How did sailors find their way before GPS?',
  ];
  return [
    'What do people often misunderstand about “' + subject + '”? Explain it through one surprising example.',
    'Tell the story behind “' + subject + '” through one person’s choices and their consequences.',
    'Explore “' + subject + '” by comparing what it looked like a generation ago with what people see today.',
  ];
}

export function outline(draft: Draft) {
  const subject = excerpt(draft.brief, 150);
  const audience = excerpt(draft.kit.audience, 82) || 'the viewer';
  const opening = 'Start with a concrete image that raises the central question. ' + subject;
  const turn = 'Follow one person or example. Show what changed and explain the cause in plain language.';
  const ending = 'Return to the opening image. Give ' + audience + ' one clear reason it matters today.';
  if (draft.kind === 'SAMPLE') return ['0–9s   ' + opening, '10–19s   ' + turn, '20–29s   ' + ending].join('\n\n');
  return [
    'Opening\n' + opening,
    'Context\nGive ' + audience + ' the background needed to understand what happened next.',
    'Turning point\n' + turn,
    'Evidence\nCompare the strongest explanation with an alternative. Name the sources and where they disagree.',
    'Closing\n' + ending,
  ].join('\n\n');
}

type LocalSession = { prompt(input: string, options: { signal: AbortSignal }): Promise<string>; destroy(): void };
export type LocalModel = {
  availability(): Promise<string>;
  create(options: { signal: AbortSignal }): Promise<LocalSession>;
};
export const browserModel = () => (globalThis as typeof globalThis & { LanguageModel?: LocalModel }).LanguageModel;

/** Called on a deliberate click only. Never request a model download or send the brief to a fallback service. */
export async function writeLocally(model: LocalModel | undefined, task: 'topic' | 'script', draft: Draft, signal: AbortSignal) {
  if (!model || await model.availability() !== 'available') throw new Error('No on-device writing model is ready.');
  signal.throwIfAborted();
  const session = await model.create({ signal });
  try {
    const limit = task === 'topic' ? 500 : scriptLimit(draft.kind);
    const prompt = task === 'topic'
      ? 'Suggest one specific documentary idea as a short brief. Include a compelling question, a setting, and a point of view.'
      : 'Write a concise documentary narration draft. ' + (draft.kind === 'SAMPLE'
        ? 'Make three short beats of around 20 words each, covering 0–9s, 10–19s and 20–29s.'
        : 'Use short paragraphs with a strong opening scene, a turning point and a clear conclusion.');
    const instructions = [prompt, 'Return only the draft. Flag facts to verify. Use at most ' + limit + ' characters.',
      'Audience: ' + draft.kit.audience, 'Tone: ' + draft.kit.tone, 'Topic: ' + (draft.brief.trim() || 'an everyday mystery')];
    const text = (await session.prompt(instructions.join('\n'), { signal })).trim();
    signal.throwIfAborted();
    if (!text) throw new Error('The device did not generate a draft.');
    return text;
  } finally {
    session.destroy();
  }
}
