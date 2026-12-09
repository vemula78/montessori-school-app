# Kinfolk Montessori School — school app

A single-school Montessori preschool app: parent messaging and notices, academic calendar with holiday-list
CSV import, school-bus tracking, fee structures, invoices, receipts, refunds and reports, child attendance and
a daily diary. Two entry points share one codebase:

| Entry | What it is | Data |
|---|---|---|
| `index.html` (repository root) | **Public demo** — persona switcher, works offline, GitHub Pages | fake seed data in this browser's `localStorage` |
| `app/index.html` | **Real app** (Phase 2) — email-code sign-in, Supabase backend, Razorpay test mode, live bus across devices, push alerts | the school's Supabase project |

> The repository holds **fake data only**. No real children, parents, staff, phone numbers, keys or money.

## Run it

Requires Node.js 20+ (the tests use node's built-in runner; there are no npm dependencies and no build step).

```sh
npm run serve      # static server → http://localhost:8080 (demo at /, real app at /app/)
npm test           # unit, reconciliation, import and demo-mode api tests (node --test)
npm run scan       # fake-data, leak and secrets scan; exits 1 on any hit
```

On GitHub Pages the repository root is served as-is (`.nojekyll`; all paths relative; hash routing, e.g. `#/parent/bus`).

## Demo personas

Pick a persona on the start screen; switch any time from the top bar. The persona lives in `sessionStorage`,
so two tabs can be two different people (e.g. Driver and Parent) at once.

| Persona | Try this |
|---|---|
| Principal — Kavita Exampleton | Calendar → import `data/holidays-2026-27.csv`; Notices → send to Primary A + Primary B with acknowledgement; Learning → Curriculum → import `data/curriculum-sample.csv`, publish a submitted termly report |
| Teacher — Anita Demoson (Primary A) | Attendance (blocked on holidays/weekends with the reason; absences parents reported are listed and pre-ticked "On leave"), Daily diary (**Whole class** entry), **Going home** (who collected each child), **Learning**: observations with a photo (a file from your device, or the drawn demo photos), share one, record progress, start a termly report; reply to parent threads |
| Accountant — Mohan Samplekar | Generate invoices, record cash/UPI payments, print an A5 receipt, cancel/refund, late fees, Reports → Reconciliation, data import |
| Driver — Sunil Samplekar / Imran Fakeswaran | Start a trip (real GPS or "simulated trip"), mark children boarded |
| Parent — Meena Notrealsen | Two children in two programs: one notice "about both children", one message thread per child; **Learning**: shared observations with photos and a published termly report to read and print (no progress grid); **Absences & pick-up**: report an absence, keep the list of people who may collect each child, see who collected them |
| Parent — Priyanka Demoson | A bus child: live map, "nearing / arrived", boarded time; mock online payment |

All names come from an allow-listed set of obviously fake surnames; phones are `+91-90000-00NNN`, emails
`@example.com`, and the school and its locality are fictional.

## How it is built

```
src/domain/   pure functions (money, dates, fees, calendar, messaging, transport, gateway, import, reminders, …)
              + commands.js: the ONE registry of write commands and their authorization
src/store/    schema (typedefs, createEmptyDb) + the demo's localStorage adapter (commit/rev, corruption, quota)
src/api/      the ONLY data module screens import: index.js (demo + mode selector), remote.js + supabase/ (real app)
src/ui/       shell, router, screens, map, simulation runner
src/seed/     demo data, built by calling the real domain functions; illustrations.js = the drawn demo photos (SVG)
supabase/     migrations (schema, RLS, snapshot, persist), pgTAP tests, Edge Functions, seed.sql (generated)
scripts/      dev server, scan, domain sync, seed/first-run SQL generators, mock gateway, e2e money check
```

- **Money** is integer paise everywhere; display uses Indian grouping (₹12,34,567.89); receipts print the amount in words.
- **Dates** are `YYYY-MM-DD` internally, shown as DD-MMM-YYYY, parsed by regex (never `Date`). Server code computes
  IST business dates explicitly (`dateInZone(ms, 330)`): Deno runs in UTC.
- **Reconciliation** (Accountant → Reports): five independent checks; mismatches listed row by row.
- **Imports report counts**: `inputRows = imported + skippedDuplicate + rejected` (holidays, curriculum) and
  `inputRows = ok + quarantined + duplicate` (children/fees); nothing is dropped without a reason.

### Learning (Phase 3): curriculum, observations, photos, progress, termly reports

- **Staff only until shared.** An observation (`api.observations.add`) is visible to the principal and the child's
  teachers; a parent sees it only after the teacher shares it (`sharedAt`). Shared text is frozen; a mistake is
  unshared (a teacher within 24 hours, the principal any time). The diary's "Add entry" no longer offers Observation
  (the diary is parent-visible by design); old diary observations still display.
- **Progress never reaches a parent directly.** Progress is append-only events per child and presentation (forward
  `introduced → practising → mastered`; backwards or repeated needs a correction with a reason). The family sees it
  only inside a **termly report** the principal published: a frozen copy (progress as of the term end with names
  copied in, plus the shared observations) at `#/print/report/:id`, A4, stamped DEMO in the demo.
- **Curriculum**: about 160 starter presentations in five areas (`src/domain/curriculum-starter.js`, generic material
  names, ages in months), loaded idempotently by key; the school's own list by CSV (`api.curriculum.previewCsv` then
  `importCsv`: preview shows counts that add up and every duplicate or rejected line with its reason; a repeat is
  never a silent update). Presentations are retired, never deleted.
- **Next lessons** (Learning > Next lessons, principal and teachers; parents never see it): a read-only suggestion
  from `src/domain/next-lessons.js`. Per child and area: what the child is working on now (latest status introduced
  or practising) and the next active presentations the child has no record of, in sequence order (a blank sequence,
  stored as 0, comes after the numbered ones; ties by name). An age range is applied only when the child's date of
  birth and the range are both stated; out-of-range presentations are listed as "later" (too young / past the range),
  not hidden. Per class: children whose very next presentation is the same (a small-group lesson), and children with
  no progress recorded in an area for more than 14/30/60 days (default 30), measured from the latest record of each
  presentation (the only date the progress state keeps). "Record" opens the Progress tab's own form, pre-filled.
- **Emergency card** (`src/ui/screens/emergency-card.js`; principal and the class's teachers, no photo): one A4 page per child with
  class, date of birth, allergies and medical alerts (`api.health`), guardians and the family's pick-up list with tap-to-call
  `tel:` numbers (no WhatsApp), and the bus stop. Bare print routes `#/print/emergency/:id` and `#/print/emergency-class/:programId`
  (one card per active child, a page break between). Opened from the child page (principal) and the class register. Parents, drivers
  and another class's teachers get "Not available". Read side only: no schema, command or RLS change.
- **PTM prep sheet** (`src/ui/screens/ptm-prep.js`; principal and the class's teachers): from a booked slot on the PTM screen, one
  printable page `#/print/ptm-prep/:studentId` with the last 60 days of observations (shared or staff-only, marked), what the child is
  working on and what comes next per area (`api.learning.nextLessons(studentId)`, a read wrapper over `src/domain/next-lessons.js`),
  attendance from the start of the current academic year (the data has no term dates), and health alerts. It shows staff-only notes,
  so it is for the teacher, not the family.
- **Termly report drafts** (report editor > "Draft from observations", draft reports only, principal and the child's teachers): a
  starting text per area from `src/domain/report-drafts.js` (pure) through the read-only `api.learning.reportDraft(reportId)`. It
  uses only the records: the report's frozen progress lines (introduced or mastered inside the term, practising as of the term end;
  presentation names copied) and the child's observations dated inside the term, shared and staff-only (at most 3 quoted per area,
  newest first, cut at 200 characters). An area with no record gets no draft; Overall gets the counts. The editor fills empty boxes,
  asks before replacing typed text, and saves nothing: the teacher edits, then presses Save text. Text goes in through
  `textarea.value` only. In the real app the staff snapshot holds observations of the last 120 days, so a longer term drafts from
  those only.
- **Paper register** (`src/ui/screens/register-print.js`; principal and the class's teachers): for when the network is down. From
  the register, "Print blank register" (`#/print/register/:programId?kind=month&month=YYYY-MM`, A4 landscape: active children down
  the side, the month's working days across, asked of `api.calendar.isWorkingDay` day by day, so weekly offs and the programme's
  holidays are left out and a working Saturday is in) and "Print today's list" (`?kind=today`, A4: arrival, departure and
  collected-by columns to fill in by hand). Parents, drivers and another class's teachers get "Not available".
- **"Please send" answers** (diary): the parent's "I will send it" is a promise, not a receipt. Staff read "Parent says they will
  send it" (or "Parent has not answered yet"), on the entry and in a class list of the last 7 days of requests at the top of the
  diary; the parent reads "You said you will send it". There is no "received" step (it would need a new command and column).
- **Photos**: one child per photo (the teacher ticks "only this child is in the frame"), only with photo consent
  (every guardian using the app agrees, per child, at sign-up or in Settings). The browser shrinks to 1024 px and
  re-saves as JPEG (`src/ui/photo-prep.js`), which drops EXIF/GPS, and refuses rather than uploads if it cannot decode.
  Images are shown only as `URL.createObjectURL(blob)` from `api.photos.blob(id)` (revoked when the screen is left);
  no signed URL ever reaches the page. **Demo photos** are drawn SVGs of Montessori materials (no people) or a file
  you choose, kept in this browser's IndexedDB (`montessori.photos.v1`) only: never localStorage, the seed or git;
  Reset to demo data clears it.
- **Retention** (closes the Phase 2 deferred item): `school.retention` holds a period per category in months after
  `students.leftOn`; empty = not decided = nothing deleted. The principal sets them in Settings (real app); the daily
  job deletes what is due and reports counts. Photos also go when photo consent is withdrawn.
- Schema v2: `migrate()` upgrades a stored v1 document in the browser (new collections empty, `leftOn` null).

### Annual Progress Report (schema v5, migration 0010)

- **One report per child and academic year** on the form of the child's **level** (Toddlers / Mont 1 / Mont 2 / Mont 3; rooms are
  mixed-age, so the form follows the child). The four forms are the school's templates word for word (`src/domain/evaluation-rubrics.js`:
  40 / 52 / 58 / 58 items); each section is rated Progressing/Mastered or Developing/Developed. The principal sets a child's level
  (`api.people.updateStudent({studentId, level})`, or a `level` column in the children import) and promotes everyone once a year
  (`api.people.promotionPreview(ay)` then `api.people.promoteLevels({toAcademicYearId, skip})`, safe to repeat).
- **Workflow** as termly reports: the teacher starts one child or the whole class (`api.evaluations.start` / `startClass`, counts add
  up), saves drafts (`save(id, {ratings, remarks, attendance, revision})`, a stale revision is refused), submits when every item is
  rated (the missing ones are listed); the principal publishes or unpublishes with a reason. Attendance (working days, days present)
  comes from the register for the year and is refreshed on every save until a teacher overrides it with a reason.
- **Who sees it**: the principal, the teachers of the child's programme, and either guardian once it is published (RLS like reports).
- **Print**: `api.evaluations.printData(id)` gives the header, rated sections, attendance, remarks, the footer from school settings
  (`api.school.setDetails({reportFooter, directorName, …})`, nothing hard-coded) and the signers (class teachers, the principal as
  "Center Head", the director) with their signature images as Blobs. **Signatures** are kept in a private bucket and reach the page
  only as Blobs (`api.signatures.upload(owner, blob)`: PNG/JPEG ≤ 200 KB, checked from the bytes on the server; the principal for
  anyone and the director, a teacher their own). The demo draws fake signatures.

### Wave 2 (schema v5, migration 0011)

- **Allergies and medical alerts** (`api.health`): set by the principal or a parent (audited by field name), read by the principal,
  the child's teachers and parents; kept in `student_health`, never in the student document the driver and accountant read.
- **Driver**: the dates (never the reasons) of absences reported for children on their route, those children's pick-up people,
  and who received a child at a drop (`receivedBy` on the event; named in the parent's push). Teachers read their children's
  trips and boarding marks (never positions). A closed staff record closes that sign-in at once.
- **Notices**: up to three PDF/JPEG/PNG files (2 MB each, private bucket `notice-files`, the bytes travel with
  `notices.uploadFile` and are checked on the server), correction with history, withdrawal with a reason, a "who has not read"
  list with phone numbers, a bus-route audience and the driver's "running late" message.
- **Messages to the office** (`to: 'accountant' | 'principal'`; teachers never read them) and office hours as a setting;
  **toileting and "please send"** diary entries (the family acknowledges); **UPI straight to the school** (a `upi://pay` link,
  the family's report checked against the open balance, confirmed by the accountant as an ordinary receipt or rejected);
  **parent-teacher meeting slots** (one booking per child and meeting; other families' bookings show only as taken).
- **Privacy notice v3** names the service providers, the sign-in log and the school's own privacy contact (a setting the
  principal fills in). Every RLS policy evaluates its helpers once per statement (0010): a parent's snapshot went from 5–7 s
  to under half a second on the local seed.

### Staff leave (schema v6, migration 0012)

A small leave register for the school's own staff: no shifts, no accrual, no carry forward. Rules live in
`src/domain/hr.js` (slice `hr`); the day-counting, no-self-approval and decision-stamp rules are borrowed from the
owner's HRMS.

- **Leave types** (`leaveTypes`): the principal sets name, short code, days per academic year (blank = no limit),
  whether a half day is allowed, and active/retired (`hr.saveLeaveType`). The demo's Casual 12 / Sick 6 / Leave without
  pay are sample values.
- **Balance** per person, type and academic year = allowance + adjustments - approved - pending. An opening balance or
  correction is an adjustment with a reason (`hr.adjustBalance`, principal, audited). Nothing carries into the next year.
- **Apply** (`hr.applyLeave`): any staff member, for themselves only. Days are working days by the school calendar
  (weekly offs and school-wide holidays are not leave; a holiday of one class only still counts). A half day is one day
  of a type that allows it. Refused: an overlap with the person's own pending or approved leave, more days than the
  balance (except a type with no limit), dates across two academic years, a start more than 30 days in the past, a span
  over 92 days.
- **Sanction** (`hr.decideLeave`): a principal approves or rejects (a rejection needs a note); the balance is checked
  again at approval. A principal's own request needs the other principal; when the school has one principal, that
  principal may approve it and the request is marked `selfApproved` (also in the audit row).
- **Cancel** (`hr.cancelLeave`): the applicant cancels a pending request, or approved leave before its first day; after
  that only a principal, with a reason. The days come back.
- **Who reads what** (RLS in 0012, mirrored by `api.hr`): the principal everything; any other staff member their own
  requests and adjustments, and the leave types; the accountant also the dates and type (never the reason or notes) of
  everyone's approved leave, for payroll (`staff_leave_days`, kept by a trigger); parents nothing.
- **Screens**: `#/my-leave` (all staff: balances, apply, my requests; the accountant also sees the month's approved
  leave), `#/staff-leave` (principal: waiting queue, all requests by person and month, balances and corrections, leave
  types). The principal's home counts waiting requests under Needs attention and lists who is away today.
- **Not included**: retention (staff leave records are kept; nothing purges them), a staff privacy note (the privacy
  notice is the families'), notifications to the principal or the applicant, attachments (medical certificates), and
  payroll deductions. Audit rows of leave decisions carry staff ids, dates and day counts (no reasons); the accountant
  reads the audit log, so the accountant can see that a request was rejected or cancelled there.
- Tests: `tests/hr-leave.test.mjs`, `tests/hr-leave-ui.test.mjs`, pgTAP `hr_*` in `supabase/tests/rls.test.sql`,
  `tests-supabase/hr.test.mjs`.

### Batch 2: medicines, staff documents, urgent notices (schema v7, migration 0013)

One migration (`0013_medication_staff_documents.sql`, applied to the cloud 07-Dec-2026) and privacy notice **v4**.

- **Medicines at school** (`src/domain/medication.js`, slice `medication`, collections `medAuthorisations`, `medDoses`).
  A parent (either guardian with live account consent) authorises a medicine for their own child: name, dose, how it is
  given (by mouth, skin, eye, ear, nose, inhaler, other), one to six times a day or "only when needed" with the reason,
  first and last day (from today, at most 92 days), where it is stored, and a declaration tick (`declared` must be
  exactly `true`). At most 10 live authorisations per child. Only the family stops one early (`medication.stop`). The
  principal or the child's teacher records each dose (`medication.recordDose`): given (the dose defaults to the
  authorised one) or not given with a reason (refused, absent, none left, other), an optional witness (active staff, not
  the giver) and a note; always today's date; a scheduled time once a day; refused outside an active authorisation
  (not started, ended, stopped). Screen `#/medication`: the parent's medicines and full dose log per child, the
  teachers' "Medicines today" (each child's times due or recorded, storage note, when-needed medicines), the
  principal's programme filter, a child's full log by `?studentId=`. Home: the teacher sees doses due today; each
  child's card on the parent's home links to it (the parent's phone tab bar keeps its seven tabs).
  RLS: the principal all; a teacher the children of their programmes; a parent their own children; the accountant and
  drivers nothing. Audit entity `medication` (ids and outcomes only) is the principal's. Retention: deleted with the
  attendance category after a child leaves; in the family export (`medicinesAuthorised`, `medicineDoses`). Guardian
  erasure keeps them (the child's school record, like the register).
- **Staff documents** (`src/domain/staff-docs.js`, slice `staffDocs`, collection `staffDocuments`). The principal records
  per staff member: first aid, police verification, driving licence, medical fitness, training certificate or other,
  with issue and expiry dates and a note. **No file is taken, and of a reference number only the last 4 characters are
  kept**: `api.staffDocs.save` cuts it before the command is sent, the command refuses more than 4 characters, and a
  CHECK in 0013 refuses it too. Removing keeps the row (`status: 'removed'`). States: expired (before today), expiring
  (today to 30 days), valid, no expiry; "missing" = an active driver with no driving licence valid today. Screen
  `#/staff-documents`: the principal's list with filters (all, expiring, expired, missing) and edit/remove; every other
  staff member's read-only "My documents". The principal's home shows one Needs attention row. RLS: the principal all,
  any other staff member their own, parents nothing. Audit entity `staffDocument` (type and dates, never the note or the
  reference) is the principal's. Kept under retention (staff data); not in the families' privacy notice.
- **Urgent notices** (no new table). `notices.send` with `urgent: true` (the principal, or a teacher for their own
  programme) also sets `important`, so it is always pushed, titled "Urgent notice" (there is no quiet-hours rule to
  skip). Parents see unread urgent notices at the top of their home until opened (`api.notices.urgentUnread`). From 30
  minutes after sending, `api.notices.unread` opens the call list: families who have not read it, with `tel:` links
  only (no messaging-app links, owner decision); `notices.markCalled` / `unmarkCalled` stamp `calledAt`/`calledBy` on
  that family's receipt (the principal, or a teacher for a family of their programme).
- **Privacy notice v4**: a paragraph on medicines (what is kept, who sees it, only the family authorises or stops) and
  their retention line. Deploying 0013 makes every family accept the notice again before their children's data shows.
- Tests: `tests/w3-medication.test.mjs`, `tests/w3-staff-docs.test.mjs`, `tests/w3-urgent.test.mjs`,
  `tests/w3-data.test.mjs`, pgTAP `b2_*` in `supabase/tests/rls.test.sql`, four permission-matrix read rows and three
  action rows, `tests-supabase/w3.test.mjs`.

### Phase 4: analytics, identity cards and letters (no schema change)

Read-only screens over data the app already holds: no migration, command, RLS or permission-matrix change.

- **Analytics** (`#/analytics`, `src/domain/analytics.js`, `api.analytics.dashboard({academicYearId?})`). One academic
  year, month by month, with a year and month picker (the month's figures at a glance; the charts mark that month).
  Enrolment: attending children per programme and level, and the year's leavers (by `leftOn`). **Joiners are not
  shown**: no joining date is stored, so none is counted or guessed. Attendance: % present per programme and month
  ((present + late) / marked days on the programme's working days up to today; unmarked days left out), and children
  under 75% this term (a term starts on its fee instalment's due date; the year start when none is due yet). Fees:
  invoiced after concessions by issue month, money received by payment date ('credit' transfers left out), outstanding
  by 0-30 / 31-60 / 61-90 / over 90 days past the effective due date. Staff: approved leave days per month and staff
  documents expired, expiring or missing. Learning: observations per programme per month and children not seen recently
  (`api.learning.nextLessonsForClass`; the real app holds 120 days of staff observations). Charts are inline SVG bars
  drawn in the screen (app.css tokens, no library), hidden from screen readers and followed by the same figures as a
  table. The principal sees every section; the accountant the fee section only (the api returns the others as null);
  teachers, parents and drivers nothing.
- **Identity cards** (principal only; `#/print/id-card/:id`, `#/print/id-cards/:programId`, `#/print/staff-id/:staffId`
  or `/all`): eight to an A4 sheet, 85.6 x 54 mm with dashed cut lines. A child's card: name, programme, admission
  number, blood group only if one is stored (none is today), a guardian's phone, the academic year, and the school's
  name, address and phone from its settings, left out when unset. **No photo in this phase** (photo consent rules; the
  screen says so). Staff cards: name, role, the phone the api returns to the principal. Links: the child's page, the
  class line on Children & families, and Staff, classes & routes.
- **Letters** (principal only; `#/print/letter/bonafide/:id`, `#/print/letter/leaving/:id`), A4 under the letterhead from
  the school's settings, signed with the principal's and the director's signature images (Blobs through object URLs;
  a missing one leaves a line to sign by hand). Bonafide: an attending child is studying in programme X in year Y.
  Leaving certificate: only for a child who has left **with** a leaving date; date joined shows "Not recorded". The
  **reference number is derived, not stored** (`BON|LC/<year>/<admission number>/<YYYYMMDD>`): there is no register of
  issued letters or sequence in this phase, so the same letter printed twice on a day carries the same number.
- Tests: `tests/w4-ui.test.mjs` reconciles the dashboard against a second path (fee totals = `duesSummary` and
  `outstandingReport`, the ageing bands split the dues ageing, each programme-month = the sum of `attendanceSummary`,
  leave days = `approvedLeave`, observations = the stored rows), checks the roles, hostile names, cards without a photo
  or invented school details, and the leaving-certificate refusals.

### Phase 4: admissions enquiries, inventory, "please send" received (schema v8, migration 0014)

One migration (`0014_admissions_inventory.sql`, applied to the cloud 07-Dec-2026); no privacy-notice change (enquiries
come from families who are not yet in the app, and they are told what is kept by the note on the enquiry screen).

- **Admissions enquiries** (`src/domain/admissions.js`, slice `admissions`, collection `enquiries`). Office only: the
  principal and the accountant record an enquiry (enquirer, relationship, phone, optional email, child's first name and
  date of birth, programme, wanted start month, source, notes), log calls, visits and notes (the first call moves a new
  enquiry to contacted), and move it through new → contacted → visit booked (date and time) → visited → offered /
  waitlisted → declined / withdrawn (a closed one can be reopened). Admitted is set only by **Admit** (the principal):
  the existing `people.addStudent` creates the child and guardian, then `admissions.markAdmitted` keeps only the link
  and blanks the enquirer's and child's details, notes and activity log (a CHECK in 0014 refuses an admitted row that
  still holds them). The two commands are not one transaction; a failed link is retried from the enquiry. Waitlist:
  positions per programme and start month, oldest enquiry first. Seats: a programme's capacity (set in Setup) minus
  active children, offered and waitlisted. Retention (cron-daily, fixed rule, no setting): deleted 30 days after closing
  as declined/withdrawn, or after 12 months with nothing done; admitted ones keep only the link. Never in a family
  export. Audit entity `enquiry` (status and ids only, never names) is readable by the office. Screen `#/admissions`:
  list with status, programme and month filters, detail with the activity log and the "what we keep" note, waitlist and
  seats. The principal's home shows visits booked today and enquiries not contacted within 2 days. RLS: the principal
  and the accountant; teachers, drivers and parents nothing.
- **Inventory** (`src/domain/inventory.js`, slice `inventory`, collections `inventoryItems`, `inventoryMovements`).
  Items: material, consumable, furniture or other, for one programme or the whole school, with unit, place kept, a
  reorder level (consumables) and a condition (materials: good, worn, damaged, missing pieces). The quantity is set when
  an item is added and then changes only by movements: stock in (bought, donated), stock out (used up, damaged, lost) —
  never below 0 — and condition checks; each movement keeps before/after. The principal adds, edits and removes items;
  a teacher records movements for their programmes' items and the whole school's; the accountant reads. No prices.
  Lists: low on stock (at or below the reorder level) and needs repair (damaged or missing pieces); the principal's home
  shows their counts. Screen `#/inventory`. RLS: the principal and the accountant all; a teacher their programmes' and
  the whole school's items and those items' movements; drivers and parents nothing. Kept under retention (school
  property, no personal data).
- **"Please send" received** (no new table): `diary.markReceived` (the principal or the child's teacher) stamps
  `receivedAt`/`receivedBy` on a "please send" diary entry, once, whatever the parent answered. Staff see a Received
  button, then "Received by the school (time, name)"; the parent sees "Received by the school" and the home reminder goes.
- Tests: `tests/w4-admissions.test.mjs`, `tests/w4-inventory.test.mjs`, `tests/w4-please-send.test.mjs`, pgTAP `p4_*`
  in `supabase/tests/rls.test.sql`, three permission-matrix read rows and four action rows, `tests-supabase/w4.test.mjs`.

### Phase 5: incidents, permission slips, weekly menu, staff attendance and cover (schema v9, migration 0015)

One migration (`0015_incidents_slips_menu_staff_attendance.sql`, applied to the cloud 08-Dec-2026), privacy notice
**v5** (every parent accepts it again before their children's data shows), demo storage key `montessori.db.v10`.

- **Incident and accident reports** (`src/domain/incidents.js`, slice `incidents`, collection `incidents`). A teacher (a
  child of their programmes) or the principal records: accident or incident, the child, date and time (never in the
  future), where, what happened, injury (none, graze, bump, bite, other), first aid and who gave it, staff witnesses (at
  most 5), whether a parent was phoned and when, a follow-up note. The form warns, above the text box, to write only about
  this child and never name another child. The principal reviews (adds the follow-up). Parents read a report once it is
  shared: at once (with a push) when there is an injury, otherwise when the principal reviews it (a push then). A parent
  of the child acknowledges it once, with an optional comment. The principal's home shows reports not yet reviewed and
  shared reports unacknowledged after 24 hours. Screen `#/incidents`. RLS: the principal all, a teacher their programmes'
  children (shared or not), a parent their own children's shared reports, the accountant and drivers nothing. Audit
  entity `incident` (ids only, never the narrative) is the principal's. Retention: the attendance period (deleted with
  the child's attendance after they leave). In the family export (shared reports). Guardian erasure blanks the
  acknowledgement comment and keeps the report (a welfare record of the child).
- **Permission slips and RSVP** (`src/domain/slips.js`, slice `slips`, collections `slips`, `slipReplies`). The principal
  (the whole school or programmes) or a teacher (their own programmes only) asks: title, details, an optional event date
  and calendar event, the kind (permission: Yes/No per child; RSVP: how many will attend, 0 to 10, and a note) and a
  reply-by date. A parent answers per child the request goes to and may change the answer until the reply-by date
  (inclusive); one answer per child (`slr-<slipId>-<studentId>`), the latest wins. Staff read a per-child table (yes /
  no / no reply, counts that add up), with the family's phone numbers as `tel:` links for no reply (no messaging-app
  links), and print it. The principal or the teacher who asked closes it. Parents' home shows requests awaiting their
  answer. Screen `#/slips`. RLS: the principal all; a teacher whole-school requests, their programmes' requests and their
  children's answers; a parent the requests that go to their children and their own children's answers; the accountant
  and drivers nothing. Retention: answers follow the attendance period; requests are kept (no child data). Answers are in
  the family export; guardian erasure blanks the answer notes.
- **Weekly menu** (`src/domain/menu.js`, slice `menu`, collection `menuWeeks`). The principal sets Monday to Saturday
  (morning snack, lunch, afternoon snack) for the whole school or one programme (a programme's own week replaces the
  school's for it), with allergen tags per item (milk, egg, nuts, gluten, soy, other). Parents see this week and next for
  their children's programmes on `#/menu`, and "Today's lunch" on home. The diary's meal entry starts with that day's
  menu item (the teacher can change it). Teachers and the principal see an allergy check: a **plain keyword match** of
  each child's allergy text against the day's allergen tags (for example "peanut" or "tree nut" against nuts). It is a
  prompt, not a safety check: it misses anything spelled differently and "other" matches nothing. RLS: staff except
  drivers, and parents. Kept under retention (no personal data).
- **Staff attendance and cover** (`src/domain/staff-attendance.js`, slice `staffAttendance`, collections
  `staffAttendance`, `coverAssignments`). Statuses present, half day, late (with the time) and absent; approved leave
  shows as on leave, and marking such a day present/half day/late needs a correction note. The principal marks or
  corrects any working day up to today (the earlier mark is kept in the row's history); every staff member checks
  themselves in for today (present, or late with the time), never over the principal's mark or on approved leave.
  Monthly sheet per staff member (the counts add up to the working days so far): the principal sees each day, the
  accountant counts only, both print it. Cover: the principal assigns a covering teacher per programme per day (not one
  who is away); the principal's home shows programmes without cover today, the covering and the absent teacher's homes
  show the cover. **Cover gives no access**: every policy uses `app.my_program_ids()`, so the covering teacher does not
  get that programme's register or diary (widening it safely needs date-bounded program ids in every policy; not built).
  Screens `#/staff-attendance` (principal's day and month, the accountant's month, everyone's My attendance). RLS: the
  principal and the accountant every attendance row (the accountant's screen shows counts only, but the rows include the
  principal's notes), other staff their own; cover the principal and the two teachers named in it. Kept under retention
  (an employment record; owner decision pending).
- **Privacy notice v5**: two paragraphs (incidents and accidents; permission slips and invitations) and the retention
  sentence; `app.consent_version()` is 'v5' and 0015 refreshes every `photo_consent_flags` row.
- Tests: `tests/w5-incidents.test.mjs`, `tests/w5-slips.test.mjs`, `tests/w5-menu.test.mjs`,
  `tests/w5-staff-attendance.test.mjs`, pgTAP `p5_*` in `supabase/tests/rls.test.sql`, seven permission-matrix read rows
  and nine action rows, `tests-supabase/w5.test.mjs`.

### Phase 6B: scheduled notices, staff circulars, contact-detail requests (schema v10, migration 0016)

One migration (`0016_scheduled_notices_circulars_contact_requests.sql`, applied to the cloud 08-Dec-2026), demo storage
key `montessori.db.v11`. The privacy notice stays **v5** (one sentence added about contact-detail requests; nobody is
asked to accept it again).

- **The accountant no longer reads staff attendance notes** (security fix of 0015). A trigger keeps
  `staff_attendance_days` (id, staff, date, status; no note, no history) in step with `staff_attendance`; the accountant
  reads that table and no `staff_attendance` row, and `my_snapshot` gives the accountant `staffAttendance` rows of
  `{id, staffId, date, status}` only. The demo does the same (`accountantRow`), so the monthly counts are the same in both
  modes.
- **Scheduled notices** (`sendAt`, an IST date and quarter hour in the future; "Send later" on Notices). The principal any
  audience, a teacher their own programmes; an urgent notice is never scheduled. A draft has no receipts, is shown under
  "Scheduled" (Edit, Cancel) to its author and the principals only, and RLS hides it, its title and its children from
  everyone else (`notice_students.draft_author`, kept by triggers, avoids a recursive policy). `cron-trips` (every 15
  minutes) now runs the step `noticesDue` = command `notices.sendDue` (system only): every due draft is sent once
  (receipts, `sentAt`, `createdAt` = the send time, `draftedAt` kept, an audit row) and pushed like a normal send; a
  rerun finds nothing. The demo runs it on load and when Notices opens. A cancelled draft is kept, marked cancelled.
- **Staff circulars** (audience `{scope:'staff', roles?}`; no roles = every active staff member but the sender). The
  principal only; never urgent; schedulable. Receipts per staff member in `notice_staff_receipts`
  (`nsr-<noticeId>-<staffId>`); staff read and acknowledge on Notices (now open to the accountant and drivers); the
  principal sees who has read. No family receipt and no push; parents never see one (RLS and domain). Kept like staff
  records: not in a family export, not under family retention, persist refuses deleting the receipts.
- **Contact-detail requests** (`src/domain/contact-requests.js`, slice `contacts`, collection `contactRequests`; screen
  `#/contact-details`). A parent asks to change their own phone, alternate phone or postal address (never the sign-in
  email, never a child's details), one open request at a time; the principal approves (the change goes through
  `people.updateGuardian`'s checks and audit, `cleanGuardianPatch`) or declines with a reason the parent reads. Audit
  rows carry field names, never values (entity `contactRequest`, principal-only). RLS: the parent their own, the
  principal all, nobody else. Deleted by `cron-daily` 90 days after the decision (`contactRequestsDue`, counted), in
  the family export, deleted on guardian erasure (which also blanks `altPhone` and `address`).
- Tests: `tests/w6-notices-schedule.test.mjs`, `tests/w6-circulars.test.mjs`, `tests/w6-contact-requests.test.mjs`,
  `tests/w6-staff-att-accountant.test.mjs`, pgTAP `p6_*` in `supabase/tests/rls.test.sql`, five permission-matrix read
  rows and four action rows, `tests-supabase/w6.test.mjs`.

### Phase 7B: staff-to-child ratio and an accessibility pass (no schema change)

`api.ratios.today({date?})` (principal only, read-only, on the shared surface so both modes have it) gives each programme's children from the register (present, late, absent, leave, **not marked**: never guessed as present; they add up to the enrolled count) and its adults from the staff attendance: a teacher present, on a half day or late counts; absent or on approved leave does not; **not marked** is shown and not counted; a cover teacher the principal has named is shown in the room they cover (and not in their own that day) and counts there once marked present. The card on the principal's home and `#/ratios` print "1 adult : N children" or plainly "No staff marked present"; there is no target or threshold (the owner's policy, not set). The same release fixes labels and names on the Phase 5/6 screens (incidents, slips, menu, staff attendance, contact requests, Today, notices' "Send later"): buttons that repeat on a row now say which row, table headers carry `scope`, allergen checkboxes say which day and meal, a form modal puts focus on its first field. Tests: `tests/w7-ratios.test.mjs`, `tests/w7-a11y.test.mjs` (text-level audit of rendered screens and the forms they open).

### Phase 7A: pick-up changes for one day, weekly lesson planner (schema v11, migration 0017)

One migration (`0017_pickup_changes_lesson_planner.sql`, applied to the cloud 08-Dec-2026), demo storage key
`montessori.db.v12`, privacy notice **v6** (families accept it again: pick-up changes are new data about the child).

- **Pick-up changes** (`src/domain/care.js`, slice `care`, collection `pickupChanges`; table `pickup_changes`). A parent
  tells the school about one school day, today or up to 60 days ahead: a late pick-up (expected time), an early pick-up
  (time), or someone else collects, who must be an active person on the child's pick-up list (the form lists only them
  and says to contact the school office for anyone new). Optional note (200 characters). One active change per child and
  day (domain and a unique index). The parent may withdraw it before the day; on the day itself they phone the teacher.
  The principal and the child's teachers read it on Going home (beside the child, with Mark seen, and "Coming up") and on
  the teacher's home ("N pick-up changes today"); drivers and the accountant never (RLS copies the care tables, with no
  driver branch). Purged with the attendance retention period, in the family export, the note blanked at the guardian's
  erasure, audit rows (entity `pickupChange`, principal-only, never the note). Parent screen: the "Pick-up changes" card on
  Absences & pick-up.
- **Lesson planner** (`src/domain/planner.js`, slice `learning`, collection `lessonPlans`; table `lesson_plans`; screen
  `#/planner` for teachers and the principal). A week is Monday to Saturday for one programme; items are child +
  presentation (+ optional day), id `pln-<week>-<studentId>-<presentationId>`, editable from two weeks back to four ahead.
  Suggestions come from `nextLessonsForClass`; the teacher adds or removes (planned items only). **Given** runs the
  existing `progress.record` command inside `planner.give` (the next status for the child, or the one chosen) and marks
  the item given with the progress event's id, so progress has one writer. Last week's items not given are offered on the
  next week's plan ("Plan this week", `carriedFrom`), never copied. Parents, drivers and the accountant never see plans.
  Plans are deleted with the observations category (staff working notes) and are in **no** export, the family's included:
  they are the teacher's working notes, and what was given is already in the exported progress records. `?print=1` draws a
  black-on-white A4 landscape week grid (`print.css` `.planner-grid`).
- Wraps 0016's `load_slice` (both collections loaded whole), `persist` (both deletable) and `my_snapshot` (changes from 30
  days back, plans from 56 days back). Permission matrix rows `pickup_changes`, `lesson_plans`, `request_pickup_change`,
  `see_pickup_change`, `plan_lessons`, `give_planned_lesson`. Tests: `tests/w7-pickup-changes`, `tests/w7-planner`, the
  pgTAP Phase 7A section, `tests-supabase/w7.test.mjs`.

### Performance (Phase 8A, migration 0018)

`npm run perf` (`scripts/perf-snapshot.mjs`, local stack only, after `npm run test:db`) adds a year of school life to the
local seed through `public.persist` — 150 children in 6 programmes, 138 guardians with sign-ins and consents, 15 staff,
every school day's attendance, 4 diary entries per child per day, pick-ups, 2 observations and ~3 progress records per
child per week, 3 plan items per child per week, 250 notices with ~20,500 receipts, incidents, slips, menus, staff
attendance and leave, medicines, pick-up changes, contact requests, two years of invoices and payments (311,000 rows; fake
data generated in the script, never written to `seed.sql`) — then times `my_snapshot()` per role (5 runs, median) inside
the database (`set local role authenticated` + JWT claims, as PostgREST does) and over HTTP, `load_slice` per slice, and
one command per heavy slice through the command function when `npm run functions` is serving. Run `npm run test:db`
afterwards. Measured on 08-Dec-2026 (MacBook, Colima):

| my_snapshot() as | rows | payload | in DB | over HTTP | target |
|---|---:|---:|---:|---:|---:|
| parent, 2 children | 994 | 0.3 MB | 170 ms | 186 ms | 400 ms |
| parent, 1 child | 625 | 0.2 MB | 145 ms | 141 ms | 400 ms |
| teacher (25 children) | 12,998 | 3.0 MB | 222 ms | 240 ms | 800 ms |
| principal | 76,023 | 17.7 MB | 940 ms | 1,058 ms | 1,500 ms |
| accountant | 26,624 | 4.1 MB | 305 ms | 286 ms | 1,500 ms |
| driver | 317 | 0.1 MB | 48 ms | 45 ms | — |

The snapshot met every target before any change and is not changed. `load_slice`, which every command runs first, did
not scale: care loaded every pick-up ever recorded (36,000 rows, 10 MB) and learning every lesson-plan item (23,000
rows, 9.5 MB), and each wrapper since 0009 copies the whole result again. Migration 0018 wraps it (the 0004–0017
pattern): pick-ups of the last 30 days (a pick-up is recorded at most 7 days late; all of them with `attendanceAll`, which
retention and the family export pass), plan weeks from 63 days back plus every plan of the `learningStudentId` child (all
with `learningAll`), and notice receipts built by one grouped join instead of a sub-query per receipt (same rows, same
shape; pgTAP compares them with 0017's). Indexes `pickups (date)` and `lesson_plans (week)`.

| | before (0017) | after (0018) |
|---|---:|---:|
| `load_slice` care | 489 ms, 10.1 MB | 19 ms, 1.1 MB |
| `load_slice` learning | 96 ms, 9.8 MB | 35 ms, 1.9 MB |
| `load_slice` messaging | 280 ms, 3.2 MB | 84 ms, 3.2 MB |
| teacher `pickup.record` (round trip) | 663 ms | 65 ms |
| teacher `observations.add` | 289 ms | 84 ms |
| parent `notices.markRead` | 314 ms | 179 ms |
| teacher `diary.add` (unchanged slice) | 110 ms | 106 ms |

The principal's snapshot was the largest: 17.7 MB, of which notice receipts (20,651, every family's read state of every
notice) and the latest progress per child and presentation (14,882) were most; under its target locally, but over a
phone connection the payload, not the database, dominates. Phase 9 (below) fetches those on first use instead.

#### Phase 9 (migration 0019, applied to the cloud 09-Dec-2026): a smaller sign-in snapshot for the principal and the accountant

For the principal and the accountant only, `my_snapshot()` (wrapping 0018's, now `app.my_snapshot_0017`) sends
`progressEvents`, `observations`, `photos`, `lessonPlans` and `noticeReceipts` as `[]` and names them in `deferred`, and
sends `diaryEntries`, `attendance` and `pickups` from 7 days back and `staffAttendance` from the 1st of the previous month
(IST business date), naming the first date in `windows`. `public.my_collection(name, from?, to?)` (SECURITY INVOKER,
`authenticated` only) returns one of those collections exactly as 0018's snapshot built it for the caller — same filters,
order and shape, RLS deciding — optionally limited to a date range for the dated four; pgTAP holds it equal to
`app.my_snapshot_0017()` for every role and name, and every other role's snapshot equal to it byte for byte. What any
role may read is unchanged. The real-app api (`src/api/remote.js` `ensure`, passed to `createSurface` as `need`) fetches
a deferred collection whole, or the missing dates of a windowed one, before a read computes with it; what it fetched
belongs to that one snapshot, so a refresh (after a write, a realtime nudge, tab focus) or a sign-out drops it and the next
read fetches again. The demo has everything (`need` is a no-op). The only home figure that read a deferred collection —
the principal's "notices awaiting acknowledgement" — comes from `summary.noticeAck` in the snapshot (`api.notices.awaitingAck()`);
the retention page's photo count from `api.photos.stored()`. `npm run perf -- --breakdown` prints each role's bytes per
collection and the first `my_collection` call per name. Measured on 08-Dec-2026 (same machine, same year):

| my_snapshot() as | before: bytes / gzip | after: bytes / gzip | before: db / http ms | after: db / http ms |
|---|---:|---:|---:|---:|
| principal | 17.7 MB / 780 KB | 3.4 MB / 156 KB | 910 / 956 | 831 / 847 |
| accountant | 4.1 MB / 176 KB | 0.97 MB / 53 KB | 233 / 253 | 268 / 233 |
| teacher (unchanged) | 3.0 MB / 153 KB | same | 199 / 232 | 193 / 220 |
| parent, 2 children (unchanged) | 0.31 MB / 23 KB | same | 166 / 171 | 152 / 164 |
| driver (unchanged) | 0.09 MB / 7 KB | same | 43 / 42 | 40 / 40 |

The database time barely moves: 0019 wraps 0018's snapshot, which still builds every collection; the gain is the
payload. First `my_collection` call as the principal (http ms / db ms / bytes / gzip): progressEvents 81 / 53 / 3.8 MB /
228 KB; noticeReceipts 62 / 52 / 2.8 MB / 96 KB; observations 24 / 15 / 1.8 MB / 110 KB; lessonPlans 18 / 11 / 1.4 MB /
55 KB; diaryEntries whole 48 / 30 / 3.1 MB / 80 KB (a single day is a few KB); attendance whole 17 / 12 / 0.9 MB; pickups
whole 14 / 9 / 0.8 MB; staffAttendance whole 17 / 11 / 1.0 MB; photos (none in the perf year) 3 ms. The accountant's
noticeReceipts 62 / 49 ms, staffAttendance (date and status only) 10 / 7 ms, 0.43 MB.

### Phase 10: bus positions from the school's GPS tracking server (migration 0020, applied to the cloud 09-Dec-2026)

Demo storage key `montessori.db.v13` (returning visitors get Bus Route 1 with its bus GPS name; the demo itself has no
server to read a GPS device, so it shows no bus GPS line).

Every bus already carries a GPS device that reports to the school's tracking server, and each bus has its own login
there (until now handed to parents). The app now reads each tracked bus's position **server-side** and feeds it into
the running trip, so parents see their own child's bus in the app (existing RLS: the route plus live `bus_live`
consent) and the shared logins can be withdrawn. Which software that server runs is not known yet: everything is built
against a documented **mock provider**, and the real server becomes one small adapter once it is identified.

- **Route config** (`setup.saveRoute`, Setup > Bus routes > Edit route > Bus GPS): optional `route.gps = {key,
  deviceRef}`. `key` (`/^[A-Z0-9_]{1,20}$/`) names the function secrets `GPS_<KEY>_USER` / `GPS_<KEY>_PASSWORD`;
  `deviceRef` (≤ 64) is the bus on the server when one login sees several. Two open routes never share a key (also
  checked when a closed route is reopened). The login itself is never in the app or the database. Seed: route-1 is
  `BUS1`.
- **`transport.recordGpsPositions(tripId, fixes, status)`** (`functionOnly: 'cron-daily'`, system persona only; POST
  /command refuses it): the trip must be active, not simulated, on a route with `gps`. Fixes older than 5 minutes when
  read are dropped and counted (a device that stopped reporting); the rest go through `recordPositions`, so stop events
  and nearing/arrived pushes are exactly a phone fix's, and the "not newer than the last fix" rule merges the device
  with the driver's phone. The trip gets `gps: {lastAt, checkedAt, error}` with `error` one of `no_login`, `auth`,
  `unreachable`, `bad_response`, `stale` (short codes, never a server's message). `lastAt` is the newest usable fresh
  position the device sent, also when the phone's newer fix made it redundant, so a working device never looks silent.
- **cron-daily step `gps`** (only when asked, never in the full daily run; job `cron-gps` every minute, body
  `{"steps":["gps"]}`; body `gpsRounds` 1–4, default 4): rounds 15 s apart, stopping early when no tracked trip runs,
  no round after 46 s and no read past 50 s. Each round lists the active, real trips on open routes with `gps`, reads
  every bus at once (`_shared/gps-providers.js`), then records each trip on its own (one failure never stops the
  others). Secrets `GPS_SERVER_URL`, `GPS_PROVIDER`, `GPS_<KEY>_USER`, `GPS_<KEY>_PASSWORD`; a missing login is
  `no_login` with no request; an unknown `GPS_PROVIDER` is `bad_response` for every trip and a step error. The report
  counts per round (trips, accepted, rejected, stale, invalid, stop events, skipped, errors by code): never a key, an
  address or a credential. The rounds live in `_shared/gps-job.js` (node-tested with a fake clock and fetch).
- **Adapter rules** (`readLatest({provider, baseUrl, user, password, deviceRef})`): https only (plain http only to
  127.0.0.1, localhost, host.lima.internal), no credentials in the address, `redirect: 'manual'` (a redirect is an
  error), 10 s timeout, 256 KB cap, every field checked (finite lat/lng in range, ISO time with a zone, accuracy 20 m
  when absent, never below 0; a bad element is dropped and counted), the newest 100 kept. 401/403 → `auth`; network,
  timeout or 5xx → `unreachable`; anything else unexpected → `bad_response`. Provider `mock` (`scripts/mock-gps.mjs`,
  port 54398): `GET <base>/positions[?device=<ref>]` with HTTP Basic auth, answer a JSON array of
  `{lat, lng, accuracy?, ts}`.
- **Who sees what**: the principal's fleet card and the driver's trip screen show "Bus GPS: last position HH:MM" or the
  plain-words error; with the bus GPS working, the driver's "Tracking is OFF" alarm becomes a warning. The principal's
  home lists, under Needs attention, an active trip on a GPS route with an error or no device position for 5 minutes.
  Parents see nothing new except the bus moving (`tripOut` and `parentView` leave `gps` out for parents and teachers;
  the trip row itself, read under the unchanged RLS, still carries the short codes and times, and route rows the key).
  The demo has no server: no bus GPS line there.
- Tests: `tests/w10-gps.test.mjs` (route config, the command, the adapter with a fake fetch, the step's rounds);
  `tests-supabase/w10-gps.test.mjs` (the mock server, one run with `gpsRounds: 1`, a parent of the route sees the trip
  move and a parent of route 2 nothing, a wrong login, untracked and ended trips, the login in no response or row);
  pgTAP `p10_*` (the job, its body and schedule).

The go-live handoff for the school — click-by-click, from creating the Supabase project to installing the app on
an iPhone — is **[docs/GO-LIVE.md](docs/GO-LIVE.md)**. This section is the technical summary.

### Architecture (one implementation of the rules)

- **Mode is bound to the entry HTML.** `app/index.html` loads `app/config.js` (public values only:
  `{supabaseUrl, supabaseAnonKey, vapidPublicKey, gatewayMode, appVersion}`), then the same `src/ui/app.js`.
  `src/api/index.js` exports `api = window.__APP_CONFIG__ ? await createRemoteApi(...) : demo api`: the demo never
  loads `remote.js` or supabase-js, the real app never loads the seed. A test asserts the root page and `src/ui/**`
  never mention the app config, a Supabase URL or `remote.js`.
- **Writes**: every write is a command in `src/domain/commands.js` (`slice`, `authorize`, `run`). The demo runs it inside
  `storage.commit()`; the real app posts `{name, args}` to the `command` Edge Function, which runs the **same**
  registry: load the slice (`public.load_slice`) → read the caller's role from `app_users` (never from JWT claims) →
  `authorize` → domain `run` → `public.persist(slice, expectedRev, changes)` in one transaction. If another writer
  committed the slice meanwhile, persist raises `CONFLICT` and the command is re-run on fresh data (jittered
  backoff, up to 25 attempts). Receipt/invoice/voucher numbers therefore come from the latest counters and are
  contiguous and never reused — 20 simultaneous payments get 20 consecutive numbers (tested). No SEQUENCE
  (sequences leave gaps); `UNIQUE` on receipt, invoice and voucher numbers as a second guard. Transport is guarded
  per route, so two buses never conflict.
- **The domain code runs unchanged in Deno**: `node scripts/sync-domain.mjs` copies `src/domain/*.js` (and
  `src/store/schema.js`) to `supabase/functions/_shared/`; `--check` (and the acceptance run) fails on any drift.
  **Edit `src/domain/`, never the copies, then run `npm run sync-domain`.**
- **Reads**: `public.my_snapshot()` (SECURITY INVOKER) returns the Phase 1 `Db` shape built under the caller's RLS —
  it cannot contain more than RLS allows. Windows: attendance 60 days, diary 30, trips 7 (events only, no positions).
  The same read functions as the demo run over it, so screens are unchanged. The snapshot is refetched after each
  own write (not after a GPS fix), on realtime nudges (messages, notices, invoices, payments, observations, reports;
  debounced 500 ms) and on tab focus. Trips are not nudges: the bus screens follow the trip feed and read the route's
  trips fresh (`activeTrip`, `parentView`, `trips`).
- **Schema**: each entity is a JSONB `doc` (the Phase 1 shape) plus GENERATED key columns for RLS/indexes/uniqueness.
  Kept apart from the docs: health notes (`student_health`), staff phone/email (`staff_contacts`, admin only),
  guardian links (`student_guardians`, the RLS truth), trip hysteresis state (`trip_state`) and positions
  (`trip_positions`). `audit_log` is append-only for every role, including the service role (trigger + grants).

### Absences and pick-up (schema v4, migration 0009)

Slice `care`: `leave.request` / `leave.withdraw` (a parent, own child; from today, at most 31 days, no overlap),
`leave.markSeen` (teacher, principal), `pickup.addContact` / `pickup.removeContact` (the family or the principal; at most
6 people per child, phone stored as `+91-XXXXX-XXXXX`, removal blanks the number), `pickup.record` (teacher, principal;
one row per child and day, id `pck-<date>-<studentId>`; up to 7 days late with the time collected; someone not on the
list needs a note and is audited; kind `bus` = went home on the school bus, only for a child with a route). An absence
never marks attendance: the register pre-ticks "On leave" and the teacher saves. `diary.addMany` (slice classroom) writes
the same diary entry for every ticked child of one programme, all or none (a meal may give `overrides: {studentId: {ate}}`).
`diary.correct` / `diary.remove` (the author within 24 hours, the principal always; audited; a correction keeps the
earlier data in `history`, a removal deletes the row). `observations.remove` and a changed `studentId` in
`observations.edit` apply only to an unshared observation with no live photo.
The three tables read like the diary (RLS below); retention deletes them under the attendance period after a child
leaves; the family export includes them; a guardian's erasure blanks the absence reasons they wrote.

### Parent "Today at school" and the diary's "This week" (Phase 5, no schema)

`#/today?student=&date=` (parents only; the route table excludes everyone else and the screen refuses staff) gathers one
child's day into a single timeline from reads the parent already has: the register (or the absence they reported), the
diary including "please send" with its status, shared observations (photos only through `api.photos.blob` and only while
`photos.consentStatus` allows), the pick-up log, today's bus events, medicine doses and notices sent that day. A date
picker goes back (never forward), a switcher covers siblings, a student id that is not the family's falls back to their
first child, and a failing source is named in a quiet note while the rest is shown. The parent diary gains a "This week"
view (`#/diary?view=week`): Monday to Saturday of the chosen week, one line per entry, each day linking to its Today page.
Tests: `tests/w5-ui.test.mjs`.

Under every shared observation, parents (Today and Learning) see one short "How to help at home" tip for the observation's
classroom area, picked from the observation id by the pure `src/domain/home-tips.js` through `api.learning.homeTip` (nothing
stored; staff screens and the printed report are unchanged). Tests: `tests/w6-home-tips.test.mjs`.

### Offline register (Phase 6A, real app, no schema)

A register saved on patchy classroom data is not lost: when `attendance.mark` gets no answer twice (`OFFLINE`), the
real app keeps it in the page's IndexedDB (`montessori.offline.v1`, `src/api/offline-queue.js`; never the service
worker, which still stores no children's data) as `{requestId, name, args, queuedAt, by}`, where args are the date and
`{studentId, status}` pairs only (any other field is dropped before the first attempt, so a resend is the same request).
It is sent later with the same request id, in queue order, on the `online` event, when the app opens signed in, when the tab becomes visible and on
"Send now"; a new mark made while older ones wait goes behind them. A refusal (any coded error except the short-lived `OFFLINE`, `UNAUTHENTICATED`, `CONFLICT` and `RATE_LIMITED`, which keep it waiting) moves
the item to "Could not send" with the server's reason, is never retried automatically and can be discarded; items
queued under another sign-in are dropped, not sent. Sign-out deletes the queue and first asks, saying how many marks
would be lost. Only `attendance.mark` is queued (`QUEUED_COMMANDS`): every other command, money included, keeps the
retry-once-then-error behaviour. Screens reach it only through `api.sync` (`pending`, `failed`, `sendNow`, `discard`,
`unsent`; always empty in the demo); the register marks waiting rows "Saved on this phone — waiting to send" under a
banner with the count and "Send now". If IndexedDB is unavailable the queue lives in memory until the page closes.
Tests: `tests/w6-offline.test.mjs`.

### Access model (RLS)

`anon`: nothing. `authenticated`: SELECT only, by role — admin all; accountant all but health notes; teacher own
programs' children, their guardians, threads, attendance, diary, no fees, no trips; driver own routes' children
(no health notes), own trips, nothing else; parent own guardian row and own children's names, and — **per child, only
with current `app_account` consent** — their invoices/payments/refunds/credits, notices/threads, attendance/diary and
routes, and trips/positions of those routes **only for a child with live `bus_live` consent**. Children's
boarding/drop-off events live in `trip_child_events` (a parent sees only their own child's), the student lists of
targeted notices and receipts in `notice_students` / `notice_receipt_students`, and calendar events by program
(migration `0003_audit_fixes.sql`). The one client write is `push_subscriptions` (own rows). Only `public.my_snapshot()` is
executable by users; `load_slice`/`persist` are service-role only; the only SECURITY DEFINER function is the
auth trigger that links a sign-in to a staff record by exact email **once the mailbox is confirmed**. pgTAP
(`supabase/tests/rls.test.sql`) asserts all of this, plus "no other definer functions", "no views without
security_invoker", append-only audit, unique receipt numbers, stale-rev rejection and the cron jobs.

### Sign-in, linking, consent (DPDP)

- **Email OTP** (6-digit code; template `supabase/templates/otp.html`, the same must be set in the dashboard).
  `api.auth.status()` → `state: 'signedOut' | 'unlinked' | 'pending' | 'active' | 'revoked' | 'withdrawn' | 'demo'`.
- **Parents** link with a single-use **invite code** (principal/accountant issue it; stored as SHA-256 only;
  14-day expiry; bound to one guardian; the redeemer must also enter one child's date of birth; failed attempts are
  audited and limited to 5 per hour per sign-in, and a code locks after 5 wrong dates of birth from any sign-ins).
  **Staff** are linked automatically when they first confirm the email on their staff record (email confirmation must
  stay ON: `enable_confirmations` locally, "Confirm email" in the dashboard); a password set on that address before it
  was confirmed is voided at confirmation. Revoking a user or withdrawing app consent cuts access on the next request.
- **Consent** per (guardian, child, purpose, notice version) for `app_account` (required), `push`, `bus_live`, `photos`
  (all optional and never pre-ticked; the sign-up screen asks photos per child when a parent has several), notice v3, with the
  SHA-256 of the notice text the parent saw and the evidence `invite_code+child_dob+email_otp`. Withdrawal is live
  (RLS evaluates consent at query time); withdrawing `app_account` disables the account and opens an erasure request.
  Until `app_account` is given for a child the server neither returns that child's data nor runs parent commands for
  them (only consent itself, invite redemption and the data export). A parent can download their own data
  (`api.admin.dataExport(ownGuardianId)`: children, fees, messages, attendance, diary, the children's boarding/drop-off
  events, sign-in links, invites, erasure requests, reminders, push devices (service only), payment orders and raw
  import rows). The principal can export or erase any guardian: name, phone, email, relation, the guardian's own
  messages, their columns in import rows, their sign-ins (deleted), push devices and payer details in stored gateway
  events are erased; fee records, the children's school records, staff messages, consent records and audit rows are
  kept, and the erasure request records both lists. The request stays `cleanup` until the sign-in deletion and gateway
  scrubbing succeed (cron-daily retries them), then `done`. Exports and invites are audited.

### Administration (principal) and My account

- **Password is optional**: the emailed code stays the default sign-in. Anyone can set or change a password under **Account**
  (`api.auth.setPassword`, at least 8 characters), use it from the sign-in page (*Use a password*), and reset it with an emailed
  recovery code (*Forgot password*). The principal never sees or sets anyone's password.
- **Two-step sign-in (TOTP)** for the principal and accountant: set up under Account (the key and the `otpauth://` link are shown
  as text, no QR library), then every sign-in needs the app's 6-digit code. `src/api/totp.js` is the pure RFC 6238 implementation
  (WebCrypto, runs in browsers and Node 20+). A principal or accountant who has set it up sees only the two-step screen until the
  code is entered (`api.auth.status()` → `state: 'two_step_required'`; `'blocked'` for a blocked account).
- **Administration** (`#/admin`, principal): *Accounts* (block / unblock, sign out everywhere, change sign-in email, invites, reset
  two-step), *Oversight* (sign-in activity, change history, who can see a child, the permission matrix), *Data requests* (the DPDP
  desk: parents file export / erasure / correction requests under Account; the principal answers; closing needs an answer and is
  final; an erasure request closes by itself when the erasure has finished), *Announcement* (one plain-text banner, 280
  characters, shown to everyone) and *Two-step policy*. Sign out everywhere, a block, an email change and a two-step reset end
  the person's sessions at once: a session cutoff makes every older access token read nothing. The permission matrix's
  reading rows are checked against the database (generated pgTAP, `supabase/tests/permissions.test.sql`); its action rows are
  checked against the command registry's authorize (`tests/admin-domain.test.mjs`) and the denied ones of the teacher and
  the aal1 principal are sent to the command function (`tests-supabase/admin.test.mjs`).
- **In the demo** the same registry commands and domain reads run, with these stand-ins (all cleared by *Reset to demo data*):
  a password is a per-persona SHA-256 in `sessionStorage` (`montessori.demo-password.v1`; recovery by email is real-app-only);
  two-step is real TOTP against a per-persona secret in `sessionStorage` with a **demo authenticator** panel showing the live code;
  a block is a flag in `localStorage` (`montessori.accounts.v1`) that the persona switcher honours; sign-in activity is the persona
  switches made in this tab.

### Payments (Razorpay test mode)

`pay-create-order` computes the amount from current invoice balances (a client amount can only lower it, ≥ ₹100;
≤ 10 order attempts per user per hour, counted atomically before the gateway call; a unique receipt per order) → Razorpay Checkout (the one external script, loaded only on the real app's pay screen)
→ `pay-verify` (HMAC of `order_id|payment_id`, constant-time; amount re-read from Razorpay) → the single idempotent
ledger step `fees.recordGatewayPayment` (allocation recomputed at capture; anything not owed becomes credit; a
captured amount that differs from the order is recorded and flagged). The webhook (`rzp-webhook`, signature over
the raw body, each event id stored once so replays are no-ops) and `pay-status` (on tab focus, if the browser closed
before verify) use the same step, so a capture is never recorded twice. Dashboard refunds arrive as `refund.*`
events and are booked only once the gateway has **processed** them (pending waits, failed never books), split across
the payment's allocations (largest first), then its unused credit, then invoices that its credit was later applied to;
a refund that arrives before its capture is held `pending` and applied when the capture lands; a refund already
recorded by hand with the `rfnd_…` id as reference is not booked again (and vice versa). A gateway capture cannot be
cancelled in the app — the money goes back only as a refund. An event stored but never processed is picked up by
its redelivery or by the daily job. Receipts of test-mode payments are stamped
**TEST MODE — NO MONEY MOVED**; the demo's mock payment is refused by the server. Settlement reports (CSV from the
Razorpay dashboard) are imported idempotently (a line that conflicts with a stored one is rejected, not skipped) and
joined to the ledger with unmatched rows listed on both sides, a payment settled more than once flagged, payment
lines checked `gross = net + fee + tax`, refund lines `debit = refund + fee + tax`, and net to bank after refunds.
The payment functions refuse to work if the key prefix (`rzp_test_` / `rzp_live_`) disagrees with `APP_GATEWAY_MODE`.

### Live bus, alerts, daily job

- The driver's phone posts each GPS fix as `transport.recordPosition` (a backlog after a dead zone as
  `transport.recordPositions`, up to 50 per request); events (nearing/arrived/departed) are derived **on the server**
  by the hysteresis code, only for stops in visiting order (pickup: seq; drop: scheduled drop times when every stop
  has one). Leaving a stop tells the next stop's families it is next. A drop trip ends only with every child marked
  and the driver's "bus checked: no child on board" tick (recorded on the trip). Parents receive positions and trip events through Realtime
  `postgres_changes`, authorized by RLS per subscriber (tested: a parent of another route, or one who withdrew
  `bus_live`, receives nothing).
- **Web Push** (VAPID, aes128gcm) after each commit to guardians with `push` consent **for the child concerned, at
  the current notice version** (plus `bus_live` for bus events): bus nearing/arrived at their child's stop,
  boarded/dropped/absent, payment received, important notices, fee reminders. Only https endpoints of the known push
  services are contacted (no redirects, 10 s timeout); any other subscription is deleted, as is one answering 404/410
  or failing 5 times. iOS needs the app added to the Home Screen (16.4+).
- **`cron-daily`** (pg_cron 08:00 IST → pg_net, secret from Vault): fee reminders at T−3, due day, +7, +14 of the
  effective due date (claimed atomically, marked sent only after delivery, a failed push retried by the next run; in-app
  list = `api.reminders.list()`), the late-fees-due list (computed, **never applied automatically**; the accountant
  applies them in one batch with `api.fees.applyLateFees`), retries of gateway events that errored, are pending or were
  left unprocessed, ending trips left running > 3 h (also every 15 minutes: job `cron-trips`, body
  `{"steps":["trips"]}`), ending a forgotten trip whose route is finished (last stop left and every child marked: a
  drop 30 min after its last stop or with no fix for 20 min, a pickup 60 min after its last stop), counting trips with
  no fix for 20 min (and those with children not marked), pruning positions older than 30 days, counting expired
  invites, and pruning request ids (7 days). Every list is read page by page (no 1000-row cap).
- **Bus GPS devices** (Phase 10, migration 0020): on a route with `gps`, the job `cron-gps` (every minute, cron-daily
  step `gps`) also reads the bus's own GPS device from the school's tracking server and records it through
  `transport.recordGpsPositions`, the same rules as the phone (stop events, pushes, merge by time). The trip's `gps`
  status is shown to the principal and the driver. Details in the Phase 10 section above.
- Phone limits: a web app cannot track in the background and iOS pauses it when the screen locks — keep the screen
  on (Wake Lock), dashboard-mounted phone, app installed. On a route with bus GPS the device covers those gaps.

### Data import from the previous system

CSV (Excel → Save As CSV): the browser parses (`api.import.parseCsv`), the user maps columns (suggested by
`api.import.suggestMapping`), then `stage → preview → commit`. Children rows are checked strictly (dates day-first,
phones normalised to `+91…`, programs must exist, stops resolved by name), duplicates by admission number against
the app and within the file (a conflicting duplicate is quarantined, never guessed; an existing child whose status,
transport or guardians differ is a conflict, not a duplicate), siblings share one guardian (matched by phone/email;
every phone/email of a guardian must point at the same person, a name clash is quarantined, and a newly seen phone or
email of a matched guardian is kept as an alias and saved where the guardian had none). A row with more fields than
headers (an unquoted comma) is quarantined. Opening balances are keyed by student, academic year and installment. Fees rows become one **"Opening balance (carried from previous
system)"** invoice per student per installment; historical receipts are not recreated. Every report carries
`inputRows = ok + quarantined + duplicate` and `Σ opening balances imported = Σ source outstanding`; re-importing the
same file marks every imported row `duplicate (batch …)`. Mapping presets use generic names only.

**Staff from a CSV** (principal only; `#/import/staff`, linked from Staff, classes & routes and from the import tabs;
both modes): columns First name, Last name (or one Name column), Role (principal/teacher/accountant/driver), Email,
Phone, Classes (teachers only, by class name, `;` or `|` between several). `api.setup.previewStaffCsv(text)` checks
it with nothing written; `setup.importStaff(text)` (slice `setup`) previews the same text again on the server and adds
each `ok` row through `saveStaff`, so the email, role and class rules are the Staff form's. Everyone except a driver
needs an email; an email already on the staff under the same name and role is a duplicate, under another name or role
(or a parent's email) a conflict; repeats in the file follow the children import's rule. `inputRows = ok + duplicate +
quarantined`. The rows travel inside the command and are **not** staged in `import_rows` (the accountant reads that
table; staff contacts are the principal's only). **No passwords are made**: each person signs in with the email and
an emailed code, and `app.link_new_auth_user` links that first sign-in to the staff record and role.

### First run of a new project

After `supabase db push`, the database is empty. Create the school profile, academic year(s), programs, fee heads,
staff (at least the principal, with the email they will sign in with) and optional bus routes in one step:

```sh
cp supabase/first-run.example.json first-run.json        # gitignored: holds the school's real details
# edit first-run.json, then:
node scripts/first-run-sql.mjs first-run.json > first-run.sql
# Supabase dashboard → SQL Editor → paste first-run.sql → Run (once; a second run fails with CONFLICT and changes nothing)
```

The generator validates everything with the app's own checks before printing SQL; the SQL goes through
`public.persist()` like every other write and links any staff sign-in that already exists (confirmed mailbox only).
Every staff member, drivers included, needs an email: it is how they sign in. Fee structures,
families and opening balances are then added in the app (or by CSV import).

### Develop and test locally (Docker / Colima, Supabase CLI)

```sh
supabase start                                   # first time pulls the images
supabase db reset                                # migrations + generated seed (6 fake sign-ins, see below)
node scripts/mock-razorpay.mjs --write-env       # once: invents LOCAL test secrets in supabase/.env.local (gitignored)
                                                 # (an older .env.local needs PUSH_TEST_ORIGINS=<RAZORPAY_API_BASE> added)
node scripts/mock-gps.mjs --write-env            # once (Phase 10): adds GPS_SERVER_URL, GPS_PROVIDER=mock and an invented
                                                 # BUS1 login to supabase/.env.local, each only if absent; before functions
npm run functions                                # supabase functions serve --env-file supabase/.env.local
supabase test db                                 # pgTAP: RLS matrix and ledger guards
npm run test:supabase                            # Edge Function HTTP tests + realtime test (starts the mock gateway)
npm run e2e                                      # money scenarios → reconcile() on the snapshot + SQL second path
```

Local sign-ins (OTP arrives in Mailpit, http://127.0.0.1:54324): `principal@`, `teacher-pa@`, `accountant@`,
`driver1@`, `parent-siblings@`, `parent-bus@example.com`. `npm run e2e` also prints two unredeemed invite codes.
The mock gateway listens on port 54399; Docker reaches it at `http://host.lima.internal:54399` (Colima; use
`host.docker.internal` otherwise) via `RAZORPAY_API_BASE`. After editing `src/seed/seed-data.js` run
`npm run seed-sql`; after editing `src/domain/` run `npm run sync-domain`. After adding, removing or renaming an
import on the start-up path run `npm run modulepreload` (it rewrites the `<link rel="modulepreload">` lists in both
entry pages from the import graph; a test fails while they are out of date).

Start-up on slow phones: Leaflet is loaded by `src/ui/map.js` on the first map, not by the entry pages. The real
app registers `app/sw.js` at start-up; it keeps a network-first copy of the app's own files (never school data, which
comes from other origins the worker does not touch) so the app still opens on patchy data. Bump `VERSION` in
`app/sw.js` to drop every stored copy.

For `app/` against the local stack, put the local URL and anon key in `app/config.local.js` (gitignored; loaded on
localhost only).

### api errors

Every `api.*` call rejects with `ApiError {code, message}`: the Phase 1 codes (`NOT_ALLOWED`, `NOT_FOUND`,
`VALIDATION`, `INVALID_AMOUNT`, `OVERPAYMENT_NOT_ALLOWED`, `INVOICE_LOCKED`, `NOT_WORKING_DAY`, `STORAGE_CORRUPT`,
`STORAGE_QUOTA`) plus, in the real app, `UNAUTHENTICATED` (sign in again), `CONFLICT` (too many simultaneous
writers; nothing saved), `OFFLINE` (the server could not be reached or did not answer in time — nothing may have
been saved; check and retry), `RATE_LIMITED`, `GATEWAY` (payment provider problem) and `INTERNAL`. Real-app-only
features called in the demo reject with `NOT_ALLOWED` and a message saying so. In the real app every `/command` call
must carry a request id (400 without one), bound to its arguments (409 if reused with others) and replayed only to a
caller who still has access: an unanswered write is retried once with the same id, and the server returns the stored result for a
repeated id, so a retry never records a payment or refund twice; a write that was saved is not reported as failed
when the refetch afterwards fails. Business dates ("today") are IST on every device.

### Dependencies

None in node. Inside the Edge Functions (Deno) exactly one: **`npm:web-push@3.6.7`** (VAPID signing and aes128gcm
payload encryption; hand-rolling RFC 8291 is ~200 lines of crypto). The browser uses the vendored
`vendor/supabase/supabase-js.esm.js` (see its `VERSION`) and Razorpay's Checkout script, which cannot be self-hosted.

### Costs and limits (verify current pricing before go-live)

Supabase Free: 500 MB database, 5 GB egress, 500k function calls, Realtime 200 concurrent; **it pauses after 7 days
without activity and has no backups** — move to Pro (from $25/month; `docs/COST-CASE.md`) **before real families are
onboarded**. A plain `supabase db dump` writes table definitions only, no rows: back up with `scripts/backup.sh`
(schema + all rows including `auth.users` + roles, in an encrypted disk image; `docs/GO-LIVE.md` step 15), weekly
during a pilot. Photos (Storage) are in no dump and in none of Supabase's daily backups. Expected use for ~70 children: ~60k function calls and ~10 MB of positions
per month after pruning; the Phase 10 job `cron-gps` adds one cron-daily call a minute (about 45k a month, most of
them a single quick look when no bus is running). Razorpay: no setup fee, about 2% + GST on cards/netbanking (UPI often 0% — check the
pricing page); settlement T+2; live mode needs the school's registration documents (KYC). SMS/WhatsApp alerts are
not built (DLT registration and per-message cost); phone OTP likewise — the school's call. Project region: Mumbai
(ap-south-1).

## Data protection (DPDP Act 2023)

The repository holds no personal data: every record is fabricated, and `npm run scan` fails if a surname is outside
the fake allow-list, a phone or email is not in the fake pattern, an Aadhaar-like / mobile-shaped number or the previous
vendor's or hospital's name appears, a published file other than the real-app api makes a network call, or anything that looks like
a key or secret (JWTs, Supabase secret keys, Razorpay key + secret, private keys) or a `.env` file would be committed.

The real app minimises data (no Aadhaar, no addresses — stop names only; photos only with per-child consent, one child
per photo, in a private bucket, deleted when consent is withdrawn or per the retention period; health notes visible to the
principal, the child's teacher and parents only; staff phones to the principal only; positions are the bus's and are
kept 30 days), records consent per purpose, audits every write, and supports access (export) and erasure
(erasure of the guardian's details, messages, sign-ins, devices and raw import/gateway copies, keeping the legally
retained fee ledger; what is kept is recorded on the request). Retention defaults (fee ledger 8 years; messages, diary,
attendance 1 year after a child leaves; positions 30 days; audit log for the life of the system) and the DPDP Rules
timeline must be confirmed by the school's legal adviser.

## Known limitations

- **Demo only**: the demo keeps everything in one browser's `localStorage`; simultaneous writes from two tabs are
  not atomic and `api.getDb()` returns the whole (fake) document. The real app has neither limit (server
  transactions; RLS-scoped snapshot).
- **Map tiles** come from `tile.openstreetmap.org`, whose policy allows light demo use only: production must
  self-host tiles or use a tile provider (e.g. MapTiler's free tier). Tile requests carry map coordinates only.
- **Settlement CSV columns** follow the dashboard export as documented; verify against a real export before go-live.
- **Background tracking** is impossible for a web app (see Live bus). Demo photos from a chosen file live in one
  browser only (a different browser or a reset shows "not stored in this browser"). Out of scope: video, staff
  attendance, admissions CRM, SMS/WhatsApp, multi-language, XLSX import (save as CSV).
