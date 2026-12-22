import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveWithinWorkspace } from './safety.mjs';

/**
 * Builds a normalized scenario tracking record for checkpoint state.
 * @param {object} scenario
 * @param {number} index
 * @returns {object}
 */
export function createScenarioEntry(scenario, index) {
  return {
    index,
    id: scenario.id,
    title: scenario.title,
    faultPoint: scenario.faultPoint,
    variant: scenario.variant,
    qty: scenario.qty ?? 1,
    status: 'pending',
    attempts: 0,
    crashDetected: false,
    invariantsBroken: [],
    repairStatus: 'pending',
    filesChanged: [],
    regressionTestStatus: 'pending',
    sonarStatus: 'pending',
    notes: []
  };
}

/**
 * Manages atomic, Pull-the-Plug resilient run checkpoints on disk.
 */
export class CheckpointStore {
  #filePath;

  /**
   * @param {string} rootDir
   * @param {string} [relativePath='state/checkpoint.json']
   */
  constructor(rootDir, relativePath = 'state/checkpoint.json') {
    this.#filePath = resolveWithinWorkspace(rootDir, relativePath);
    fs.mkdirSync(path.dirname(this.#filePath), { recursive: true });
  }

  get filePath() {
    return this.#filePath;
  }

  /**
   * Returns true if a checkpoint file currently exists.
   * @returns {boolean}
   */
  exists() {
    return fs.existsSync(this.#filePath);
  }

  /**
   * Loads the checkpoint JSON from disk, or returns null if absent.
   * @returns {object | null}
   */
  load() {
    if (!this.exists()) {
      return null;
    }
    const raw = fs.readFileSync(this.#filePath, 'utf8');
    return JSON.parse(raw);
  }

  /**
   * Atomically writes the checkpoint using a temp file and rename so a mid-write
   * power cut never leaves a truncated JSON file.
   * @param {object} state
   */
  save(state) {
    const nextState = {
      ...state,
      lastUpdatedAt: new Date().toISOString()
    };
    const tmpPath = `${this.#filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(nextState, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.#filePath);
    return nextState;
  }

  /**
   * Creates a fresh run state from an ordered list of scenarios.
   * @param {{ mode: string, targetHours: number, scenarios: Array<object> }} config
   * @returns {object}
   */
  createRun(config) {
    const runState = {
      runId: `pc-${new Date().toISOString().replaceAll(/[:.]/g, '-')}`,
      mode: config.mode,
      targetHours: config.targetHours,
      startedAt: new Date().toISOString(),
      status: 'running',
      faultMapSummary: null,
      cyclesGenerated: Math.max(1, Math.ceil(config.scenarios.length / 10)),
      currentIndex: 0,
      currentStep: 'init',
      resumptions: 0,
      scenarios: config.scenarios.map((scenario, idx) => createScenarioEntry(scenario, idx)),
      totals: {
        executed: 0,
        crashesInjected: 0,
        inconsistenciesFound: 0,
        repairsAttempted: 0,
        repairsSucceeded: 0,
        repairsVerified: 0,
        hardenedVerified: 0
      }
    };
    return this.save(runState);
  }
}
