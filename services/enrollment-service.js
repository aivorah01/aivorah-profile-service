const supabase = require('./supabase');
const { readPreferences } = require('./preferences');
const { normalizeCurriculum, curriculumAliases } = require('../utils/curriculum');

// ── Auto-link teacher ↔ students by curriculum + grade (independent accounts only) ──
// Matches on both curriculum AND grade so a Grade-3 student is only linked
// to teachers whose teaches[] includes Grade 3, not every teacher in the curriculum.
//
// Only for accounts that do NOT belong to a school, and only with other
// accounts that don't either. In a school, who teaches whom comes from the
// school: the Home Class (academic_structure) and Teaching Classes
// (teacher_class_assignments, aivorah-db 0041), managed by the school admin.
// This used to match every school, ignore sections and delete other links
// (including Homeroom links). Links are never deleted here any more.

const LINK_CONFLICT = 'teacher_id,student_id,subject'; // the table's primary key

async function schoolIdOf(userId) {
  const { data } = await supabase.from('users').select('school_id').eq('id', userId).maybeSingle();
  return data?.school_id || null;
}

async function syncStudentEnrollment({ userId, curriculum, grade }) {
  if (await schoolIdOf(userId)) return;
  const { data: allTeachers } = await supabase
    .from('users')
    .select('id, email, school_id')
    .eq('role', 'teacher')
    .in('curriculum', curriculumAliases(curriculum));
  const independent = (allTeachers ?? []).filter((t) => !t.school_id);

  const allPrefs = independent.length > 0 ? await readPreferences() : {};
  const matchingTeachers = independent.filter(t => {
    const tp = allPrefs[t.email] ?? {};
    if (Array.isArray(tp.teaches) && tp.teaches.length > 0) {
      return tp.teaches.some(tg => normalizeCurriculum(tg.curriculum) === normalizeCurriculum(curriculum) && tg.grade === grade);
    }
    return false;
  });
  if (matchingTeachers.length === 0) return;

  const rows = matchingTeachers.map(t => ({ teacher_id: t.id, student_id: userId, subject: curriculum }));
  await supabase.from('teacher_student').upsert(rows, { onConflict: LINK_CONFLICT, ignoreDuplicates: true });
}

async function syncTeacherEnrollment({ userId, curriculum, grade, teaches }) {
  if (await schoolIdOf(userId)) return;
  const teacherGrades = Array.isArray(teaches) && teaches.length > 0
    ? teaches
    : [{ grade, curriculum }];

  const { data: allStudents } = await supabase
    .from('users')
    .select('id, grade, curriculum, school_id')
    .eq('role', 'student')
    .is('school_id', null);

  const matchingStudents = (allStudents ?? []).filter(s =>
    !s.school_id && s.curriculum && s.grade &&
    teacherGrades.some(tg => normalizeCurriculum(tg.curriculum) === normalizeCurriculum(s.curriculum) && tg.grade === s.grade)
  );
  if (matchingStudents.length === 0) return;

  const rows = matchingStudents.map(s => ({ teacher_id: userId, student_id: s.id, subject: curriculum }));
  await supabase.from('teacher_student').upsert(rows, { onConflict: LINK_CONFLICT, ignoreDuplicates: true });
}

// Called after a profile update — routes by role, non-blocking on failure
// (enrollment sync should never fail the profile save itself).
async function syncEnrollmentAfterProfileUpdate({ role, userId, curriculum, grade, teaches }) {
  if (!userId || !curriculum || !grade) return;
  try {
    if (role === 'student') {
      await syncStudentEnrollment({ userId, curriculum, grade });
    } else if (role === 'teacher') {
      await syncTeacherEnrollment({ userId, curriculum, grade, teaches });
    }
  } catch (err) {
    console.error('[enrollment-service] sync failed:', err?.message);
  }
}

module.exports = { syncEnrollmentAfterProfileUpdate, syncStudentEnrollment, syncTeacherEnrollment };
