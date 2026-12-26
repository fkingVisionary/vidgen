/**
 * What the paid steps on a story's own pages usually cost, in US dollars, as the button and its one question say it
 * before the tap (KI-974). A figure is a usual cost, not a limit: the limits are the job's own ceiling and the caps.
 *
 * The web app cannot import the Judge's module, whose budget holds its own estimates of the same steps, so the figures
 * the owner reads stand here and modules/judge/src/step-prices.test.ts fails when one of them is lower than the
 * Judge's: the owner is never told less than the studio itself reckons with.
 */
export const STEP_PRICES_USD = {
  STORY_MINING: { from: 2, to: 3 },
  STORY_ARCHITECTURE: { from: 1.5, to: 1.5 },
  SCRIPT: { from: 2, to: 2 },
  FACT_CHECK: { from: 0.5, to: 0.5 },
} as const;
export type PricedStep = keyof typeof STEP_PRICES_USD;
export const isPriced = (step: string): step is PricedStep => step in STEP_PRICES_USD;

const amount = (usd: number): string => (Number.isInteger(usd) ? String(usd) : usd.toFixed(2));

/** "about US$2 to 3", "about US$1.50". */
export function stepPrice(step: PricedStep): string {
  const { from, to } = STEP_PRICES_USD[step];
  return `about US$${amount(from)}${to > from ? ` to ${amount(to)}` : ''}`;
}

/** The one question before a step is started: "Run Story Mining? It costs about US$2 to 3, this step’s usual cost." */
export const stepAsk = (label: string, step: PricedStep): string =>
  `${label}? It costs ${stepPrice(step)}, this step’s usual cost.`;
