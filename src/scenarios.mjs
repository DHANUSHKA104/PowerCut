import { WORKFLOW_BOUNDARIES } from '../target-app/processor.mjs';

const BASE_VARIANTS = ['crash-only', 'crash-and-retry'];
const SAMPLE_QUANTITIES = [1, 2, 3];

/**
 * Generates one cycle of real mid-transaction fault-injection scenarios.
 * @param {number} cycleNumber
 * @returns {Array<{ id: string, title: string, faultPoint: string, variant: string, qty: number }>}
 */
export function buildScenarioCycle(cycleNumber) {
  const cycle = Math.max(1, cycleNumber);
  const scenarios = [];
  const injectableBoundaries = WORKFLOW_BOUNDARIES.filter((b) => b !== 'release_lock');

  for (const faultPoint of injectableBoundaries) {
    for (const variant of BASE_VARIANTS) {
      const qty = SAMPLE_QUANTITIES[(cycle + scenarios.length) % SAMPLE_QUANTITIES.length];
      scenarios.push({
        id: `c${cycle}-${faultPoint}-${variant}`,
        title: `Cycle ${cycle}: SIGKILL after ${faultPoint} (${variant}, qty=${qty})`,
        faultPoint,
        variant,
        qty
      });
    }
  }

  return scenarios;
}

/**
 * Generates an ordered list of real mid-transaction fault-injection scenarios.
 * @param {{ cycles?: number }} [options]
 * @returns {Array<{ id: string, title: string, faultPoint: string, variant: string, qty: number }>}
 */
export function buildScenarioMatrix(options = {}) {
  const cycles = Math.max(1, options.cycles ?? 1);
  const scenarios = [];
  for (let cycle = 1; cycle <= cycles; cycle += 1) {
    scenarios.push(...buildScenarioCycle(cycle));
  }
  return scenarios;
}
