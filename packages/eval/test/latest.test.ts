import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LATEST_EVALUATIONS } from '../src/latest';

const REPORTS = path.resolve(import.meta.dirname, '../reports');

describe('LATEST_EVALUATIONS', () => {
  it('names reports that exist, and every value is written in its report', () => {
    for (const evaluation of LATEST_EVALUATIONS) {
      const text = readFileSync(path.join(REPORTS, evaluation.report), 'utf8');
      for (const { value } of evaluation.measures) {
        expect(text, `${evaluation.report}: ${value}`).toContain(value);
      }
    }
  });

  it('dates each run as its report’s name does', () => {
    for (const evaluation of LATEST_EVALUATIONS) {
      expect(evaluation.date).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(evaluation.report).toContain(evaluation.date);
    }
  });

  it('gives each a unique id, and the newest report of each kind', () => {
    const ids = LATEST_EVALUATIONS.map((evaluation) => evaluation.id);
    expect(new Set(ids).size).toBe(ids.length);
    // A report written after the one named, of the same kind, means this list is behind.
    const reports = readdirSync(REPORTS).filter((name) => name.endsWith('.md'));
    for (const evaluation of LATEST_EVALUATIONS) {
      const kind = evaluation.report.replace(/-\d{4}-\d{2}-\d{2}\.md$/u, '');
      const newer = reports.filter(
        (name) => name.replace(/-\d{4}-\d{2}-\d{2}\.md$/u, '') === kind && name > evaluation.report,
      );
      expect(newer, evaluation.report).toEqual([]);
    }
  });
});
