import { HEDGE_LINES } from '@docengine/script/testing';
import { sentences } from '@docengine/story/shared';
import { describe, expect, it } from 'vitest';
import { spokenMarking, type SpokenNeed } from './spoken.ts';

/**
 * KI-997: a line whose doubt the script's checks accept is a line the storyboard accepts, on a channel that draws no
 * label and lets the words say it (spoken.ts). The same honest lines and the same lies as the script's test holds.
 */

/** What a picture of such a claim needs to be heard, and the word that says a sentence tells the claim. */
const HEARD: Record<string, { need: SpokenNeed; claim: RegExp }> = {
  UNVERIFIED: { need: 'legend', claim: /stove/ },
  MYTH: { need: 'legend', claim: /rose/ },
  DISPUTED: { need: 'versions', claim: /50,000/ },
  PROBABLE: { need: 'uncertain', claim: /alarm/ },
};

/** The sentences that tell those claims in other words. */
const PARAPHRASE = /canvas|tipster|siren|flowers/;

describe('words of doubt over a picture of a claim that is not established', () => {
  for (const h of HEDGE_LINES) {
    const { need, claim } = HEARD[h.verdict]!;
    it.each(h.honest)(`${h.verdict}, honest: %s`, (line) => {
      expect(spokenMarking(line, need)).not.toBeNull();
      expect(spokenMarking(line.replace(/'/g, '’'), need)).not.toBeNull();
    });
    // Over a shot only its own sentence is heard: the one that tells the claim has no doubt in it.
    it.each(h.lies)(`${h.verdict}, a lie: %s`, (line) => {
      const told = sentences(line).filter((s) => claim.test(s));
      expect(told).toHaveLength(1);
      expect(spokenMarking(told[0]!, need)).toBeNull();
    });
    it.each(h.paraphrased)(`${h.verdict}, a lie in other words: %s`, (line) => {
      const told = sentences(line).filter((s) => PARAPHRASE.test(s));
      expect(told).toHaveLength(1);
      expect(spokenMarking(told[0]!, need)).toBeNull();
    });
  }
});
