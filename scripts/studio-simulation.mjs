// node --experimental-strip-types scripts/studio-simulation.mjs [--json]
// Offline scenario replay. No accounts, database, credentials or providers.
import assert from 'node:assert/strict';
import { simulateStudio, simulationSizes, studioScenario, stressedStudioScenario } from '../packages/core/src/studio-simulation.ts';

if (process.argv.slice(2).some(arg => arg !== '--json')) throw new Error('Only --json is supported.');
const rows = [];
for (const customers of simulationSizes) {
  for (const [name, base] of [['baseline', studioScenario], ['stress', stressedStudioScenario]]) {
    const input = { ...base, customers, newCustomers: Math.round(customers * base.churnPercent / 100) };
    const result = simulateStudio(input);
    assert.equal(result.maxQueue >= customers, true);
    assert.equal(result.ignoredPayments, customers * input.duplicatePayments);
    assert.equal(result.duplicates, result.delivered * input.duplicateNotices);
    assert.equal(result.denied, result.delivered * input.foreignAttempts);
    assert.ok(result.busyHours <= result.availableHours);
    assert.ok(result.peakAuthorisedCents <= input.budgetCents);
    assert.equal(result.days.at(-1).cashCents, result.netCents - result.outstandingCents);
    rows.push({ name, input, result });
  }
}
if (process.argv.includes('--json')) console.log(JSON.stringify({ simulated: true, rows }));
else {
  console.log('Synthetic 30-day scenarios · USD cents · model checks only');
  console.table(rows.map(({ name, input, result: r }) => ({
    name, customers: input.customers, requested: r.demand, delivered: r.delivered,
    late: r.late, failed: r.failures, capacity: r.declined, budget: r.overBudget, pending: r.pending,
    generation: r.generationCents, net: r.netCents, cashGap: r.workingCapitalCents,
  })));
}
