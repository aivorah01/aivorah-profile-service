// Automatic teacher <-> student linking: only between accounts that are NOT in
// a school (in a school the Home Class and Teaching Classes decide), never
// across schools, never deleting links, upserting on the real primary key.
const state = { users: [], calls: [] };
jest.mock('../../services/supabase', () => {
  const make = (table) => {
    const q = { _f: [], _op: 'select' };
    const pass = (m) => (...a) => { q._f.push([m, ...a]); return q; };
    q.select = pass('select'); q.eq = pass('eq'); q.in = pass('in'); q.is = pass('is');
    q.delete = jest.fn(() => { state.calls.push(['delete', table]); q._op = 'delete'; return q; });
    q.upsert = jest.fn(async (rows, opts) => { state.calls.push(['upsert', table, rows, opts]); return { data: null, error: null }; });
    const run = () => {
      if (table !== 'users') return { data: [], error: null };
      let rows = state.users;
      for (const [m, c, v] of q._f) {
        if (m === 'eq') rows = rows.filter((r) => r[c] === v);
        if (m === 'in') rows = rows.filter((r) => v.includes(r[c]));
        if (m === 'is') rows = rows.filter((r) => (r[c] ?? null) === v);
      }
      return { data: rows, error: null };
    };
    q.maybeSingle = async () => ({ data: run().data[0] || null, error: null });
    q.then = (resolve) => resolve(run());
    return q;
  };
  return { from: jest.fn((t) => make(t)) };
});
const mockReadPreferences = jest.fn();
jest.mock('../../services/preferences', () => ({ readPreferences: (...args) => mockReadPreferences(...args) }));

const { syncStudentEnrollment, syncTeacherEnrollment, syncEnrollmentAfterProfileUpdate } = require('../../services/enrollment-service');

beforeEach(() => {
  state.calls = [];
  state.users = [
    { id: 's-free', role: 'student', school_id: null, grade: 'Grade 4', curriculum: 'IB PYP' },
    { id: 's-school', role: 'student', school_id: 'school-1', grade: 'Grade 4', curriculum: 'IB PYP' },
    { id: 't-free', role: 'teacher', school_id: null, email: 'free@a.com', curriculum: 'IB PYP' },
    { id: 't-school', role: 'teacher', school_id: 'school-1', email: 'school@a.com', curriculum: 'IB PYP' },
    { id: 't-other', role: 'teacher', school_id: 'school-2', email: 'other@a.com', curriculum: 'IB PYP' },
  ];
  mockReadPreferences.mockResolvedValue({
    'free@a.com': { teaches: [{ curriculum: 'IB PYP', grade: 'Grade 4' }] },
    'school@a.com': { teaches: [{ curriculum: 'IB PYP', grade: 'Grade 4' }] },
    'other@a.com': { teaches: [{ curriculum: 'IB PYP', grade: 'Grade 4' }] },
  });
});
const upserts = () => state.calls.filter((c) => c[0] === 'upsert');

test('an independent student links only to independent teachers, on the real primary key', async () => {
  await syncStudentEnrollment({ userId: 's-free', curriculum: 'IB PYP', grade: 'Grade 4' });
  expect(upserts()).toEqual([['upsert', 'teacher_student', [{ teacher_id: 't-free', student_id: 's-free', subject: 'IB PYP' }], { onConflict: 'teacher_id,student_id,subject', ignoreDuplicates: true }]]);
  expect(state.calls.some((c) => c[0] === 'delete')).toBe(false);
});

test('a student in a school is never auto-linked (the school decides)', async () => {
  await syncStudentEnrollment({ userId: 's-school', curriculum: 'IB PYP', grade: 'Grade 4' });
  expect(state.calls).toEqual([]);
});

test('a teacher in a school is never auto-linked, and nothing is deleted', async () => {
  await syncTeacherEnrollment({ userId: 't-school', curriculum: 'IB PYP', grade: 'Grade 4', teaches: [{ curriculum: 'IB PYP', grade: 'Grade 4' }] });
  expect(state.calls).toEqual([]);
});

test('an independent teacher links only to independent students of a taught curriculum + grade', async () => {
  state.users.push({ id: 's-free-5', role: 'student', school_id: null, grade: 'Grade 5', curriculum: 'IB PYP' });
  await syncTeacherEnrollment({ userId: 't-free', curriculum: 'IB PYP', grade: 'Grade 4', teaches: [{ curriculum: 'IB PYP', grade: 'Grade 4' }] });
  expect(upserts()[0][2]).toEqual([{ teacher_id: 't-free', student_id: 's-free', subject: 'IB PYP' }]);
});

test('legacy NCERT teachers still match CBSE students (independent accounts)', async () => {
  state.users = [
    { id: 's1', role: 'student', school_id: null, grade: 'Grade 8', curriculum: 'CBSE' },
    { id: 't1', role: 'teacher', school_id: null, email: 'n@a.com', curriculum: 'NCERT' },
  ];
  mockReadPreferences.mockResolvedValue({ 'n@a.com': { teaches: [{ curriculum: 'NCERT', grade: 'Grade 8' }] } });
  await syncStudentEnrollment({ userId: 's1', curriculum: 'CBSE', grade: 'Grade 8' });
  expect(upserts()[0][2]).toEqual([{ teacher_id: 't1', student_id: 's1', subject: 'CBSE' }]);
});

test('routing: nothing without userId/curriculum/grade; failures never throw', async () => {
  await expect(syncEnrollmentAfterProfileUpdate({ role: 'student', userId: null, curriculum: 'IB PYP', grade: 'Grade 4' })).resolves.toBeUndefined();
  mockReadPreferences.mockRejectedValueOnce(new Error('boom'));
  await expect(syncEnrollmentAfterProfileUpdate({ role: 'student', userId: 's-free', curriculum: 'IB PYP', grade: 'Grade 4' })).resolves.toBeUndefined();
});
