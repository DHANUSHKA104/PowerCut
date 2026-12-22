import fs from 'node:fs';
import path from 'node:path';
import { redactSensitive, resolveWithinWorkspace } from './safety.mjs';

/**
 * Formats a Date into HH:MM:SS local time for compact night-shift logs.
 * @param {Date} date
 * @returns {string}
 */
export function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Appends sanitized, timestamped agent events to runs/night-shift.log.
 */
export class NightShiftLogger {
  #logPath;

  /**
   * @param {string} rootDir
   * @param {string} [relativeLogPath='runs/night-shift.log']
   */
  constructor(rootDir, relativeLogPath = 'runs/night-shift.log') {
    this.#logPath = resolveWithinWorkspace(rootDir, relativeLogPath);
    fs.mkdirSync(path.dirname(this.#logPath), { recursive: true });
  }

  get logPath() {
    return this.#logPath;
  }

  /**
   * Writes one sanitized line to the log file and mirrors it to stdout.
   * @param {string} agent
   * @param {string} message
   * @param {{ silent?: boolean }} [options]
   */
  log(agent, message, options = {}) {
    const cleanAgent = redactSensitive(agent).replaceAll(/\s+/g, '-');
    const cleanMessage = redactSensitive(message).replaceAll(/[\r\n]+/g, ' ');
    const line = `${formatTimestamp()} ${cleanAgent} | ${cleanMessage}`;
    fs.appendFileSync(this.#logPath, `${line}\n`, 'utf8');
    if (!options.silent) {
      console.log(line);
    }
    return line;
  }
}
