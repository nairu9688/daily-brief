import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SOURCES_PATH } from '../../lib/sources-mode';
import { runCli } from '../run-cli';

describe('brief:newsletters et le mode des sources', () => {
  it('mode abonnés : étape sautée, code 0, rien n’est écrit même si des messages sont enregistrés', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nl-mode-'));
    const sources = join(dir, 'sources.json');
    writeFileSync(sources, JSON.stringify({ ...JSON.parse(readFileSync(SOURCES_PATH, 'utf8')), mode: 'abonnes' }));
    const out = join(dir, 'out');
    mkdirSync(join(out, '2026-11-06', 'newsletters', 'gmail'), { recursive: true });
    writeFileSync(join(out, '2026-11-06', 'newsletters', 'gmail', 'x.json'), '{}');
    const r = runCli('pipeline/newsletters/cli.ts', ['--date', '2026-11-06', '--out', out, '--sources', sources]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('mode abonnés, étape sautée');
    expect(readdirSync(join(out, '2026-11-06'))).toEqual(['newsletters']);
    expect(readdirSync(join(out, '2026-11-06', 'newsletters'))).toEqual(['gmail']);
  });
});
