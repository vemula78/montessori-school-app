// Batch 2 data rules: schema v7 migration, retention of a departed child's medicines, the family export, the slices,
// and the guards that keep a full reference number out of the staff documents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSeed } from '../src/seed/seed-data.js';
import { migrate } from '../src/store/storage.js';
import { SCHEMA_VERSION, COLLECTIONS, V7_COLLECTIONS } from '../src/store/schema.js';
import { validateDb } from '../src/domain/validate.js';
import { retentionPlan, purgeRetention, PURGEABLE, RETENTION_COVERAGE } from '../src/domain/retention.js';
import { guardianExport } from '../src/domain/export.js';
import { SLICES, execute, personaFor } from '../src/domain/commands.js';
import { refLast4 } from '../src/domain/staff-docs.js';
import { todayISO, addDays } from '../src/domain/dates.js';

const NOW = new Date();
const TODAY = todayISO(NOW);
const ctx = (role, id) => ({ actor: { role, id }, now: NOW.toISOString(), today: TODAY });

test('schema v7: migrate v6 → v7 adds medAuthorisations, medDoses and staffDocuments empty and changes nothing else; the seed is valid', () => {
  assert.equal(SCHEMA_VERSION, 11);
  assert.deepEqual(V7_COLLECTIONS, ['medAuthorisations', 'medDoses', 'staffDocuments']);
  for (const c of V7_COLLECTIONS) assert.ok(COLLECTIONS.includes(c));
  const v6 = buildSeed(NOW);
  for (const c of V7_COLLECTIONS) delete v6[c];
  v6.schemaVersion = 6;
  const before = JSON.stringify({ ...v6, schemaVersion: SCHEMA_VERSION });
  const m = migrate(structuredClone(v6));
  for (const c of V7_COLLECTIONS) { assert.deepEqual(m[c], [], c); delete m[c]; }
  assert.equal(JSON.stringify(m), before);
  assert.deepEqual(validateDb(buildSeed(NOW)).filter(v => v.severity !== 'warning'), []);
  assert.deepEqual(SLICES.medication.writes, ['medAuthorisations', 'medDoses']);
  assert.deepEqual(SLICES.staffDocs.writes, ['staffDocuments']);
});

test('retention: a departed child\'s medicines and doses go under the attendance period; staff documents are kept', () => {
  const db = buildSeed(NOW);
  assert.equal(RETENTION_COVERAGE.medAuthorisations, 'attendance');
  assert.equal(RETENTION_COVERAGE.medDoses, 'attendance');
  assert.match(RETENTION_COVERAGE.staffDocuments, /^kept/);
  assert.ok(PURGEABLE.includes('medAuthorisations') && PURGEABLE.includes('medDoses') && !PURGEABLE.includes('staffDocuments'));
  const kid = db.medAuthorisations.find(a => a.status === 'active' && db.medDoses.some(d => d.authId === a.id)).studentId;
  Object.assign(db.students.find(s => s.id === kid), { status: 'left', leftOn: addDays(TODAY, -400) });
  db.school.retention.attendanceMonthsAfterLeaving = 12;
  const plan = retentionPlan(db, TODAY).categories.attendance;
  const auths = db.medAuthorisations.filter(a => a.studentId === kid).map(a => a.id);
  const doses = db.medDoses.filter(d => d.studentId === kid).map(d => d.id);
  assert.deepEqual([...plan.deletes.medAuthorisations].sort(), auths.sort());
  assert.deepEqual([...plan.deletes.medDoses].sort(), doses.sort());
  const others = db.medAuthorisations.filter(a => a.studentId !== kid).length;
  const r = purgeRetention(db, { deletes: { medAuthorisations: auths, medDoses: doses } }, ctx('system', 'cron'));
  assert.equal(r.deleted.medAuthorisations + r.deleted.medDoses + r.skipped, auths.length + doses.length);
  assert.equal(r.skipped, 0);
  assert.equal(db.medAuthorisations.length, others);
  assert.ok(!db.medDoses.some(d => d.studentId === kid));
  assert.deepEqual(validateDb(db).filter(v => v.severity !== 'warning'), [], 'no dose is left pointing at a deleted authorisation');
  assert.ok(SLICES.retention.reads.includes('medDoses') && SLICES.export.reads.includes('medAuthorisations'));
});

test('family export: the medicines a family authorised and every dose of their own children, none of another family\'s', () => {
  const db = buildSeed(NOW);
  const a = db.medAuthorisations[0];
  const gid = a.guardianId;
  const out = guardianExport(db, gid, { full: false });
  assert.ok(out.medicinesAuthorised.some(x => x.id === a.id));
  const kids = new Set(db.students.filter(s => s.guardianIds.includes(gid)).map(s => s.id));
  assert.ok(out.medicinesAuthorised.every(x => kids.has(x.studentId)) && out.medicineDoses.every(x => kids.has(x.studentId)));
  assert.equal(out.medicineDoses.length, db.medDoses.filter(d => kids.has(d.studentId)).length);
  const stranger = db.guardians.find(g => !db.medAuthorisations.some(x => g.studentIds.includes(x.studentId)));
  assert.deepEqual(guardianExport(db, stranger.id).medicinesAuthorised, []);
});

test('staff documents: the command refuses more than 4 characters of a reference, whatever the client sends', () => {
  const db = buildSeed(NOW);
  const p = personaFor(db, { role: 'admin', staffId: 'stf-principal' });
  assert.throws(() => execute('staffDocs.save', db, [{ staffId: 'stf-driver-2', type: 'drivingLicence', refLast4: 'DL-0420-1234' }], ctx('admin', 'stf-principal'), p), { code: 'VALIDATION' });
  assert.equal(refLast4('  KA-01/2020/0007 '), '0007');
  assert.equal(refLast4(''), '');
  assert.equal(refLast4(null), '');
  const d = execute('staffDocs.save', db, [{ staffId: 'stf-driver-2', type: 'drivingLicence', refLast4: '1234', expiresOn: addDays(TODAY, 10) }], ctx('admin', 'stf-principal'), p);
  assert.equal(d.refLast4, '1234');
});

test('privacy notice v4: the four changes agree (UI, registry, 0013 defines app.consent_version() and refreshes every photo flag); the notice covers medicines, not staff documents', async () => {
  const { readFileSync } = await import('node:fs');
  const Priv = await import('../src/ui/privacy.js');
  const { CONSENT_VERSION } = await import('../src/domain/commands.js');
  assert.equal(Priv.PRIVACY_VERSION, 'v6', 'v5 (Phase 5, 0015) and v6 (Phase 7A, 0017) followed');
  assert.equal(CONSENT_VERSION, 'v6');
  const mig = readFileSync(new URL('../supabase/migrations/0013_medication_staff_documents.sql', import.meta.url), 'utf8');
  assert.match(mig, /function app\.consent_version\(\)[^$]*\$\$ select 'v4'::text \$\$/);
  assert.match(mig, /select app\.refresh_photo_consent\(array\(select id from public\.students\)\);/);
  assert.match(mig, /entity is distinct from 'staffDocument' and entity is distinct from 'medication'/);
  assert.match(mig, /entity is distinct from 'appUser' and entity is distinct from 'staffLeave' and entity is distinct from 'leaveAdjustment'/, '0012\'s exclusions kept');
  const text = Priv.noticeText(null);
  assert.match(text, /Medicines: if you authorise the school to give your child a medicine/);
  assert.match(text, /never by drivers or fee staff/);
  assert.match(text, /medicines authorised with their dose records are kept for 1 year/);
  assert.doesNotMatch(text, /staff document|driving licence|police verification/i);
});
