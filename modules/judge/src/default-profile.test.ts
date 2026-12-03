import { HISTORY_ECONOMICS_PROFILE } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_PROFILE_SNAPSHOT as snapshot } from './fixtures/snapshot.ts';
import { IDEAS_SAMPLE, PACKAGE_SAMPLE } from './fixtures/default-profile-samples.ts';
import { IdeasOutput, ideasOutputFor, ideasPrompt, ideasSystemPrompt } from './ideas.ts';
import { PackageOutput, packagePrompt, packageSystemPrompt } from './packaging.ts';
import { judgeSystemPrompt } from './prompts.ts';

/**
 * History & Economics, and every project without a channel, is built from
 * the default profile: every prompt the studio parametrised by the profile
 * (the Ideas agent's, the Packager's, the Judge's) and every output schema
 * it asks for is byte for byte what the code built before profiles
 * (fixtures/default-profile.snapshot.json, captured from that code).
 */

const json = (schema: z.ZodType) => JSON.parse(JSON.stringify(z.toJSONSchema(schema))) as unknown;

describe('the default profile builds the prompts it built before profiles', () => {
  it('the Ideas agent: its instructions, its brief and the answer it asks for', () => {
    expect(ideasSystemPrompt()).toBe(snapshot.ideasSystemPrompt);
    expect(ideasSystemPrompt(HISTORY_ECONOMICS_PROFILE)).toBe(snapshot.ideasSystemPrompt);
    expect(ideasPrompt(IDEAS_SAMPLE)).toBe(snapshot.ideasPrompt);
    expect(ideasOutputFor(HISTORY_ECONOMICS_PROFILE.editorial.commissioning)).toBe(IdeasOutput);
    expect(json(IdeasOutput)).toEqual(snapshot.ideasOutputSchema);
  });

  it("the Packager: its instructions, its brief and the answer it asks for", () => {
    expect(packageSystemPrompt()).toBe(snapshot.packageSystemPrompt);
    expect(packageSystemPrompt(HISTORY_ECONOMICS_PROFILE)).toBe(snapshot.packageSystemPrompt);
    expect(packagePrompt(PACKAGE_SAMPLE)).toBe(snapshot.packagePrompt);
    expect(json(PackageOutput)).toEqual(snapshot.packageOutputSchema);
  });

  it("the Judge's instructions", () => {
    expect(judgeSystemPrompt()).toBe(snapshot.judgeSystemPrompt);
  });
});
