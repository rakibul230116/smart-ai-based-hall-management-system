const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { STAFF_TYPES } = require('../utils/staffTypes');
const H = require('../utils/hallData');

const me = req => req.session.user;
const typeOf = req => STAFF_TYPES[me(req).staff_type] || { label: 'Staff', emoji: '👤', route: '' };
const render = (req, res, view, data = {}) => res.render('staff/' + view, { user: me(req), T: typeOf(req), ...data });
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Complaints this staff member is responsible for
const SCOPE_SQL = `(c.notify_role = ? OR c.assigned_user_id = ?)`;
const COMPLAINT_SELECT = `SELECT c.*, u.name AS student_name, u.student_id AS sid, u.phone AS student_phone, r.room_number
  FROM complaints c JOIN users u ON c.student_id=u.id
  LEFT JOIN room_allocations ra ON ra.student_id=u.id AND ra.status='active' LEFT JOIN rooms r ON r.id=ra.room_id`;

// ── Dashboard ────────────────────────────────────────────────────────────────
exports.dashboard = async (req, res) => {
  const t = typeOf(req), u = me(req);
  const [[mine]] = await db.query(`SELECT COALESCE(SUM(status='pending'),0) AS pending, COALESCE(SUM(status='in_progress'),0) AS in_progress,
      COALESCE(SUM(status='resolved'),0) AS resolved FROM complaints c WHERE ${SCOPE_SQL}`, [t.route, u.id]);
  const [urgent] = await db.query(`${COMPLAINT_SELECT} WHERE ${SCOPE_SQL} AND c.status!='resolved' ORDER BY c.priority DESC, c.created_at ASC LIMIT 5`, [t.route, u.id]);
  const data = { mine, urgent };

  if (t.oversight || t.reports) {
    const rep = await H.getAdminReport();
    data.rep = rep;
    const [crit] = await db.query(`${COMPLAINT_SELECT} WHERE c.status!='resolved' AND c.priority>=3 ORDER BY c.priority DESC, c.created_at ASC LIMIT 6`);
    data.critical = crit;
    const [[cc]] = await db.query(`SELECT COUNT(*) AS n FROM complaints WHERE status!='resolved'`);
    data.openAll = cc.n;
  }
  if (t.dining) {
    const [today] = await db.query(`SELECT mm.id, mm.meal_type, mm.items, mm.price, COALESCE(SUM(CASE WHEN mt.status!='cancelled' THEN mt.quantity END),0) AS sold,
        COALESCE(SUM(CASE WHEN mt.status='used' THEN mt.quantity END),0) AS used
      FROM meal_menus mm LEFT JOIN meal_tokens mt ON mt.menu_id=mm.id WHERE mm.menu_date=CURDATE() GROUP BY mm.id ORDER BY FIELD(mm.meal_type,'breakfast','lunch','dinner')`);
    const [[m]] = await db.query(`SELECT COALESCE(SUM(total_amount),0) AS total FROM meal_tokens WHERE status!='cancelled' AND MONTH(purchase_date)=MONTH(NOW()) AND YEAR(purchase_date)=YEAR(NOW())`);
    data.today = today; data.monthSales = m.total;
  }
  render(req, res, 'dashboard', { title: 'Dashboard', ...data });
};

// ── Tasks (my complaints) / All complaints for Provost ───────────────────────
async function listComplaints(req, res, all) {
  const t = typeOf(req), u = me(req);
  const { status, priority } = req.query;
  const where = [], params = [];
  if (!all) { where.push(SCOPE_SQL); params.push(t.route, u.id); }
  if (status) { where.push('c.status=?'); params.push(status); }
  if (priority) { where.push('c.priority=?'); params.push(Number(priority)); }
  const [rows] = await db.query(`${COMPLAINT_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY (c.status='resolved'), c.priority DESC, c.created_at ASC`, params);
  render(req, res, 'tasks', { title: all ? 'All Complaints' : 'My Tasks', rows, all, status: status || '', priority: priority || '' });
}
exports.tasks = (req, res) => listComplaints(req, res, false);
exports.allComplaints = (req, res) => listComplaints(req, res, true);

exports.updateComplaint = async (req, res) => {
  const t = typeOf(req), u = me(req);
  const { status, note } = req.body;
  if (!['in_progress', 'resolved'].includes(status)) { req.flash('error', 'Invalid status.'); return res.redirect(req.get('Referer') || '/staff/tasks'); }
  const [[c]] = await db.query(`SELECT * FROM complaints c WHERE c.id=? AND (${t.oversight ? '1=1' : SCOPE_SQL})`, t.oversight ? [req.params.id] : [req.params.id, t.route, u.id]);
  if (!c) { req.flash('error', 'এই complaint আপনার নয়।'); return res.redirect(req.get('Referer') || '/staff/tasks'); }
  const reply = note && note.trim() ? `[${u.name} — ${t.label}] ${note.trim()}` : c.admin_reply;
  await db.query('UPDATE complaints SET status=?, admin_reply=?, replied_at=NOW(), assigned_user_id=COALESCE(assigned_user_id, ?), assigned_name=COALESCE(assigned_name, ?), assigned_designation=COALESCE(assigned_designation, ?) WHERE id=?',
    [status, reply, u.id, u.name, t.label, c.id]);
  const io = req.app.get('io');
  if (io) io.to('admin').emit('complaint:updated', { id: c.id, status, by: u.name });
  req.flash('success', status === 'resolved' ? '✅ Complaint resolved হিসেবে mark করা হয়েছে।' : '🔄 কাজ শুরু হয়েছে।');
  res.redirect(req.get('Referer') || '/staff/tasks');
};

// ── Provost: students (read-only) & notices ─────────────────────────────────
exports.students = async (req, res) => {
  const [students] = await db.query(`SELECT u.id, u.name, u.student_id, u.department, u.session, u.phone, r.room_number, ra.seat_number,
      (SELECT COUNT(*) FROM monthly_dues d WHERE d.student_id=u.id AND d.status='unpaid') AS unpaid
    FROM users u LEFT JOIN room_allocations ra ON ra.student_id=u.id AND ra.status='active' LEFT JOIN rooms r ON r.id=ra.room_id
    WHERE u.role='student' AND u.status='active' ORDER BY u.name`);
  render(req, res, 'students', { title: 'Students', students });
};

exports.notices = async (req, res) => {
  const [notices] = await db.query(`SELECT n.*, u.name AS posted_by_name FROM notices n JOIN users u ON n.posted_by=u.id ORDER BY n.created_at DESC LIMIT 30`);
  render(req, res, 'notices', { title: 'Notices', notices, today: ymd(new Date()) });
};
exports.addNotice = async (req, res) => {
  const t = typeOf(req), u = me(req);
  const { title, content, priority, publish_date } = req.body;
  if (!title || !content) { req.flash('error', 'Title ও content দিন।'); return res.redirect('/staff/notices'); }
  const d = publish_date ? new Date(publish_date) : new Date();
  const signed = `${content.trim()}\n\nতারিখ: ${d.toLocaleDateString('en-GB')}\n\n${u.name}\n${t.label}\nJuly-6 Hall, PUST`;
  await db.query('INSERT INTO notices (title, content, posted_by, priority, publish_date, status) VALUES (?,?,?,?,?,"active")',
    [String(title).slice(0, 200), signed, u.id, priority === 'urgent' ? 'urgent' : 'normal', publish_date || null]);
  req.app.get('io')?.emit('notice:changed', {});
  req.flash('success', 'Notice post হয়েছে।');
  res.redirect('/staff/notices');
};

// ── Reports (Provost / Accountant) reuse the AI report page ──────────────────
exports.reports = async (req, res) => {
  const report = await H.getAdminReport();
  res.render('ai/admin-report', { title: 'AI Reports', user: me(req), report, success: [], error: [] });
};

// ── Dining manager: menus + token counter ────────────────────────────────────
exports.menus = async (req, res) => {
  const [menus] = await db.query(`SELECT mm.*, u.name AS created_by_name FROM meal_menus mm JOIN users u ON mm.created_by=u.id
    WHERE mm.menu_date >= DATE_SUB(CURDATE(), INTERVAL 1 DAY) ORDER BY mm.menu_date, FIELD(mm.meal_type,'breakfast','lunch','dinner')`);
  render(req, res, 'menus', { title: 'Meal Menus', menus, today: ymd(new Date()) });
};
exports.addMenu = async (req, res) => {
  const { menu_date, meal_type, items, price } = req.body;
  try {
    await db.query('INSERT INTO meal_menus (menu_date, meal_type, items, price, created_by) VALUES (?,?,?,?,?)', [menu_date, meal_type, items, price, me(req).id]);
    req.app.get('io')?.emit('menu:changed', {});
    req.flash('success', 'Menu যোগ হয়েছে।');
  } catch { req.flash('error', 'এই তারিখ ও বেলার menu আগেই আছে।'); }
  res.redirect('/staff/menus');
};
exports.deleteMenu = async (req, res) => {
  await db.query('DELETE FROM meal_menus WHERE id=?', [req.params.id]);
  req.app.get('io')?.emit('menu:changed', {});
  req.flash('success', 'Menu মুছে ফেলা হয়েছে।');
  res.redirect('/staff/menus');
};

exports.tokens = async (req, res) => {
  const [tokens] = await db.query(`SELECT mt.id, mt.token_code, mt.quantity, mt.status, mm.meal_type, u.name, u.student_id
    FROM meal_tokens mt JOIN meal_menus mm ON mt.menu_id=mm.id JOIN users u ON mt.student_id=u.id
    WHERE mm.menu_date=CURDATE() AND mt.status!='cancelled' ORDER BY FIELD(mm.meal_type,'breakfast','lunch','dinner'), u.name`);
  render(req, res, 'tokens', { title: 'Token Counter', tokens });
};
exports.useToken = async (req, res) => {
  const code = String(req.body.token_code || '').trim();
  const [[t]] = await db.query(`SELECT mt.*, mm.menu_date, mm.meal_type, u.name FROM meal_tokens mt JOIN meal_menus mm ON mt.menu_id=mm.id JOIN users u ON mt.student_id=u.id WHERE mt.token_code=?`, [code]);
  if (!t) req.flash('error', `❌ "${code}" নামে কোনো token নেই।`);
  else if (t.status === 'used') req.flash('error', `⚠️ ${t.name} এর এই token আগেই ব্যবহার হয়েছে।`);
  else if (t.status === 'cancelled') req.flash('error', `⚠️ ${t.name} এর token বাতিল করা।`);
  else if (ymd(new Date(t.menu_date)) !== ymd(new Date())) req.flash('error', `⚠️ এই token আজকের নয় (${new Date(t.menu_date).toLocaleDateString('en-GB')})।`);
  else {
    await db.query(`UPDATE meal_tokens SET status='used' WHERE id=?`, [t.id]);
    req.flash('success', `✅ ${t.name} — ${t.meal_type} (${t.quantity}টি) নেওয়া হয়েছে।`);
  }
  res.redirect('/staff/tokens');
};

// ── Accountant: dues ─────────────────────────────────────────────────────────
exports.dues = async (req, res) => {
  const f = req.query.filter || 'unpaid';
  let where = `md.status='unpaid'`;
  if (f === 'overdue') where += ' AND md.due_date < CURDATE()';
  if (f === 'paid') where = `md.status='paid'`;
  const [dues] = await db.query(`SELECT md.*, u.name, u.student_id FROM monthly_dues md JOIN users u ON md.student_id=u.id WHERE ${where}
    ORDER BY md.due_date ASC, u.name LIMIT 300`);
  render(req, res, 'dues', { title: 'Dues', dues, filter: f });
};
exports.payDue = async (req, res) => {
  const { payment_method, transaction_id } = req.body;
  const [[due]] = await db.query('SELECT * FROM monthly_dues WHERE id=? AND status="unpaid"', [req.params.id]);
  if (due) {
    await db.query('UPDATE monthly_dues SET status="paid", paid_on=NOW() WHERE id=?', [due.id]);
    await db.query('INSERT INTO payments (student_id, payment_type, amount, month, year, payment_method, transaction_id, status) VALUES (?, "hall_fee", ?, ?, ?, ?, ?, "paid")',
      [due.student_id, due.amount, due.month, due.year, payment_method || 'cash', transaction_id || null]);
    req.flash('success', 'Payment গ্রহণ করা হয়েছে।');
  }
  res.redirect('/staff/dues?filter=' + (req.query.filter || 'unpaid'));
};

// ── Password ─────────────────────────────────────────────────────────────────
exports.passwordPage = (req, res) => render(req, res, 'password', { title: 'Change Password' });
exports.changePassword = async (req, res) => {
  const { current, password, confirm } = req.body;
  const [[row]] = await db.query('SELECT password FROM users WHERE id=?', [me(req).id]);
  if (!row || !(await bcrypt.compare(current || '', row.password))) req.flash('error', 'বর্তমান password ভুল।');
  else if (!password || password.length < 6) req.flash('error', 'নতুন password কমপক্ষে ৬ অক্ষর হতে হবে।');
  else if (password !== confirm) req.flash('error', 'Password দুটি মিলছে না।');
  else { await db.query('UPDATE users SET password=? WHERE id=?', [await bcrypt.hash(password, 10), me(req).id]); req.flash('success', 'Password বদলানো হয়েছে।'); }
  res.redirect('/staff/password');
};
