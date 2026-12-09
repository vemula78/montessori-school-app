// Entity typedefs, schema version and the empty database shape.
// Conventions: ids are prefixed strings; money is integer paise; dates are 'YYYY-MM-DD';
// timestamps are ISO-8601 UTC strings ('2026-10-02T07:42:00.000Z').

export const SCHEMA_VERSION = 11; // v2 (Phase 3): learning collections, consents in the document, students.leftOn, school.retention
// v3 (administration): dataRequests (the data-rights desk), school.announcement
// v4 (care): leaveRequests, pickupContacts, pickups
// v6 (staff leave): leaveTypes, staffLeaveRequests, leaveAdjustments
// v7 (batch 2): medAuthorisations, medDoses (medication), staffDocuments; notices.urgent and receipt.calledAt/calledBy (no new list)
// v8 (Phase 4): enquiries (admissions), inventoryItems, inventoryMovements; programs.capacity, diaryEntries.receivedAt/receivedBy (no new list)
// v9 (Phase 5): incidents, slips, slipReplies, menuWeeks, staffAttendance, coverAssignments
// v10 (Phase 6B): noticeStaffReceipts (staff circulars), contactRequests; notices.sendAt/sentAt/cancelledAt (scheduled), guardians.altPhone/address
// v11 (Phase 7A): pickupChanges (a family's pick-up change for one day), lessonPlans (the weekly lesson planner)
// v5 (wave 2): evaluations (annual Progress Report), signatures, noticeFiles; students.level/levelAy, healthAlerts; school
//     settings (reportFooter, directorName, privacyContact, officeHours, upi)

/**
 * @typedef {{graceDays:number, mode:'flat'|'perDay', amountPaise:number, capPaise:number|null, shiftDueToWorkingDay:boolean}} LateFeeRule
 * @typedef {{photosMonthsAfterLeaving:number|null, diaryMonthsAfterLeaving:number|null, observationsMonthsAfterLeaving:number|null,
 *   attendanceMonthsAfterLeaving:number|null, messagesMonthsAfterLeaving:number|null}} Retention
 *   Whole months, or null = the school has not decided (nothing is deleted for a category whose period is null, except photos
 *   which the server always enforces once a period is set).
 * @typedef {{text:string, tone:'info'|'warn', until:string|null, setBy:string, setAt:string}} Announcement
 *   The school-wide banner: plain text, at most 280 characters; until = last day it shows (null: until cleared).
 * @typedef {{name:string, address:string, phone:string, weeklyOffs:number[], currentAcademicYearId:string|null,
 *   invoicePrefix:string, receiptPrefix:string, refundPrefix:string, lateFeeRule:LateFeeRule|null, retention:Retention,
 *   announcement:Announcement|null, reportFooter?:{address:string, phones:string[], email:string, website:string}|null, directorName?:string|null,
 *   privacyContact?:{name:string, role:string, email:string}|null, officeHours?:{start:string, end:string, days:number[]}|null,
 *   upi?:{vpa:string, payeeName:string}|null}} School
 *   The v5 settings are entered by the principal (src/domain/school.js); null until set.
 * @typedef {{id:string, label:string, startDate:string, endDate:string}} AcademicYear
 * @typedef {{id:string, name:string, ageRange:string, teacherIds:string[]}} Program
 * @typedef {{id:string, firstName:string, lastName:string, dob:string, programId:string, admissionNo:string,
 *   status:'active'|'left', guardianIds:string[], routeId:string|null, stopId:string|null,
 *   feeCategory:'regular'|'sibling'|'staffWard', healthNotes:string|null, leftOn:string|null,
 *   level?:'toddlers'|'mont1'|'mont2'|'mont3'|null, levelAy?:string|null}} Student
 *   leftOn: date the child left; null = still enrolled, or left and the date is unknown (set when status becomes 'left').
 *   level: the Progress Report form the child is on (rooms are mixed-age); levelAy: the academic year it was set or
 *   promoted for (people.promoteLevels runs once per year).
 * @typedef {{id:string, firstName:string, lastName:string, relation:string, phone:string, email:string, studentIds:string[]}} Guardian
 * @typedef {{id:string, firstName:string, lastName:string, role:'admin'|'teacher'|'accountant'|'driver', programIds:string[], phone:string}} Staff
 * @typedef {{scope:'school'}|{scope:'program', programIds:string[]}|{scope:'students', studentIds:string[]}} Audience
 * @typedef {{id:string, title:string, body:string, audience:Audience, requiresAck:boolean, important:boolean, createdBy:string, createdAt:string}} Notice
 * @typedef {{noticeId:string, guardianId:string, studentIds:string[], readAt:string|null, ackAt:string|null}} NoticeReceipt
 * @typedef {{id:string, guardianId:string, studentId:string, programId:string, subject:string, status:'open'|'closed', createdAt:string}} Thread
 * @typedef {{id:string, threadId:string, senderRole:string, senderId:string, body:string, sentAt:string, readAt:string|null}} Message
 * @typedef {{id:string, academicYearId:string, type:'holiday'|'event'|'ptm'|'halfDay'|'workingSaturday', title:string,
 *   startDate:string, endDate:string, programIds:string[], description:string, source:'manual'|'import', importBatchId:string|null}} CalendarEvent
 * @typedef {{id:string, name:string, lat:number, lng:number, seq:number, scheduledPickup:string, scheduledDrop:string}} Stop
 * @typedef {{id:string, name:string, busNo:string, driverId:string, attendantId:string|null, transportFeePaise:number,
 *   stops:Stop[], path:{lat:number,lng:number}[]|null, gps?:{key:string, deviceRef:string|null}|null}} Route
 *   transportFeePaise is charged once per fee installment for a student on the route.
 *   gps (Phase 10): the bus's GPS device is read from the school's tracking server; key names the function secrets
 *   GPS_<KEY>_USER / GPS_<KEY>_PASSWORD (the login is never in the data), deviceRef the bus on that server (optional).
 * @typedef {{lat:number, lng:number, accuracy:number, ts:string}} Fix
 * @typedef {{stopId:string, type:'nearing'|'arrived'|'departed', ts:string}} StopEvent
 * @typedef {{studentId:string, stopId:string, type:'boarded'|'dropped'|'absent'|'corrected', ts:string, by:string,
 *   corrects?:string, correctsTs?:string}} ChildEvent   'corrected' undoes the child's latest standing mark
 * @typedef {{id:string, routeId:string, direction:'pickup'|'drop', date:string, driverId:string, simulated:boolean,
 *   status:'active'|'ended', startedAt:string, endedAt:string|null, positions:Fix[], stopEvents:StopEvent[],
 *   childEvents:ChildEvent[], tracker?:Object, busCheckedAt?:string, busCheckedBy?:string, autoEnded?:string,
 *   gps?:{lastAt:string|null, checkedAt:string, error:null|'no_login'|'auth'|'unreachable'|'bad_response'|'stale'}}} Trip
 *   tracker = per-stop hysteresis state used by event derivation (domain/transport.js).
 *   gps (Phase 10) = the last read of the bus's GPS device (routes with gps only): short codes, never a server message.
 * @typedef {{id:string, name:string, kind:'tuition'|'transport'|'materials'|'admission'|'lateFee'}} FeeHead
 * @typedef {{headId:string, amountPaise:number}} StructureLine
 * @typedef {{name:string, dueDate:string, lines:StructureLine[]}} Installment
 * @typedef {{id:string, academicYearId:string, programId:string, siblingDiscountBp:number,
 *   staffWardDiscountBp?:number|null, installments:Installment[]}} FeeStructure
 * @typedef {{id:string, headId:string, description:string, amountPaise:number}} InvoiceLine
 * @typedef {{id:string, type:'sibling'|'staffWard'|'scholarship'|'adhoc', description:string, amountPaise:number, approvedBy:string, createdAt:string}} Concession
 * @typedef {{id:string, number:string, studentId:string, academicYearId:string, installmentName:string, issueDate:string,
 *   dueDate:string, lines:InvoiceLine[], concessions:Concession[], status:'issued'|'partiallyPaid'|'paid'|'cancelled',
 *   cancelReason:string|null, createdAt:string}} Invoice
 * @typedef {{invoiceId:string, amountPaise:number}} Allocation
 * @typedef {{id:string, receiptNumber:string, academicYearId?:string, studentId:string, guardianId:string|null, amountPaise:number,
 *   mode:'cash'|'upi'|'cheque'|'bank'|'online-mock'|'credit', reference:string|null, paidOn:string, allocations:Allocation[],
 *   creditPaise:number, status:'valid'|'cancelled', cancelReason:string|null, recordedBy:string, recordedAt:string}} Payment
 * @typedef {{id:string, voucherNumber:string, paymentId:string, invoiceId:string, amountPaise:number, mode:string,
 *   reference:string|null, date:string, reason:string, recordedBy:string}} Refund
 * @typedef {{id:string, studentId:string, amountPaise:number, sourcePaymentId:string, consumedByPaymentId:string|null}} Credit
 * @typedef {{date:string, studentId:string, status:'present'|'absent'|'late'|'leave', markedBy:string, markedAt:string}} AttendanceRecord
 * @typedef {{id:string, studentId:string, date:string, type:'observation'|'meal'|'sleep'|'health'|'activity', data:Object,
 *   createdBy:string, createdAt:string, parentReadAt:string|null}} DiaryEntry
 * @typedef {'practicalLife'|'sensorial'|'language'|'math'|'culture'} Area
 * @typedef {{id:string, key:string, area:Area, name:string, sequence:number, ageFromMonths:number|null, ageToMonths:number|null,
 *   description:string, active:boolean, source:'starter'|'manual'|'import', importBatchId?:string|null}} Presentation
 *   key = curriculumKey(area, name): unique. Presentations are never deleted; retiring sets active:false.
 * @typedef {{id:string, studentId:string, programId:string, date:string, area:Area, presentationId:string|null, text:string,
 *   createdBy:string, createdAt:string, sharedAt:string|null, sharedBy:string|null, editedAt?:string|null, editedBy?:string|null}} Observation
 *   sharedAt null = staff only. Parents see an observation only once it is shared.
 * @typedef {{id:string, observationId:string, studentId:string, path:string|null, status:'pending'|'ready'|'rejected'|'deleting'|'deleted'|'expired',
 *   bytes:number|null, width:number|null, height:number|null, sha256:string|null, takenBy:string, createdAt:string, readyAt:string|null,
 *   soloConfirmedBy:string, deleteReason:string|null, rejectReason?:string|null, objectDeletedAt:string|null, demo?:{illustration:string}}} Photo
 *   Metadata only: the bytes live in Storage (real app) or in the browser's IndexedDB / an SVG illustration (demo).
 * @typedef {{id:string, studentId:string, presentationId:string, seq:number, status:'introduced'|'practising'|'mastered', date:string,
 *   note:string, correction:boolean, reason:string|null, recordedBy:string, recordedAt:string}} ProgressEvent
 *   Append-only; current state per (student, presentation) is the event with the highest seq.
 * @typedef {{presentationId:string, name:string, area:Area, status:string, date:string}} ReportProgressLine
 * @typedef {{id:string, studentId:string, academicYearId:string, termName:'Term 1'|'Term 2'|'Term 3', fromDate:string, toDate:string,
 *   status:'draft'|'submitted'|'published', revision:number, progress:ReportProgressLine[], observations:{id:string, date:string, area:Area, text:string}[],
 *   narratives:Object<string,string>, generatedAt:string, generatedBy:string, submittedAt:string|null, publishedAt:string|null,
 *   publishedBy:string|null, lastPublishedAt?:string|null, unpublishReason:string|null}} Report
 *   Frozen at publish: names and text are copies, so a published report never changes under a parent.
 * @typedef {{id:string, guardianId:string, studentId:string, purpose:'app_account'|'push'|'bus_live'|'photos', version:string,
 *   textHash:string|null, givenAt:string, withdrawnAt:string|null, evidence:Object}} Consent
 * @typedef {{id:string, guardianId:string, kind:'export'|'erasure'|'correction', details:string, status:'open'|'in_progress'|'done'|'declined',
 *   filedAt:string, filedBy:string, updatedAt:string, resolution:string|null, decidedBy:string|null, decidedAt:string|null}} DataRequest
 *   A guardian's DPDP request (data-rights desk). One open request per guardian and kind; a closed one is final.
 * @typedef {{id:string, studentId:string, guardianId:string, fromDate:string, toDate:string, reason:string, status:'active'|'withdrawn',
 *   createdAt:string, seenBy:string|null, seenAt:string|null, withdrawnAt:string|null}} LeaveRequest
 *   An absence a parent reports in advance (at most 31 days, from today on). Informational: the teacher still marks attendance.
 * @typedef {{id:string, studentId:string, name:string, relation:string, phone:string, status:'active'|'removed', addedBy:string,
 *   addedByRole:string, addedAt:string, removedBy:string|null, removedAt:string|null}} PickupContact
 *   A person the family authorises to collect the child (besides the guardians); at most 6 active per child. Removing
 *   someone blanks the phone (the name stays for older pick-up records).
 * @typedef {{id:string, studentId:string, date:string, kind:'guardian'|'contact'|'other'|'bus', personId:string|null, name:string|null,
 *   note:string, time:string|null, at:string, recordedBy:string, correctedAt:string|null,
 *   history:{kind:string, personId:string|null, name:string|null, note:string, time:string|null, at:string, recordedBy:string}[]}} Pickup
 *   Who collected the child that day; id = 'pck-<date>-<studentId>' (one per child and day). name only for kind 'other'.
 *   time = when collected ('HH:MM', required for an earlier day); at = when it was recorded.
 *   history = earlier versions when the record was corrected, oldest first.
 * @typedef {{id:string, studentId:string, academicYearId:string, level:string, programId:string, ratings:Object<string,string>,
 *   attendance:{workingDays:number, present:number, unmarked:number|null, source:'register'|'teacher', from:string, to:string, reason:string|null},
 *   remarks:string, status:'draft'|'submitted'|'published', revision:number, createdBy:string, createdAt:string, updatedBy:string, updatedAt:string,
 *   submittedBy:string|null, submittedAt:string|null, publishedBy:string|null, publishedAt:string|null, lastPublishedAt:string|null,
 *   unpublishedReason:string|null, signers:{teacherIds:string[], centerHeadId:string}|null}} Evaluation
 *   The annual Progress Report; id = 'evl-<academicYearId>-<studentId>' (one per child and year). level is frozen at start.
 * @typedef {{id:string, ownerKind:'staff'|'director', staffId:string|null, path:string, mime:string, bytes:number|null, sha256:string|null,
 *   width:number|null, height:number|null, status:'ready'|'removed', uploadedBy:string, uploadedAt:string, removedBy:string|null,
 *   removedAt:string|null, objectDeletedAt:string|null, demo?:{svg:string}}} Signature
 *   Metadata only: the image is in the private bucket `signatures` (real app) or IndexedDB / a drawn SVG (demo).
 * @typedef {{id:string, noticeId:string|null, name:string, mime:string, bytes:number|null, sha256:string|null, width:number|null, height:number|null,
 *   path:string, status:'staged'|'attached'|'removed', uploadedBy:string, uploadedAt:string, attachedAt:string|null, removedAt:string|null,
 *   objectDeletedAt:string|null, demo?:{illustration:string}}} NoticeFile
 *   A notice attachment (PDF/JPEG/PNG, ≤ 2 MB, at most 3 per notice): metadata only; bytes in the private bucket `notice-files`.
 *   Notices (v5) may also carry history [{title, body, at, by, reason}], correctedAt/By, withdrawnAt/By, withdrawReason, and the
 *   audience {scope:'route', routeIds}.
 * @typedef {{id:string, studentId:string, guardianId:string, invoiceIds:string[], amountPaise:number, reference:string, paidOn:string,
 *   status:'pending'|'confirmed'|'rejected', createdAt:string, decidedBy:string|null, decidedAt:string|null, rejectReason:string|null,
 *   paymentId:string|null, receiptNumber:string|null}} PaymentClaim   a family's "I paid by UPI" report (#81); confirmed = a payment
 * @typedef {{id:string, eventId:string, programId:string, date:string, start:string, end:string, teacherId:string|null, status:'open'|'cancelled',
 *   booking:{studentId:string, guardianId:string, bookedAt:string}|null, booked?:boolean, createdBy:string, createdAt:string, cancelledAt:string|null}} PtmSlot
 *   A parent-teacher meeting slot (#88). In the real app a parent's copy of another family's slot has booking null and booked true.
 *   Threads (v5) may carry to:'accountant'|'principal' (absent = the child's teacher); diary entries types 'toilet' and 'needs'
 *   (needs: ackAt/ackBy when the family acknowledged).
 * @typedef {{id:string, name:string, code:string, daysPerYear:number|null, halfDayAllowed:boolean, active:boolean, createdAt:string,
 *   createdBy:string, updatedAt:string|null, updatedBy:string|null}} LeaveType
 *   A kind of staff leave (v6). daysPerYear = the allowance each academic year in half-day steps; null = no limit.
 * @typedef {{id:string, staffId:string, typeId:string, academicYearId:string, fromDate:string, toDate:string, halfDay:boolean, days:number,
 *   reason:string, status:'pending'|'approved'|'rejected'|'cancelled', appliedAt:string, decidedBy:string|null, decidedAt:string|null,
 *   decisionNote:string|null, selfApproved:boolean, cancelledBy:string|null, cancelledAt:string|null, cancelReason:string|null}} StaffLeaveRequest
 *   A staff member's leave (v6). days = working days counted when applied (0.5 for a half day). selfApproved: the only
 *   principal sanctioned their own request.
 * @typedef {{id:string, staffId:string, typeId:string, academicYearId:string, days:number, reason:string, createdBy:string, createdAt:string}} LeaveAdjustment
 *   An opening balance or correction (v6): days added to (or, below zero, taken from) one person's allowance for a year.
 * @typedef {{id:string, studentId:string, guardianId:string, medicine:string, dose:string, route:string,
 *   schedule:{kind:'times', times:string[]}|{kind:'asNeeded', reason:string}, fromDate:string, toDate:string, storage:string,
 *   declaredAt:string, status:'active'|'stopped', createdAt:string, stoppedAt:string|null, stoppedBy:string|null}} MedAuthorisation
 *   A medicine a parent authorised the school to give (v7). Its state on a day is derived (src/domain/medication.js authState).
 * @typedef {{id:string, authId:string, studentId:string, date:string, time:string, slot:string|null, outcome:'given'|'notGiven',
 *   dose:string|null, reason:null|'refused'|'absent'|'outOfStock'|'other', givenBy:string, witnessId:string|null, note:string,
 *   recordedAt:string}} MedDose
 *   One dose recorded by staff (v7); slot = the authorised time it answers (null for a when-needed dose).
 * @typedef {{id:string, staffId:string, type:string, refLast4:string, issuedOn:string|null, expiresOn:string|null, note:string,
 *   status:'active'|'removed', createdBy:string, createdAt:string, updatedBy:string|null, updatedAt:string|null,
 *   removedBy:string|null, removedAt:string|null}} StaffDocument
 *   A staff member's certificate or check (v7). refLast4: the last 4 characters of the reference, never the whole number.
 * @typedef {{id:string, enquirerName:string, relationship:string, phone:string, email:string, childFirstName:string, childDob:string|null,
 *   programId:string, startMonth:string, source:'walkIn'|'phone'|'referral'|'website'|'other', notes:string, enquiredOn:string,
 *   status:'new'|'contacted'|'visitBooked'|'visited'|'offered'|'waitlisted'|'admitted'|'declined'|'withdrawn', visitDate:string|null,
 *   visitTime:string|null, studentId:string|null, activity:{id:string, kind:'call'|'visit'|'note'|'status', on:string, text:string, by:string, at:string}[],
 *   createdBy:string, createdAt:string, updatedAt:string, updatedOn:string, closedOn:string|null, admittedOn?:string}} Enquiry
 *   An admissions enquiry (v8), office only. Admitted: the enquirer's details are blanked and only studentId is kept.
 * @typedef {{id:string, name:string, kind:'material'|'consumable'|'furniture'|'other', programId:string|null, quantity:number, unit:string,
 *   reorderLevel:number|null, condition:null|'good'|'worn'|'damaged'|'missingPieces', location:string, note:string, status:'active'|'retired',
 *   createdBy:string, createdAt:string, updatedAt:string, updatedBy:string}} InventoryItem
 *   A material or supply (v8). programId null = the whole school. quantity changes only through movements.
 * @typedef {{id:string, itemId:string, kind:'in'|'out'|'check', reason:null|'purchase'|'donation'|'used'|'damaged'|'lost', quantity:number,
 *   condition:string|null, before:number|string|null, after:number|string|null, date:string, note:string, by:string, byRole:string, at:string}} InventoryMovement
 *   Stock in or out, or a condition check (v8).
 * @typedef {{id:string, studentId:string, programId:string, kind:'accident'|'incident', date:string, time:string, where:string, what:string,
 *   injury:'none'|'graze'|'bump'|'bite'|'other', firstAid:string, firstAidBy:string|null, witnessIds:string[], parentPhoned:boolean, phonedAt:string|null,
 *   followUp:string, recordedBy:string, recordedAt:string, reviewedBy:string|null, reviewedAt:string|null, sharedAt:string|null,
 *   ackBy:string|null, ackAt:string|null, ackComment:string}} Incident
 *   An incident or accident report about one child (v9). Parents read it once sharedAt is set (reviewed, or at once with an injury).
 * @typedef {{id:string, title:string, details:string, eventDate:string|null, calendarEventId:string|null, programIds:string[], kind:'permission'|'rsvp',
 *   replyBy:string, status:'open'|'closed', createdBy:string, createdByRole:string, createdAt:string, closedAt:string|null}} Slip
 *   A permission slip or RSVP request (v9). programIds [] = the whole school.
 * @typedef {{id:string, slipId:string, studentId:string, guardianId:string, answer:'yes'|'no'|null, attending:number|null, note:string, at:string, changes:number}} SlipReply
 *   One answer per child (v9), id `slr-<slipId>-<studentId>`.
 * @typedef {{id:string, weekStart:string, programId:string|null, days:Object<string,Object<string,{name:string, allergens:string[]}>>, updatedBy:string, updatedAt:string}} MenuWeek
 *   A week's menu (v9), id `mnu-<monday>-<programId|all>`.
 * @typedef {{id:string, staffId:string, date:string, status:'present'|'halfDay'|'late'|'absent'|'onLeave', time:string|null, note:string,
 *   markedBy:string, markedByRole:string, markedAt:string, self:boolean, history:Object[]}} StaffAttendance
 *   A staff member's day (v9), id `sat-<date>-<staffId>`.
 * @typedef {{id:string, noticeId:string, staffId:string, readAt:string|null, ackAt:string|null}} NoticeStaffReceipt
 *   A staff circular's receipt (v10), id `nsr-<noticeId>-<staffId>`.
 * @typedef {{id:string, guardianId:string, changes:{phone?:string, altPhone?:string, address?:string}, status:'open'|'approved'|'declined',
 *   filedAt:string, decidedAt:string|null, decidedBy:string|null, reason:string|null}} ContactRequest
 *   A parent's request to change their own contact details (v10); one open per guardian.
 * @typedef {{id:string, studentId:string, guardianId:string, date:string, kind:'late'|'early'|'collector', time:string|null, contactId:string|null,
 *   note:string, status:'active'|'withdrawn', createdAt:string, seenBy:string|null, seenAt:string|null, withdrawnAt:string|null}} PickupChange
 *   A family's pick-up change for one school day (v11); contactId is one of the child's pickupContacts.
 * @typedef {{id:string, week:string, programId:string, studentId:string, presentationId:string, day:string|null, status:'planned'|'given',
 *   carriedFrom:string|null, addedBy:string, addedAt:string, givenAt:string|null, givenBy:string|null, progressEventId:string|null}} LessonPlan
 *   One planned lesson (v11), id `pln-<week>-<studentId>-<presentationId>`; staff only.
 * @typedef {{id:string, date:string, programId:string, absentStaffId:string|null, coverStaffId:string, note:string, status:'active'|'cancelled', by:string, at:string}} CoverAssignment
 *   Who covers a programme on a day (v9), id `cov-<date>-<programId>`.
 * @typedef {{id:string, ts:string, actorRole:string, actorId:string, entity:string, entityId:string, action:string, summary:string}} AuditRow
 * @typedef {{invoice:Object<string,number>, receipt:Object<string,number>, refund:Object<string,number>}} Counters
 * @typedef {{schemaVersion:number, rev:number, school:School, academicYears:AcademicYear[], programs:Program[],
 *   students:Student[], guardians:Guardian[], staff:Staff[], notices:Notice[], noticeReceipts:NoticeReceipt[],
 *   threads:Thread[], messages:Message[], calendarEvents:CalendarEvent[], routes:Route[], trips:Trip[],
 *   feeHeads:FeeHead[], feeStructures:FeeStructure[], invoices:Invoice[], payments:Payment[], refunds:Refund[],
 *   credits:Credit[], attendance:AttendanceRecord[], diaryEntries:DiaryEntry[], auditLog:AuditRow[], counters:Counters,
 *   presentations:Presentation[], observations:Observation[], photos:Photo[], progressEvents:ProgressEvent[], reports:Report[],
 *   consents:Consent[], dataRequests:DataRequest[], leaveRequests:LeaveRequest[], pickupContacts:PickupContact[], pickups:Pickup[],
 *   evaluations:Evaluation[], signatures:Signature[], noticeFiles:NoticeFile[], paymentClaims:PaymentClaim[], ptmSlots:PtmSlot[],
 *   leaveTypes:LeaveType[], staffLeaveRequests:StaffLeaveRequest[], leaveAdjustments:LeaveAdjustment[],
 *   medAuthorisations:MedAuthorisation[], medDoses:MedDose[], staffDocuments:StaffDocument[],
 *   enquiries:Enquiry[], inventoryItems:InventoryItem[], inventoryMovements:InventoryMovement[],
 *   incidents:Incident[], slips:Slip[], slipReplies:SlipReply[], menuWeeks:MenuWeek[], staffAttendance:StaffAttendance[], coverAssignments:CoverAssignment[]}} Db
 * @typedef {{role:'admin'|'teacher'|'accountant'|'driver'|'parent'|'system', id:string}} Actor
 * @typedef {{actor:Actor, now:string, today:string}} Ctx  now = ISO timestamp, today = local 'YYYY-MM-DD'
 */

/** Collections that are arrays of entities (used by validate/storage). */
export const COLLECTIONS = [
  'academicYears', 'programs', 'students', 'guardians', 'staff', 'notices', 'noticeReceipts',
  'threads', 'messages', 'calendarEvents', 'routes', 'trips', 'feeHeads', 'feeStructures',
  'invoices', 'payments', 'refunds', 'credits', 'attendance', 'diaryEntries', 'auditLog',
  'presentations', 'observations', 'photos', 'progressEvents', 'reports', 'consents', 'dataRequests',
  'leaveRequests', 'pickupContacts', 'pickups', 'evaluations', 'signatures', 'noticeFiles', 'paymentClaims', 'ptmSlots',
  'leaveTypes', 'staffLeaveRequests', 'leaveAdjustments', 'medAuthorisations', 'medDoses', 'staffDocuments',
  'enquiries', 'inventoryItems', 'inventoryMovements',
  'incidents', 'slips', 'slipReplies', 'menuWeeks', 'staffAttendance', 'coverAssignments',
  'noticeStaffReceipts', 'contactRequests',
  'pickupChanges', 'lessonPlans',
];
/** Collections added by schema v5 (migrate() gives an older document empty lists). */
export const V5_COLLECTIONS = ['evaluations', 'signatures', 'noticeFiles', 'paymentClaims', 'ptmSlots'];
/** Collections added by schema v6 (staff leave). */
export const V6_COLLECTIONS = ['leaveTypes', 'staffLeaveRequests', 'leaveAdjustments'];
/** Collections added by schema v7 (medication, staff documents). */
export const V7_COLLECTIONS = ['medAuthorisations', 'medDoses', 'staffDocuments'];
/** Collections added by schema v8 (admissions enquiries, inventory). */
export const V8_COLLECTIONS = ['enquiries', 'inventoryItems', 'inventoryMovements'];
/** Collections added by schema v9 (incidents, permission slips, weekly menu, staff attendance and cover). */
export const V9_COLLECTIONS = ['incidents', 'slips', 'slipReplies', 'menuWeeks', 'staffAttendance', 'coverAssignments'];
/** Collections added by schema v10 (staff circular receipts, parents' contact-detail requests). */
export const V10_COLLECTIONS = ['noticeStaffReceipts', 'contactRequests'];
/** Collections added by schema v11 (pick-up changes, the weekly lesson planner). */
export const V11_COLLECTIONS = ['pickupChanges', 'lessonPlans'];
/** School settings added by schema v5 (null until the principal sets them). */
export const V5_SCHOOL_KEYS = ['reportFooter', 'directorName', 'privacyContact', 'officeHours', 'upi'];

export const RETENTION_KEYS = [
  'photosMonthsAfterLeaving', 'diaryMonthsAfterLeaving', 'observationsMonthsAfterLeaving',
  'attendanceMonthsAfterLeaving', 'messagesMonthsAfterLeaving',
];

/** @returns {Db} */
export function createEmptyDb() {
  /** @type {any} */
  const db = {
    schemaVersion: SCHEMA_VERSION,
    rev: 0,
    school: {
      name: '',
      address: '',
      phone: '',
      weeklyOffs: [0, 6],
      currentAcademicYearId: null,
      invoicePrefix: 'INV',
      receiptPrefix: 'RCP',
      refundPrefix: 'RFD',
      lateFeeRule: null,
      retention: Object.fromEntries(RETENTION_KEYS.map(k => [k, null])),
      announcement: null,
      reportFooter: null, directorName: null, privacyContact: null, officeHours: null, upi: null,
    },
    counters: { invoice: {}, receipt: {}, refund: {} },
  };
  for (const c of COLLECTIONS) db[c] = [];
  return db;
}
