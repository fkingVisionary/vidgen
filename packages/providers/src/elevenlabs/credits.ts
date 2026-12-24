/**
 * Whether a refusal from ElevenLabs is for want of credits (KI-913, KI-915). The provider says "quota exceeded" with a
 * 401 and sometimes a 429, so it is told by its words, and then carried as status 402 (outOfCredit). The words alone
 * are not trusted where the status says the fault is elsewhere: a server error (the "credit service" being down, or
 * "insufficient capacity", is the provider's trouble and is tried again), a voice or model that is not there (404),
 * and a body the provider would not read (422: its message can quote the text that was sent, and a narration may well
 * say "credit"). Read as "out of credits", any of these stopped a run and told the owner to add credits they had.
 */
export function saysOutOfCredits(status: number, detail: string, words: RegExp): boolean {
  if (status === 402) return true;
  if (status >= 500 || status === 404 || status === 422) return false;
  return words.test(detail);
}
