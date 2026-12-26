import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isReadableFeedDomain, loadFeeds } from '../../collect/rss';
import { loadSourcesConfig, SOURCES_PATH, sourcesMode } from '../../lib/sources-mode';
import { canReadFull, loadWhitelist } from '../../lib/whitelist';
import { runCli } from '../run-cli';
import { repoPath, WHITELIST_PATH } from '../helpers';

function file(patch: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'sources-'));
  const path = join(dir, 'sources.json');
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(SOURCES_PATH, 'utf8')), ...patch }));
  return path;
}

describe('mode des sources (pipeline/config/sources.json)', () => {
  it('le dépôt livre le mode « classique » (comportement d’avant), à basculer par Naïm après son essai', () => {
    expect(loadSourcesConfig().mode).toBe('classique');
    expect(sourcesMode()).toMatchObject({ mode: 'classique' });
  });

  it('flux RSS de secours : 8 à 16, tous dans feeds.json, sur un domaine lisible (full ou feed), dans les trois langues, France 24 compris', () => {
    const backup = loadSourcesConfig().abonnes.rssBackup;
    expect(backup.length).toBeGreaterThanOrEqual(8);
    expect(backup.length).toBeLessThanOrEqual(16);
    const feeds = loadFeeds(repoPath('pipeline/config/feeds.json'));
    const wl = loadWhitelist(WHITELIST_PATH);
    const langs = new Set<string>();
    for (const url of backup) {
      const f = feeds.find((x) => x.url === url);
      expect(f, url).toBeDefined();
      langs.add(f!.lang);
      expect(isReadableFeedDomain(wl, url), url).toBe(true);
    }
    expect([...langs].sort()).toEqual(['en', 'es', 'fr']);
    expect(backup.some((u) => u.includes('france24.com'))).toBe(true);
  });

  it('flux de secours EN et ES assez fournis en textes intégraux (répétition abonnés du 27/12/2026)', () => {
    const backup = loadSourcesConfig().abonnes.rssBackup;
    const feeds = loadFeeds(repoPath('pipeline/config/feeds.json'));
    const wl = loadWhitelist(WHITELIST_PATH);
    const fullFor = (lang: string) => backup.filter((u) => feeds.find((f) => f.url === u)?.lang === lang && canReadFull(wl, u));
    // Le flux Guardian « world » répondait 403 ; Al Jazeera, CBS News et Euronews EN le remplacent.
    expect(backup).not.toContain('https://www.theguardian.com/world/rss');
    expect(backup).toEqual(expect.arrayContaining(['https://www.aljazeera.com/xml/rss/all.xml', 'https://www.cbsnews.com/latest/rss/main', 'https://www.euronews.com/rss']));
    // Europa Press ne donne que des titres et elDiario.es est surtout payant : El Confidencial et Newtral en plus.
    expect(backup).toEqual(expect.arrayContaining(['https://rss.elconfidencial.com/espana/', 'https://www.newtral.es/feed/']));
    expect(fullFor('en').length).toBeGreaterThanOrEqual(5);
    expect(fullFor('es').length).toBeGreaterThanOrEqual(6);
  });

  it('refuse un mode inconnu, un flux de secours en double ou en http ; illisible = classique, avec la raison', () => {
    for (const patch of [{ mode: 'abonne' }, { abonnes: { rssBackup: ['https://a.fr/rss', 'https://a.fr/rss'] } }, { abonnes: { rssBackup: ['http://a.fr/rss'] } }]) {
      expect(() => loadSourcesConfig(file(patch)), JSON.stringify(patch)).toThrow();
      const s = sourcesMode(file(patch));
      expect(s.mode).toBe('classique');
      expect(s.error).toBeTruthy();
    }
    expect(sourcesMode(join(tmpdir(), 'absent-sources.json'))).toMatchObject({ mode: 'classique' });
    expect(sourcesMode(file({ mode: 'abonnes' }))).toMatchObject({ mode: 'abonnes' });
  });

  it('brief:sources --status : une première ligne lisible par la routine, code 0', () => {
    const repo = runCli('pipeline/run/sources-cli.ts', ['--status']);
    expect(repo.status).toBe(0);
    expect(repo.stdout.split('\n')[0]).toBe('mode des sources : classique');
    const ab = runCli('pipeline/run/sources-cli.ts', ['--status', '--config', file({ mode: 'abonnes' })]);
    expect(ab.status).toBe(0);
    expect(ab.stdout.split('\n')[0]).toBe('mode des sources : abonnés');
    expect(ab.stdout).toMatch(/Exa, Webz, Google News, GDELT et TheNewsAPI : coupés/);
    expect(ab.stdout).toMatch(/newsletters Gmail : sautées/);
    const bad = runCli('pipeline/run/sources-cli.ts', ['--status', '--config', file({ mode: 'x' })]);
    expect(bad.status).toBe(0);
    expect(bad.stdout.split('\n')[0]).toBe('mode des sources : classique');
    expect(bad.stderr).toMatch(/sources\.json illisible/);
  });
});
