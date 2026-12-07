// AI reports: student report (dues + meals), admin report, room planner
const express = require('express');
const router = express.Router();
const asyncHandler = require('../middleware/asyncHandler');
const { isAuthenticated, isAdmin, isStudent } = require('../middleware/auth');
const H = require('../utils/hallData');

// who may open which AI page
const isStaffOf = (u, types) => u && u.role === 'staff' && types.includes(u.staff_type);
const deny = (req, res) => { req.flash('error', 'এই পেজে আপনার access নেই।'); res.redirect('/'); };
const canReports = (req, res, next) => { const u = req.session.user; return (u && (u.role === 'admin' || isStaffOf(u, ['provost', 'assistant_provost', 'accountant']))) ? next() : deny(req, res); };
const canMealRoutine = (req, res, next) => { const u = req.session.user; return (u && (u.role === 'admin' || isStaffOf(u, ['dining_manager']))) ? next() : deny(req, res); };

const ai = (...a) => require('./ai').callClaude(...a);
const withTimeout = (p, ms = 20000) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error('AI timeout')), ms))]);

// ── Student: AI personal report (dues + meals + room + complaints) ───────────
router.get('/my-report', isAuthenticated, isStudent, asyncHandler(async (req, res) => {
  const report = await H.getStudentReport(req.session.user.id);
  res.render('ai/my-report', { title: 'AI Report', user: req.session.user, report, success: [], error: [] });
}));

router.post('/my-report/narrative', isAuthenticated, isStudent, asyncHandler(async (req, res) => {
  const r = await H.getStudentReport(req.session.user.id);
  const data = {
    room: r.student.room_number ? `Room ${r.student.room_number}, seat ${r.student.seat_number}` : 'room পায়নি',
    unpaid_dues: r.dues.unpaid.map(d => `${d.month} ${d.year}: ৳${d.amount}${d.overdue ? ' (overdue)' : ''}`),
    unpaid_total: r.dues.unpaidTotal,
    meals_this_month: { total: r.meals.total, tokens: r.meals.qty, byType: r.meals.byType, perDay: r.meals.perDay, projected: r.meals.projected, unused_tokens: r.meals.unusedTokens, last_month_total: r.meals.lastMonthTotal },
    complaints: r.complaints,
  };
  try {
    const text = await withTimeout(ai(
      `তুমি July-6 Hall এর AI assistant। Student এর personal report দেখে Banglish এ সংক্ষিপ্ত summary দাও (max 120 words):
1) Dues: কত বাকি, কোনটা overdue, কখন দেওয়া ভালো।
2) Meal: এই মাসের খরচ, projected খরচ, গত মাসের সাথে তুলনা, একটা সাশ্রয়ী tip।
3) Complaint/room এ কিছু উল্লেখযোগ্য থাকলে এক লাইন।
শুধু data তে যা আছে তাই বলো, নতুন সংখ্যা বানাবে না।`, JSON.stringify(data)));
    res.json({ ok: true, text });
  } catch (e) { res.json({ ok: false, message: e.message }); }
}));

// ── Admin: dues + meals + vacancy report ─────────────────────────────────────
router.get('/admin-report', isAuthenticated, canReports, asyncHandler(async (req, res) => {
  const report = await H.getAdminReport();
  res.render('ai/admin-report', { title: 'AI Reports', user: req.session.user, report, success: [], error: [] });
}));

router.post('/admin-report/narrative', isAuthenticated, canReports, asyncHandler(async (req, res) => {
  const r = await H.getAdminReport();
  const data = {
    dues: { unpaid_count: r.dues.unpaid_count, unpaid_amount: r.dues.unpaid_amount, overdue_count: r.dues.overdue_count, overdue_amount: r.dues.overdue_amount, collected_this_month: r.dues.collected_month,
            by_month: r.dues.byMonth, top_defaulters: r.dues.defaulters.slice(0, 8).map(d => ({ name: d.name, months: d.months, total: d.total, overdue_months: d.overdue_months })) },
    meals: { month_total: r.meals.total, by_type: r.meals.byType, demand_today_tomorrow: r.meals.demand },
    seats: { capacity: r.vacancy.capacity, occupied: r.vacancy.occupied, free: r.vacancy.free },
  };
  try {
    const text = await withTimeout(ai(
      `তুমি July-6 Hall এর data analyst। Admin এর জন্য Banglish এ report summary দাও (max 180 words):
- Dues: collection অবস্থা, overdue এর ঝুঁকি, কাদের follow-up দরকার (নাম সহ top কয়েকজন)।
- Meal: কোন বেলায় demand বেশি, আজ/কাল এর জন্য kitchen কে কী জানানো উচিত।
- Seat: কত খালি, allocation এ করণীয়।
শেষে 3টি action item bullet এ। শুধু data এর সংখ্যা ব্যবহার করো।`, JSON.stringify(data)));
    res.json({ ok: true, text });
  } catch (e) { res.json({ ok: false, message: e.message }); }
}));

// ── Admin: room planner (vacancy + allocation suggestions) ───────────────────
router.get('/room-planner', isAuthenticated, isAdmin, asyncHandler(async (req, res) => {
  const { plan, rooms } = await H.planAllocations();
  res.render('ai/room-planner', { title: 'Room Planner', user: req.session.user, plan, rooms, policy: H.POLICY, success: [], error: [] });
}));

router.post('/room-planner/explain', isAuthenticated, isAdmin, asyncHandler(async (req, res) => {
  const { plan } = await H.planAllocations();
  const items = plan.filter(p => p.best).slice(0, 20).map(p => ({
    id: p.student.id, name: p.student.name, dept: p.student.department, session: p.student.session, gender: p.student.gender,
    pick: `Room ${p.best.room_number} seat ${p.best.seat}`, why: p.best.reasons,
  }));
  if (!items.length) return res.json({ ok: true, notes: {} });
  try {
    const raw = await withTimeout(ai(
      `তুমি hall allocation advisor। প্রতিটি student এর জন্য সিস্টেমের বাছাই করা room কেন ভালো তা Banglish এ ১ লাইনে লেখো, কোনো সমস্যা/ঝুঁকি থাকলে (যেমন session এর বড় ব্যবধান, ফাঁকা room) সেটাও।
শুধু JSON দাও: {"<id>":"কারণ", ...}। নতুন room বা তথ্য বানাবে না।
Policy: ${JSON.stringify(H.POLICY)}`, JSON.stringify(items), []), 30000);
    const m = raw.match(/\{[\s\S]*\}/);
    res.json({ ok: true, notes: m ? JSON.parse(m[0]) : {} });
  } catch (e) { res.json({ ok: false, message: e.message }); }
}));

// ── Admin: daily meal routine (AI posts the menu every day) ──────────────────
const db = require('../config/db');
const MR = require('../utils/mealRoutine');

router.get('/meal-routine', isAuthenticated, canMealRoutine, asyncHandler(async (req, res) => {
  const [routine] = await db.query('SELECT * FROM meal_routine ORDER BY weekday, FIELD(meal_type,"breakfast","lunch","dinner")');
  const [upcoming] = await db.query(`SELECT menu_date, meal_type, items, price, ai_generated FROM meal_menus
    WHERE menu_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 2 DAY) ORDER BY menu_date, FIELD(meal_type,'breakfast','lunch','dinner')`);
  const auto = await MR.autoEnabled();
  const aiOn = !!(process.env.GEMINI_API_KEY && !/your|here/i.test(process.env.GEMINI_API_KEY)) || !!(process.env.ANTHROPIC_API_KEY && !/your|here/i.test(process.env.ANTHROPIC_API_KEY));
  res.render('ai/meal-routine', { title: 'Meal Routine', user: req.session.user, routine, upcoming, auto, aiOn, success: [], error: [] });
}));

router.post('/meal-routine/save', isAuthenticated, canMealRoutine, asyncHandler(async (req, res) => {
  const { rows = [], auto } = req.body;
  try {
    for (const r of rows) {
      if (!MR.MEALS.includes(r.meal_type) || r.weekday < 0 || r.weekday > 6) continue;
      await db.query('REPLACE INTO meal_routine (weekday, meal_type, items_hint, price, enabled) VALUES (?,?,?,?,?)',
        [Number(r.weekday), r.meal_type, String(r.items_hint || '').slice(0, 250), Math.max(0, Number(r.price) || 0), r.enabled ? 1 : 0]);
    }
    if (typeof auto === 'boolean') await db.query('UPDATE hall_settings SET auto_meal=? WHERE id=1', [auto ? 1 : 0]);
    res.json({ ok: true });
  } catch (e) { res.json({ ok: false, message: e.message }); }
}));

router.post('/meal-routine/generate', isAuthenticated, canMealRoutine, asyncHandler(async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.body.days) || 2, 1), 7);
    const out = await MR.generateMenus({ days, io: req.app.get('io') });
    res.json({ ok: true, ...out });
  } catch (e) { res.json({ ok: false, message: e.message }); }
}));

module.exports = router;
