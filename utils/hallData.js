// Shared data helpers for AI reports, vacancy and room-allocation suggestions.
const db = require('../config/db');

// ── Allocation policy (shown on the Room Planner page; edit weights here) ─────
const POLICY = {
  hard: [
    'একই gender: ছেলে/মেয়ে এক room এ নয়',
    'Full বা maintenance room এ allocation নয়',
  ],
  order: 'Seniority অনুযায়ী আগে: পুরোনো session এর student আগে seat পাবে',
  weights: { sameDepartment: 3, closeSession: 2, fillPartialRoom: 1 },
  notes: [
    'একই department এর roommate থাকলে +3 (পড়াশোনায় সুবিধা)',
    'Session এর ব্যবধান ±১ বছরের মধ্যে roommate থাকলে +2',
    'আংশিক ভরা room আগে ভরা (+1), যাতে খালি room ছড়িয়ে না যায়',
  ],
};

const startYear = s => { const m = String(s || '').match(/\d{4}/); return m ? Number(m[0]) : null; };
const money = n => Number(n || 0);

// ── Vacancy ───────────────────────────────────────────────────────────────────
async function getVacancy() {
  const [rooms] = await db.query(`SELECT * FROM rooms WHERE status != 'maintenance' ORDER BY room_number`);
  const [occ] = await db.query(`
    SELECT ra.room_id, ra.seat_number, u.id AS uid, u.name, u.department, u.session, u.gender
    FROM room_allocations ra JOIN users u ON ra.student_id=u.id WHERE ra.status='active'`);
  const byRoom = {};
  occ.forEach(o => { (byRoom[o.room_id] = byRoom[o.room_id] || []).push(o); });
  return rooms.map(r => {
    const occupants = byRoom[r.id] || [];
    const taken = new Set(occupants.map(o => o.seat_number));
    const freeSeats = [];
    for (let i = 1; i <= r.capacity; i++) if (!taken.has(i)) freeSeats.push(i);
    const genders = [...new Set(occupants.map(o => o.gender || 'male'))];
    return { id: r.id, room_number: r.room_number, floor: r.floor, capacity: r.capacity, type: r.type,
             occupants, freeSeats, gender: genders.length === 1 ? genders[0] : (genders.length ? 'mixed' : null) };
  });
}

function vacancySummaryText(rooms, limit = 15) {
  const free = rooms.filter(r => r.freeSeats.length);
  if (!free.length) return 'কোনো room এ seat খালি নেই';
  const total = free.reduce((a, r) => a + r.freeSeats.length, 0);
  const lines = free.slice(0, limit).map(r =>
    `Room ${r.room_number} (floor ${r.floor}, ${r.gender || 'খালি room'}): ${r.freeSeats.length} seat খালি`);
  return `মোট ${total} seat খালি, ${free.length} room এ। ` + lines.join('; ') + (free.length > limit ? ' …' : '');
}

// ── Room suggestions ──────────────────────────────────────────────────────────
function scoreRoom(student, room) {
  const reasons = []; let score = 0;
  const sg = student.gender || 'male';
  if (room.gender === 'mixed') return null;
  if (room.gender && room.gender !== sg) return null;           // hard: gender
  if (!room.freeSeats.length) return null;                      // hard: full
  const sy = startYear(student.session);
  const w = POLICY.weights;
  if (room.occupants.length) {
    const sameDept = room.occupants.filter(o => o.department && o.department === student.department).length;
    if (sameDept) { score += w.sameDepartment; reasons.push(`${sameDept} জন একই department (${student.department})`); }
    const close = sy && room.occupants.filter(o => { const y = startYear(o.session); return y && Math.abs(y - sy) <= 1; }).length;
    if (close) { score += w.closeSession; reasons.push(`${close} জন কাছাকাছি session এর`); }
    score += w.fillPartialRoom; reasons.push('আংশিক ভরা room — আগে ভরা হচ্ছে');
  } else {
    reasons.push('সম্পূর্ণ খালি room (নতুন gender zone শুরু হবে)');
  }
  return { score, reasons };
}

async function planAllocations() {
  const rooms = await getVacancy();
  const [students] = await db.query(`
    SELECT id, name, student_id, department, session, gender FROM users
    WHERE role='student' AND status='active'
      AND id NOT IN (SELECT student_id FROM room_allocations WHERE status='active')`);
  // Seniors first (older session = smaller year); unknown session last
  students.sort((a, b) => (startYear(a.session) || 9999) - (startYear(b.session) || 9999) || a.id - b.id);

  const plan = [];
  for (const s of students) {
    const cands = rooms.map(r => {
      const sc = scoreRoom(s, r);
      return sc ? { room: r, seat: r.freeSeats[0], ...sc } : null;
    }).filter(Boolean).sort((a, b) => b.score - a.score || a.room.floor - b.room.floor || String(a.room.room_number).localeCompare(String(b.room.room_number), undefined, { numeric: true }));
    const view = c => ({ room_id: c.room.id, room_number: c.room.room_number, floor: c.room.floor, seat: c.seat, score: c.score, reasons: c.reasons });
    const best = cands[0];
    plan.push({ student: s, seniorYear: startYear(s.session), best: best ? view(best) : null, alternatives: cands.slice(1, 3).map(view) });
    if (best) { // reserve the seat so the next student gets a consistent plan
      best.room.freeSeats.shift();
      best.room.occupants.push({ department: s.department, session: s.session, gender: s.gender || 'male' });
      best.room.gender = s.gender || 'male';
    }
  }
  return { plan, rooms: await getVacancy() };
}

// ── Student report ────────────────────────────────────────────────────────────
async function getStudentReport(userId) {
  const [[st]] = await db.query(`
    SELECT u.id, u.name, u.student_id, u.department, u.session, r.room_number, r.floor, ra.seat_number
    FROM users u LEFT JOIN room_allocations ra ON u.id=ra.student_id AND ra.status='active'
    LEFT JOIN rooms r ON ra.room_id=r.id WHERE u.id=?`, [userId]);

  const [dues] = await db.query(`SELECT month, year, amount, due_date, status, paid_on FROM monthly_dues WHERE student_id=? ORDER BY year DESC, FIELD(month,'December','November','October','September','August','July','June','May','April','March','February','January')`, [userId]);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const unpaid = dues.filter(d => d.status === 'unpaid').map(d => ({ ...d, amount: money(d.amount), overdue: new Date(d.due_date) < today }));
  const paid = dues.filter(d => d.status === 'paid');

  const [tok] = await db.query(`
    SELECT mm.meal_type, mm.menu_date, mt.quantity, mt.total_amount, mt.status, mt.purchase_date
    FROM meal_tokens mt JOIN meal_menus mm ON mt.menu_id=mm.id
    WHERE mt.student_id=? AND mt.status!='cancelled' AND mt.purchase_date >= DATE_SUB(DATE_FORMAT(NOW(),'%Y-%m-01'), INTERVAL 1 MONTH)`, [userId]);
  const now = new Date();
  const thisM = tok.filter(t => new Date(t.purchase_date).getMonth() === now.getMonth() && new Date(t.purchase_date).getFullYear() === now.getFullYear());
  const lastM = tok.filter(t => !thisM.includes(t));
  const byType = { breakfast: { qty: 0, amount: 0 }, lunch: { qty: 0, amount: 0 }, dinner: { qty: 0, amount: 0 } };
  thisM.forEach(t => { byType[t.meal_type].qty += t.quantity; byType[t.meal_type].amount += money(t.total_amount); });
  const mealTotal = thisM.reduce((a, t) => a + money(t.total_amount), 0);
  const mealQty = thisM.reduce((a, t) => a + t.quantity, 0);
  const daysIn = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const meals = {
    total: mealTotal, qty: mealQty, byType,
    unusedTokens: thisM.filter(t => t.status === 'active').reduce((a, t) => a + t.quantity, 0),
    perDay: now.getDate() ? +(mealTotal / now.getDate()).toFixed(1) : 0,
    projected: Math.round(mealTotal / Math.max(now.getDate(), 1) * daysIn),
    lastMonthTotal: lastM.reduce((a, t) => a + money(t.total_amount), 0),
    lastMonthQty: lastM.reduce((a, t) => a + t.quantity, 0),
  };

  const [cs] = await db.query(`SELECT subject, status, priority, assigned_name, created_at FROM complaints WHERE student_id=? ORDER BY created_at DESC`, [userId]).catch(() => [[]]);
  const complaints = { total: cs.length, pending: cs.filter(c => c.status === 'pending').length, inProgress: cs.filter(c => c.status === 'in_progress').length, resolved: cs.filter(c => c.status === 'resolved').length, recent: cs.slice(0, 3) };

  return {
    student: st, generated: new Date(),
    dues: { unpaid, unpaidTotal: unpaid.reduce((a, d) => a + d.amount, 0), overdueCount: unpaid.filter(d => d.overdue).length, paidCount: paid.length, paidTotal: paid.reduce((a, d) => a + money(d.amount), 0) },
    meals, complaints,
  };
}

// ── Admin report ──────────────────────────────────────────────────────────────
async function getAdminReport() {
  const [[tot]] = await db.query(`SELECT
      COALESCE(SUM(status='unpaid'),0) AS unpaid_count,
      COALESCE(SUM(CASE WHEN status='unpaid' THEN amount END),0) AS unpaid_amount,
      COALESCE(SUM(status='unpaid' AND due_date < CURDATE()),0) AS overdue_count,
      COALESCE(SUM(CASE WHEN status='unpaid' AND due_date < CURDATE() THEN amount END),0) AS overdue_amount,
      COALESCE(SUM(CASE WHEN status='paid' AND MONTH(paid_on)=MONTH(NOW()) AND YEAR(paid_on)=YEAR(NOW()) THEN amount END),0) AS collected_month
    FROM monthly_dues`);
  const [byMonth] = await db.query(`
    SELECT month, year, COUNT(*) AS total, SUM(status='paid') AS paid, SUM(status='unpaid') AS unpaid,
           SUM(CASE WHEN status='unpaid' THEN amount ELSE 0 END) AS unpaid_amount
    FROM monthly_dues GROUP BY year, month ORDER BY year DESC, MIN(due_date) DESC LIMIT 6`);
  const [defaulters] = await db.query(`
    SELECT u.id, u.name, u.student_id, u.department, r.room_number, COUNT(*) AS months, SUM(md.amount) AS total,
           MIN(md.due_date) AS oldest_due, SUM(md.due_date < CURDATE()) AS overdue_months
    FROM monthly_dues md JOIN users u ON md.student_id=u.id
    LEFT JOIN room_allocations ra ON u.id=ra.student_id AND ra.status='active' LEFT JOIN rooms r ON ra.room_id=r.id
    WHERE md.status='unpaid' GROUP BY u.id, u.name, u.student_id, u.department, r.room_number
    ORDER BY overdue_months DESC, total DESC LIMIT 30`);

  const [mm] = await db.query(`
    SELECT mm.meal_type, COALESCE(SUM(mt.quantity),0) AS qty, COALESCE(SUM(mt.total_amount),0) AS amount
    FROM meal_tokens mt JOIN meal_menus mm ON mt.menu_id=mm.id
    WHERE mt.status!='cancelled' AND MONTH(mt.purchase_date)=MONTH(NOW()) AND YEAR(mt.purchase_date)=YEAR(NOW())
    GROUP BY mm.meal_type`);
  const [demand] = await db.query(`
    SELECT mm.menu_date, mm.meal_type, COALESCE(SUM(mt.quantity),0) AS qty
    FROM meal_menus mm LEFT JOIN meal_tokens mt ON mt.menu_id=mm.id AND mt.status!='cancelled'
    WHERE mm.menu_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 1 DAY)
    GROUP BY mm.menu_date, mm.meal_type ORDER BY mm.menu_date, FIELD(mm.meal_type,'breakfast','lunch','dinner')`);
  const mealTotal = mm.reduce((a, r) => a + money(r.amount), 0);

  const rooms = await getVacancy();
  const vac = { capacity: rooms.reduce((a, r) => a + r.capacity, 0), free: rooms.reduce((a, r) => a + r.freeSeats.length, 0), rooms: rooms.filter(r => r.freeSeats.length) };
  vac.occupied = vac.capacity - vac.free;

  return { dues: { ...tot, byMonth, defaulters }, meals: { byType: mm, total: mealTotal, demand }, vacancy: vac };
}

module.exports = { POLICY, getVacancy, vacancySummaryText, planAllocations, getStudentReport, getAdminReport };
