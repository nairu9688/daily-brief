import { countriesOutOfFrame, countryCodeProblem, placesInFrame } from '@daily-brief/maps';
import {
  parseEdition,
  RUBRIC_LABELS,
  type Edition,
  type OpenThread,
  type Section,
  type SourceRef,
  type Story,
} from '@daily-brief/schema';
import { tryNormalizeUrl } from '../lib/url';
import { canReadFull, lookupDomain, outletOf, type Whitelist } from '../lib/whitelist';
import { checkDivergence } from './divergences';
import { diversitySummary, displayOutlet, MAX_OUTLET_SHARE, outletShares, storyOutletCount, type DiversitySummary } from './diversity';
import type { Issue, Rule } from './issues';
import { checkStat } from './numbers';
import { checkPerimeter } from './perimeter';
import { isKnownPrepaSubject } from './prepa';
import { checkQuote } from './quotes';
import type { SourceTexts } from './sources';
import { resolveThread } from './threads';
import { arcProblem, DEFAULT_PHOTO_QUERY, photoQueryPlaceWarning, photoQueryProblem } from './visuals';
import { vocabWarnings } from './vocab';
import { AUDIO_WORDS, capStories, MAX_STORIES, wordCount } from './volume';

export type VerifyContext = {
  texts: SourceTexts;
  whitelist: Whitelist;
  prepaSubjects: Map<string, string>;
  openThreads: OpenThread[];
};

/** `diversity` : bilan R3 de l'édition corrigée (absent si le schéma est invalide). */
export type VerifyResult = { edition: Edition | null; issues: Issue[]; diversity?: DiversitySummary };

const sameUrl = (a: string, b: string) => {
  const na = tryNormalizeUrl(a);
  const nb = tryNormalizeUrl(b);
  return na !== null && nb !== null && na === nb;
};

/**
 * Copie de l'entrée sans les photos écrites par la rédaction (`visual.photo`, ou l'ancien `visual.pexels`),
 * et les id des sujets touchés. Retirées avant l'analyse : une photo hors des hôtes Wikimedia rendrait
 * sinon l'édition entière invalide. Seul `brief:render` renseigne une photo (leçon SSRF du lot 2).
 */
function withoutEditorPhotos(input: unknown): { input: unknown; ids: string[] } {
  const ids: string[] = [];
  const sections = (input as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(sections)) return { input, ids };
  const copy = structuredClone(input) as { sections: unknown[] };
  for (const section of copy.sections) {
    const stories = (section as { stories?: unknown } | null)?.stories;
    if (!Array.isArray(stories)) continue;
    for (const story of stories) {
      const v = (story as { visual?: unknown } | null)?.visual as Record<string, unknown> | undefined;
      // Quel que soit le type : un `photo` sur une carte rendrait sinon l'édition entière invalide.
      if (!v || typeof v !== 'object' || !('photo' in v || 'pexels' in v)) continue;
      delete v.photo;
      delete v.pexels;
      ids.push(String((story as { id?: unknown }).id ?? '?'));
    }
  }
  return { input: copy, ids };
}

/**
 * Contrôle une édition et renvoie une copie corrigée qui respecte R1–R13.
 * Ne bloque jamais l'édition : seul un schéma invalide renvoie `edition: null`.
 */
export function verifyEdition(input: unknown, ctx: VerifyContext): VerifyResult {
  const stripped = withoutEditorPhotos(input);
  const parsed = parseEdition(stripped.input);
  if (!parsed.success) {
    return { edition: null, issues: parsed.errors.map((message) => ({ rule: 'SCHEMA', level: 'error', message })) };
  }
  const ed = structuredClone(parsed.data);
  const issues: Issue[] = [];
  const fix = (rule: Rule, message: string, storyId?: string) =>
    issues.push({ rule, level: 'fixed', lang: ed.lang, storyId, message });
  const warn = (rule: Rule, message: string, storyId?: string) =>
    issues.push({ rule, level: 'warning', lang: ed.lang, storyId, message });
  for (const id of stripped.ids) fix('R11', 'photo fournie par la rédaction retirée : seul le rendu choisit la photo Wikimedia Commons', id);

  const people = ed.sections.flatMap((s) => s.stories.flatMap((st) => (st.quote ? [st.quote.speaker] : [])));

  const keepSource = (src: SourceRef, storyId?: string): boolean => {
    const p = checkPerimeter(ed.lang, src, ctx.whitelist, { isSubscriberUrl: (u) => ctx.texts.isSubscriberUrl(u) });
    if (p) {
      fix('R2', `source retirée : ${p.remove}`, storyId);
      return false;
    }
    return true;
  };

  /**
   * R1, provenance : une source n'est crédible que si son URL vient de `raw.json` (même normalisation que la
   * collecte), d'une fiche abonnée du jour ou d'un lien de newsletter compté par inNewsletter. Le statut du
   * domaine seul ne suffit pas : une URL inventée sur un domaine `full` garderait sinon `readFull: true`.
   * Sinon, sur un domaine de la liste blanche, un article collecté du même média et de même titre remplace
   * le lien, en « titre + lien » (corrigé) ; à défaut, la source est retirée et c'est une erreur (code 2).
   */
  const provenance = (src: SourceRef, storyId?: string): SourceRef | null => {
    const t = ctx.texts;
    if (t.inCollect(src.url) || t.isSubscriberUrl(src.url) || t.inNewsletter(src.url)) return src;
    if (lookupDomain(ctx.whitelist, src.url)) {
      const key = outletOf(ctx.whitelist, src.url).key;
      const match = t.collectedWithTitle(src.title).find((u) => outletOf(ctx.whitelist, u).key === key);
      if (match) {
        fix('R1', `${src.outlet} : URL absente de la collecte (${src.url}), remplacée par celle de l’article collecté de même titre, en « titre + lien »`, storyId);
        return { ...src, url: match, readFull: false };
      }
    }
    issues.push({
      rule: 'R1',
      level: 'error',
      lang: ed.lang,
      storyId,
      message: `${src.outlet} : URL absente de raw.json, des fiches abonnées et des newsletters du jour, source retirée (ne jamais inventer d’URL) : ${src.url}`,
    });
    return null;
  };

  /** R2, provenance (R1), puis lecture intégrale (R1) ; null : source retirée. */
  const checkSource = (src: SourceRef, storyId?: string): SourceRef | null => {
    if (!keepSource(src, storyId)) return null;
    const known = provenance(src, storyId);
    return known && enforceReadFull(known, storyId);
  };

  const enforceReadFull = (input: SourceRef, storyId?: string): SourceRef => {
    // Un seul nom par média (liste blanche) : « eldiario.es » et « elDiario.es » s'affichent pareil (R3).
    const src = { ...input, outlet: displayOutlet(ctx.whitelist, input.outlet, input.url) };
    // Lu en entier : domaine `full`, lien d'une newsletter du jour, ou article abonné complet du jour (même sur un domaine `meta`).
    if (src.readFull && !canReadFull(ctx.whitelist, src.url) && !ctx.texts.inNewsletter(src.url) && !ctx.texts.inSubscriberArticle(src.url)) {
      fix('R1', `${src.outlet} : domaine hors liste blanche, passé en « titre + lien »`, storyId);
      return { ...src, readFull: false };
    }
    return src;
  };

  /** Renvoie le sujet corrigé, ou une brève s'il est rétrogradé, ou null s'il est retiré. */
  const verifyStory = (input: Story, section: Section): Story | SourceRef | null => {
    const story = structuredClone(input);
    const id = story.id;

    story.sources = story.sources.flatMap((s) => checkSource(s, id) ?? []);
    if (story.sources.length === 0) {
      fix('R2', 'sujet retiré : plus aucune source dans le périmètre et dans la collecte du jour', id);
      return null;
    }
    if (!story.sources.some((s) => s.readFull)) {
      fix('R4', 'aucune source lue en entier : sujet rétrogradé en brève', id);
      return { ...story.sources[0], readFull: false };
    }

    if (story.quote) {
      const q = story.quote;
      const src = story.sources.find((s) => sameUrl(s.url, q.sourceUrl));
      const verdict = checkQuote(q, ctx.texts.textFor(q.sourceUrl));
      if (!src) {
        fix('R5', 'citation retirée : sa source n’est pas dans les sources du sujet', id);
        story.quote = null;
      } else if (!src.readFull) {
        fix('R5', 'citation retirée : sa source n’est pas lue en entier', id);
        story.quote = null;
      } else if (!verdict.ok) {
        fix('R5', `citation retirée : ${verdict.reason}`, id);
        story.quote = null;
      } else if (src.lang !== ed.lang && !q.translation) {
        fix('R5', `citation retirée : en « ${src.lang} » sans traduction`, id);
        story.quote = null;
      } else if (src.lang === ed.lang && q.translation) {
        warn('R5', 'traduction fournie pour une citation déjà dans la langue de l’édition', id);
      }
    }

    if (story.stats.length) {
      const failures = story.stats
        .map((s) => ({
          s,
          r: story.sources.some((x) => x.readFull && sameUrl(x.url, s.sourceUrl))
            ? checkStat(s, ctx.texts.textFor(s.sourceUrl))
            : { ok: false as const, reason: 'source du chiffre absente ou non lue en entier' },
        }))
        .filter((x) => !x.r.ok);
      if (failures.length) {
        const reasons = [...new Set(failures.map((f) => (f.r.ok ? '' : f.r.reason)))].join(' ; ');
        fix('R6', `grille de chiffres retirée : ${reasons}`, id);
        story.stats = [];
      }
    }

    story.divergences = story.divergences.filter((d) => {
      const r = checkDivergence(d);
      if (!r.ok) fix('R7', `divergence « ${d.metric} » retirée : ${r.reason}`, id);
      return r.ok;
    });

    if (story.prepa && !isKnownPrepaSubject(story.prepa.subject, ctx.prepaSubjects)) {
      fix('R9', `lien prépa retiré : matière « ${story.prepa.subject} » absente de programme-ect.md`, id);
      story.prepa = null;
    }

    /** Photo de repli de la rubrique, elle-même soumise à R11. */
    const fallbackPhoto = (): Story['visual'] => {
      const fallback = DEFAULT_PHOTO_QUERY[section.key];
      return { type: 'photo', query: photoQueryProblem(fallback, people) ? 'newspaper' : fallback };
    };

    if (story.visual.type === 'photo') {
      const problem = photoQueryProblem(story.visual.query, people);
      if (problem) {
        fix('R11', `requête photo remplacée (${problem})`, id);
        story.visual = fallbackPhoto();
      } else {
        const noPlace = photoQueryPlaceWarning(story.visual.query);
        if (noPlace) warn('R11', noPlace, id);
      }
    } else {
      const map = story.visual.map;
      const fixesBefore = issues.length;
      for (const key of ['focus', 'highlight'] as const) {
        map[key] = map[key]?.filter((code) => {
          const problem = countryCodeProblem(code);
          if (problem) fix('R11', `carte : ${problem}, retiré (${key}) : ${code}`, id);
          return !problem;
        });
      }
      const outside = new Set(countriesOutOfFrame(map));
      for (const key of ['focus', 'highlight'] as const) {
        map[key] = map[key]?.filter((code) => {
          if (outside.has(code)) fix('R11', `carte : pays cité hors du cadre, retiré (${key}) : ${code}`, id);
          return !outside.has(code);
        });
      }
      const inside = placesInFrame(map);
      if (inside.length < map.places.length) {
        for (const p of map.places) if (!inside.includes(p)) fix('R11', `carte : lieu hors cadre retiré (${map.projection}) : ${p.name}`, id);
        map.places = inside;
      }
      const names = new Set<string>();
      map.places = map.places.filter((p) => {
        if (names.has(p.name)) {
          fix('R11', `lieu en double retiré : ${p.name}`, id);
          return false;
        }
        names.add(p.name);
        return true;
      });
      const problem = arcProblem(map);
      if (problem) {
        fix('R11', `arc retiré : ${problem}`, id);
        delete map.arc;
      }
      // Une carte vidée par ces retraits ne montrerait plus rien (une carte déjà vide reste telle quelle).
      const emptied = issues.length > fixesBefore && map.places.length === 0 && !map.focus?.length && !map.highlight?.length;
      if (emptied) {
        fix('R11', 'carte vide après corrections : remplacée par une photo', id);
        story.visual = fallbackPhoto();
      }
    }

    if (story.thread) {
      const r = resolveThread(story.thread, ed.lang, ctx.openThreads);
      story.thread = r.thread;
      if (r.fix) fix('R12', r.fix, id);
    }

    if (storyOutletCount(story, ctx.whitelist) < 2) warn('R3', 'un seul média pour ce sujet (objectif : au moins deux)', id);
    return story;
  };

  for (const section of ed.sections) {
    section.title = RUBRIC_LABELS[ed.lang][section.key];
    const stories: Story[] = [];
    const briefs: SourceRef[] = section.briefs.flatMap((b) => checkSource(b) ?? []);
    for (const st of section.stories) {
      const out = verifyStory(st, section);
      if (out === null) continue;
      if ('summary' in out) stories.push(out);
      else briefs.push(out);
    }
    const seen = new Set<string>();
    section.stories = stories;
    section.briefs = briefs.filter((b) => {
      const key = tryNormalizeUrl(b.url) ?? b.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  ed.sections = ed.sections.filter((s) => s.stories.length + s.briefs.length > 0);

  // R13 : au plus 15 sujets ; les sujets du Morning Brief restent.
  const storyCount = ed.sections.reduce((n, s) => n + s.stories.length, 0);
  const inMorningBrief = new Set(ed.morningBrief.flatMap((m) => (m.storyId ? [m.storyId] : [])));
  for (const id of capStories(ed, inMorningBrief)) fix('R13', `${storyCount} sujets, ${MAX_STORIES} au plus : sujet rétrogradé en brève`, id);
  const words = wordCount(ed.audioScript);
  if (words < AUDIO_WORDS.min || words > AUDIO_WORDS.max) warn('R13', `script audio de ${words} mots (objectif : ${AUDIO_WORDS.min} à ${AUDIO_WORDS.max}, environ 3 minutes)`);

  const storyIds = new Set(ed.sections.flatMap((s) => s.stories.map((st) => st.id)));
  for (const item of ed.morningBrief) {
    if (item.storyId && !storyIds.has(item.storyId)) {
      fix('R8', `Morning Brief : storyId ${item.storyId} ne désigne plus un sujet`);
      delete item.storyId;
    }
  }
  const perRubric = new Map<string, number>();
  for (const item of ed.morningBrief) perRubric.set(item.rubric, (perRubric.get(item.rubric) ?? 0) + 1);
  for (const [rubric, n] of perRubric) {
    if (n > 2) warn('R8', `Morning Brief déséquilibré : ${n} infos « ${rubric} »`);
  }

  for (const { outlet, share } of outletShares(ed, ctx.whitelist)) {
    if (share > MAX_OUTLET_SHARE) warn('R3', `${outlet} pèse ${Math.round(share * 100)} % des sources (plafond 30 %)`);
  }

  if (ed.vocab) for (const w of vocabWarnings(ed.vocab)) warn('R10', w);

  return { edition: ed, issues, diversity: diversitySummary(ed, ctx.whitelist) };
}
