import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ownerFixes } from '../../modules/judge/src/episodes/steps/first-story.ts';
import { ALL_MOCK, createProviders, type ObjectGenerationRequest } from '../../packages/providers/src/index.ts';
import { FIX_READ, FIX_THIS, RehearsalMemory } from './faults.ts';
import { ScriptedAI } from './scripted-ai.ts';

let dir: string;
let memory: RehearsalMemory;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'scripted-ai-'));
  memory = new RehearsalMemory(dir);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** The note as a staging is told it: in the lines the Director makes of it, joined as the prompt joins them. */
const told = (note: string) => `RE-STAGING: FIX:\n- SH001: ${ownerFixes(note)['*']!.join('; ')}\n`;
const FIRST_HALF = FIX_THIS.slice(0, FIX_THIS.indexOf(' In the market'));

it.each([
  ['the staging of story 1 with the whole note', 'animation.choreograph', told(FIX_THIS), 1],
  ['a staging that got only its beginning', 'animation.choreograph', told(FIRST_HALF), 0],
  ['a staging that got only its end', 'animation.choreograph', told(FIX_THIS.slice(-200)), 0],
  // The storyboards of stories 2 to 4 carry the note too, and so may any later look at the picture.
  ['a call that stages nothing', 'qa.episode.frames', told(FIX_THIS), 0],
])('counts who read the whole of "Fix this": %s', async (_, task, prompt, read) => {
  const ai = new ScriptedAI(createProviders(ALL_MOCK).ai, memory);
  const schema = { parse: (x: unknown) => x };
  await ai.generateObject({ task, messages: [{ role: 'user', content: prompt }], schema } as unknown as
    ObjectGenerationRequest<unknown>);
  expect(memory.count(FIX_READ)).toBe(read);
});
