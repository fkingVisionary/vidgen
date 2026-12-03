import { VISUAL_PROFILE_PRESETS } from '@docengine/core';
import { beatsSystemPrompt, repairSystemPrompt, shotsSystemPrompt } from '../prompts.ts';

/**
 * The History & Economics golden cases of the storyboard's system prompts:
 * each preset's look, for the default channel profile. Their outputs were
 * written to history-economics.json from the code as it was before the
 * channel profile reached these prompts (Stage 2B); the test that recomputes
 * them proves the History & Economics channel, and every project in no
 * channel, still gets byte-identical prompts. Never regenerate the JSON to
 * make that test pass.
 */
const PRESETS = ['cinematic-history', 'corporate-investigative', 'dark-true-crime', 'clean-business-explainer', 'retro-documentary'].map((key) => VISUAL_PROFILE_PRESETS.find((p) => p.key === key)!);

export function goldenCases(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of PRESETS) {
    out[`beatsSystemPrompt/${p.key}`] = beatsSystemPrompt(p.config);
    out[`shotsSystemPrompt/${p.key}`] = shotsSystemPrompt(p.config);
    out[`repairSystemPrompt/${p.key}`] = repairSystemPrompt(p.config);
  }
  const noted = { ...PRESETS[0]!.config, notes: 'Golden notes (test).', lenses: [], colour: { treatment: '', palette: [] }, lighting: '' };
  out['beatsSystemPrompt/noted'] = beatsSystemPrompt(noted);
  out['shotsSystemPrompt/noted'] = shotsSystemPrompt(noted);
  out['repairSystemPrompt/noted'] = repairSystemPrompt(noted);
  return out;
}
