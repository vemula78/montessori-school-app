// "Draft from observations": a starting text for each narrative of a termly report, built only from the child's own
// records — the progress lines frozen in the report (presentation names and statuses as of the term end) and the
// observations dated inside the term (shared and staff-only). Nothing is invented: every name and quote is copied from
// a record; an area with no record gets no draft (''). The teacher reviews and edits the text; the screen never saves
// or submits it on its own. Pure: no DOM, no I/O.

import { OBSERVATION_AREAS } from './diary.js';
import { formatDate } from './dates.js';

export const DRAFT_QUOTES = 3;        // observations quoted per area, newest first
export const DRAFT_QUOTE_MAX = 200;   // characters of one quote before it is cut at a word with "…"
const AREA_NAME = { practicalLife: 'Practical life', sensorial: 'Sensorial', language: 'Language', math: 'Mathematics', culture: 'Culture' };

/** "a", "a and b", "a, b and c". */
export function listText(names) {
  const a = names.filter(Boolean);
  if (a.length <= 1) return a.join('');
  return `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
}

/** The observation text on one line, cut at a word boundary when it is long. */
export function shortQuote(text, max = DRAFT_QUOTE_MAX) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

const inTerm = (d, from, to) => typeof d === 'string' && d >= from && d <= to;
const newestFirst = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : String(a.createdAt || '') < String(b.createdAt || '') ? 1 : -1);

/**
 * The progress part of one area: introduced and mastered = the latest status recorded inside the term; practising = the
 * status as of the term end (whenever it began). rows: the report's frozen progress [{name, area, status, date}].
 */
const mentioned = (r, from, to) => r.status === 'practising' || (['introduced', 'mastered'].includes(r.status) && inTerm(r.date, from, to));

function progressSentence(first, rows, from, to) {
  const names = (st) => rows.filter((r) => r.status === st).map((r) => r.name);
  const intro = names('introduced'), prac = names('practising'), mast = names('mastered');
  const parts = [];
  if (intro.length) parts.push(`was introduced to ${listText(intro)}`);
  if (prac.length) parts.push(`is practising ${listText(prac)}`);
  const out = [];
  if (parts.length) out.push(`This term ${first} ${parts.join(' and ')}.`);
  if (mast.length) out.push(`${parts.length ? `${first} also` : `This term ${first}`} mastered ${listText(mast)}.`);
  return out.join(' ');
}

function quotesSentence(obs) {
  const q = obs.slice(0, DRAFT_QUOTES).map((o) => `"${shortQuote(o.text)}" (${formatDate(o.date)})`);
  return q.length ? `Observations: ${q.join('; ')}.` : '';
}

/**
 * reportDraft({report, student, observations}) → {narratives:{overall, practicalLife, …}, used:{progress, observations}}.
 * report: {fromDate, toDate, progress:[{name, area, status, date}]}; student: {firstName}; observations: the child's
 * observations (any order, any dates: only those inside the term and of this child are used).
 */
export function reportDraft({ report, student, observations = [] }) {
  const from = report.fromDate, to = report.toDate;
  const first = String(student?.firstName || '').trim() || 'Your child';
  const obs = observations.filter((o) => o && o.studentId === (student?.id ?? o.studentId) && inTerm(o.date, from, to) && String(o.text || '').trim()).sort(newestFirst);
  // only the lines the draft names: introduced or mastered inside the term, practising as of the term end
  const progress = (report.progress || []).filter((r) => r && r.name && OBSERVATION_AREAS.includes(r.area) && mentioned(r, from, to));
  const narratives = {};
  const usedProgress = new Set(), usedObs = new Set();
  for (const area of OBSERVATION_AREAS) {
    const rows = progress.filter((r) => r.area === area);
    const mine = obs.filter((o) => o.area === area);
    const text = [progressSentence(first, rows, from, to), quotesSentence(mine)].filter(Boolean).join(' ');
    narratives[area] = text;
    if (text) {
      rows.forEach((r) => usedProgress.add(r));
      mine.slice(0, DRAFT_QUOTES).forEach((o) => usedObs.add(o));
    }
  }
  // overall: counts only, from the same records, and the areas they came from
  const count = (st) => progress.filter((r) => r.status === st).length;
  const intro = count('introduced'), prac = count('practising'), mast = count('mastered');
  const areas = OBSERVATION_AREAS.filter((a) => narratives[a]).map((a) => AREA_NAME[a]);
  const bits = [];
  if (intro) bits.push(`was introduced to ${intro} new presentation${intro === 1 ? '' : 's'}`);
  if (prac) bits.push(`is practising ${prac}`);
  if (mast) bits.push(`mastered ${mast}`);
  narratives.overall = bits.length || obs.length
    ? [bits.length ? `This term ${first} ${listText(bits)}.` : '', areas.length ? `This term's notes cover ${listText(areas)}.` : ''].filter(Boolean).join(' ')
    : '';
  return { narratives, used: { progress: usedProgress.size, observations: usedObs.size } };
}

