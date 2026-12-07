// Weekly menu (schema v9, slice 'menu'). The principal sets a menu per week (Monday to Saturday), for the whole school
// or one programme: per day a breakfast/snack, lunch and afternoon snack, each with allergen tags (milk, egg, nuts,
// gluten, soy, other). menuWeeks ids are `mnu-<monday>-<programId|all>`; a programme's own week replaces the
// whole-school one for that programme. Parents read this week's and next week's menu and "Today's lunch"; the diary's
// meal entry pre-fills the menu item of that day (the teacher can change it).
// Allergy badge: a child whose allergies (the existing health alerts) mention an allergen tag of that day's menu gets a
// warning for the teachers. It is a plain keyword match on the allergy text (ALLERGEN_WORDS), nothing cleverer: "nuts"
// matches "Peanuts and tree nuts", but a misspelling or a brand name will not match — the badge is a prompt, not a check.

import { fail } from './ids.js';
import { isISODate, addDays, dayOfWeek } from './dates.js';
import { byId } from './people.js';
import { appendAudit } from './audit.js';

export const MEALS = [{ key: 'morning', label: 'Breakfast / snack' }, { key: 'lunch', label: 'Lunch' }, { key: 'afternoon', label: 'Snack' }];
export const ALLERGENS = [
  { key: 'milk', label: 'Milk' }, { key: 'egg', label: 'Egg' }, { key: 'nuts', label: 'Nuts' }, { key: 'gluten', label: 'Gluten' }, { key: 'soy', label: 'Soy' }, { key: 'other', label: 'Other' },
];
/** Words looked for in a child's allergy text, per tag ('other' is never matched: it names nothing). */
export const ALLERGEN_WORDS = { milk: ['milk', 'dairy', 'lactose'], egg: ['egg'], nuts: ['nut', 'peanut', 'cashew', 'almond'], gluten: ['gluten', 'wheat'], soy: ['soy', 'soya'] };
export const MENU_ITEM_MAX = 80;

export const allergenLabel = key => ALLERGENS.find(a => a.key === key)?.label ?? key;
/** Monday of the week of `date`. */
export function weekStart(date) {
  if (!isISODate(date)) fail('VALIDATION', 'Not a date');
  return addDays(date, -((dayOfWeek(date) + 6) % 7));
}
/** The six menu days (Monday to Saturday) of the week starting `monday`. */
export const weekDays = monday => [0, 1, 2, 3, 4, 5].map(i => addDays(monday, i));
export const menuId = (monday, programId) => `mnu-${monday}-${programId || 'all'}`;

/**
 * saveWeek({weekStart, programId|null, days:{'YYYY-MM-DD': {morning?, lunch?, afternoon?: {name, allergens[]}}}}) → the week.
 * Days outside Monday–Saturday of that week are refused; an empty name leaves that meal blank. Replaces the stored week.
 */
export function saveWeek(db, input = {}, ctx) {
  const monday = input.weekStart;
  if (!isISODate(monday) || dayOfWeek(monday) !== 1) fail('VALIDATION', 'A menu week starts on a Monday');
  const programId = input.programId || null;
  if (programId && !byId(db.programs, programId)) fail('VALIDATION', 'Choose a programme, or the whole school');
  const allowed = new Set(weekDays(monday));
  const days = {};
  for (const [date, meals] of Object.entries(input.days || {})) {
    if (!allowed.has(date)) fail('VALIDATION', 'A menu covers Monday to Saturday of its week');
    const day = {};
    for (const [meal, item] of Object.entries(meals || {})) {
      if (!MEALS.some(m => m.key === meal)) fail('VALIDATION', `Unknown meal: ${meal}`);
      const name = String(item?.name ?? '').trim().replace(/\s+/g, ' ');
      if (!name) continue;
      if (name.length > MENU_ITEM_MAX) fail('VALIDATION', `A menu item is at most ${MENU_ITEM_MAX} characters`);
      const allergens = [...new Set(Array.isArray(item.allergens) ? item.allergens : [])];
      if (allergens.some(a => !ALLERGENS.some(x => x.key === a))) fail('VALIDATION', 'Choose allergens from the list');
      day[meal] = { name, allergens: ALLERGENS.map(a => a.key).filter(k => allergens.includes(k)) };
    }
    if (Object.keys(day).length) days[date] = day;
  }
  const id = menuId(monday, programId);
  const old = byId(db.menuWeeks, id);
  const w = { id, weekStart: monday, programId, days, updatedBy: ctx.actor.id, updatedAt: ctx.now };
  if (old) Object.assign(old, w); else db.menuWeeks.push(w);
  appendAudit(db, ctx, { entity: 'menu', entityId: id, action: old ? 'update' : 'create', summary: `menu for the week of ${monday} (${programId || 'whole school'}): ${Object.keys(days).length} day(s)` });
  return old || w;
}

/** The menu that applies to a programme on a date: the programme's own week first, else the whole school's. {weekId, meals}|null */
export function menuFor(db, date, programId = null) {
  const monday = weekStart(date);
  for (const id of [programId ? menuId(monday, programId) : null, menuId(monday, null)].filter(Boolean)) {
    const w = byId(db.menuWeeks || [], id);
    if (w) return { weekId: w.id, programId: w.programId, meals: w.days[date] || null };
  }
  return null;
}

/** Allergen tags of a day's meals ({tag:[meal keys]}). */
export function dayAllergens(meals) {
  const out = {};
  for (const [meal, item] of Object.entries(meals || {})) for (const a of item.allergens || []) (out[a] ||= []).push(meal);
  return out;
}

/** Tags of `tags` the allergy text mentions (keyword match, case-insensitive). */
export function allergyMatches(allergyText, tags) {
  const t = String(allergyText || '').toLowerCase();
  if (!t) return [];
  return tags.filter(tag => (ALLERGEN_WORDS[tag] || []).some(w => t.includes(w)));
}

/** Children (of `students`) whose allergies mention an allergen of that day's menu: [{studentId, allergens:[tag], meals:[meal]}]. */
export function allergyWarnings(db, date, students) {
  const out = [];
  for (const s of students) {
    const m = menuFor(db, date, s.programId);
    if (!m || !m.meals) continue;
    const tags = dayAllergens(m.meals);
    const hit = allergyMatches(s.healthAlerts && s.healthAlerts.allergies, Object.keys(tags));
    if (hit.length) out.push({ studentId: s.id, allergens: hit, meals: [...new Set(hit.flatMap(h => tags[h]))] });
  }
  return out;
}
