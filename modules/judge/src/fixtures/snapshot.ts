import { readFileSync } from 'node:fs';

/** The default profile's prompts, output schemas and rubrics as the code built them before the profile was wired in (tests only). */
export interface DefaultProfileSnapshot {
  ideasSystemPrompt: string;
  ideasPrompt: string;
  ideasOutputSchema: unknown;
  packageSystemPrompt: string;
  packagePrompt: string;
  packageOutputSchema: unknown;
  judgeSystemPrompt: string;
  baseRubrics: unknown;
}

export const DEFAULT_PROFILE_SNAPSHOT: DefaultProfileSnapshot = JSON.parse(readFileSync(new URL('./default-profile.snapshot.json', import.meta.url), 'utf8')) as DefaultProfileSnapshot;
