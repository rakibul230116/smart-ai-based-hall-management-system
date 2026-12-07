// routes/ai.js — July-6 Hall AI Features
// Smart complaint routing + notification + chatbot + notice gen + docs

const express = require('express');
const router  = express.Router();
const db      = require('../config/db');
const { isAuthenticated, isAdmin } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const clean = v => (v || '').trim().replace(/^["']|["']$/g, '');
const GEMINI_API_KEY    = clean(process.env.GEMINI_API_KEY);
const ANTHROPIC_API_KEY = clean(process.env.ANTHROPIC_API_KEY);
const isPlaceholder = k => !k || /your|here/i.test(k);
const USE_GEMINI = !isPlaceholder(GEMINI_API_KEY);
const GEMINI_BASE = clean(process.env.GEMINI_BASE_URL) || 'https://generativelanguage.googleapis.com';
const GEMINI_MODELS = [clean(process.env.GEMINI_MODEL), 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'].filter(Boolean);

if (USE_GEMINI) console.log('✨ AI provider: Gemini (free)');
else if (!isPlaceholder(ANTHROPIC_API_KEY)) console.log('✨ AI provider: Claude');
else console.warn('⚠️  No AI key set. Add GEMINI_API_KEY (free) or ANTHROPIC_API_KEY to .env');

// ── Gemini (free tier) ────────────────────────────────────────────────────────
async function callGemini(system, userMsg, history = []) {
  const contents = [...history, { role: 'user', content: userMsg }].map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: String(m.content) }],
  }));
  let lastErr;
  for (const model of [...new Set(GEMINI_MODELS)]) {
    const resp = await fetch(`${GEMINI_BASE}/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents,
        generationConfig: { maxOutputTokens: 1024 },
      }),
    });
    if (resp.ok) {
      const data = await resp.json();
      const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('');
      if (text) return text;
      lastErr = new Error('Gemini returned empty reply');
      continue;
    }
    const e = await resp.json().catch(() => ({}));
    lastErr = new Error(`[${resp.status}] ${model}: ` + (e.error?.message || 'Gemini error'));
    if (![404, 429, 503].includes(resp.status)) break; // key/permission errors: don't retry other models
  }
  throw lastErr;
}

// ── Claude API ────────────────────────────────────────────────────────────────
async function callClaudeApi(system, userMsg, history = []) {
  if (isPlaceholder(ANTHROPIC_API_KEY)) throw new Error('AI key সেট করা নেই — .env এ GEMINI_API_KEY দিন');
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 1024,
      system,
      messages: [...history, { role: 'user', content: userMsg }],
    }),
  });
  if (!resp.ok) { const e = await resp.json().catch(() => ({})); throw new Error(`[${resp.status}] ` + (e.error?.message || 'Claude API error')); }
  const data = await resp.json();
  return data.content[0].text;
}

// Single entry point used by every AI feature
async function callClaude(system, userMsg, history = []) {
  return USE_GEMINI ? callGemini(system, userMsg, history) : callClaudeApi(system, userMsg, history);
}

// ── Smart routing table ───────────────────────────────────────────────────────
const ROUTING = {
  meal:        { role:'dining_manager', label:'Dining Manager',    emoji:'🍽️' },
  food:        { role:'dining_manager', label:'Dining Manager',    emoji:'🍽️' },
  dining:      { role:'dining_manager', label:'Dining Manager',    emoji:'🍽️' },
  kitchen:     { role:'dining_manager', label:'Dining Manager',    emoji:'🍽️' },
  fire:        { role:'provost',        label:'Hall Provost',      emoji:'🔥' },
  emergency:   { role:'provost',        label:'Hall Provost',      emoji:'🚨' },
  electrical:  { role:'provost',        label:'Hall Provost',      emoji:'⚡' },
  gas:         { role:'provost',        label:'Hall Provost',      emoji:'💨' },
  structural:  { role:'provost',        label:'Hall Provost',      emoji:'🏗️' },
  plumbing:    { role:'maintenance',    label:'Maintenance Staff', emoji:'🔧' },
  water:       { role:'maintenance',    label:'Maintenance Staff', emoji:'💧' },
  cleaning:    { role:'maintenance',    label:'Maintenance Staff', emoji:'🧹' },
  maintenance: { role:'maintenance',    label:'Maintenance Staff', emoji:'🔨' },
  toilet:      { role:'maintenance',    label:'Maintenance Staff', emoji:'🚽' },
  security:    { role:'security',       label:'Security Guard',    emoji:'🛡️' },
  theft:       { role:'security',       label:'Security Guard',    emoji:'🔒' },
  fight:       { role:'security',       label:'Security Guard',    emoji:'⚠️' },
  harassment:  { role:'security',       label:'Security Guard',    emoji:'🚨' },
  wifi:        { role:'admin',          label:'Admin (IT)',        emoji:'📶' },
  internet:    { role:'admin',          label:'Admin (IT)',        emoji:'🌐' },
  payment:     { role:'admin',          label:'Admin',             emoji:'💳' },
  fee:         { role:'admin',          label:'Admin',             emoji:'💰' },
  other:       { role:'admin',          label:'Admin',             emoji:'📋' },
};

// ── Page routes ───────────────────────────────────────────────────────────────
router.get('/chat',               isAuthenticated, (req,res) => res.render('ai/chat',            { title:'AI Assistant',       user:req.session.user, success:[], error:[] }));
router.get('/smart-complaint',    isAuthenticated, (req,res) => res.render('ai/smart-complaint', { title:'Smart Complaint',    user:req.session.user, success:[], error:[] }));
router.get('/notice-generator',   isAuthenticated, isAdmin, asyncHandler(async (req,res) => {
  let people = [];
  try { [people] = await db.query(`SELECT id,name,designation,role_type FROM administration WHERE role_type IN ('provost','assistant_provost','staff') ORDER BY FIELD(role_type,'provost','assistant_provost','staff'), display_order, id`); } catch(e) {}
  const today = new Date().toISOString().slice(0,10);
  res.render('ai/notice-generator', { title:'AI Notice Generator', user:req.session.user, people, today, success:[], error:[] });
}));
router.get('/document-generator', isAuthenticated, isAdmin, asyncHandler(async (req,res) => {
  const [students] = await db.query(`SELECT u.id, u.name, u.student_id, u.department, r.room_number
    FROM users u LEFT JOIN room_allocations ra ON u.id=ra.student_id AND ra.status='active' LEFT JOIN rooms r ON ra.room_id=r.id
    WHERE u.role='student' AND u.status='active' ORDER BY u.name`);
  res.render('ai/document-generator', { title:'Document Generator', user:req.session.user, students, success:[], error:[] });
}));

// Hall ID card (printable, admin only) — plain data, no AI involved
router.get('/id-card/:id', isAuthenticated, isAdmin, asyncHandler(async (req,res) => {
  const [[s]] = await db.query(`SELECT u.*, r.room_number, r.floor, ra.seat_number FROM users u
    LEFT JOIN room_allocations ra ON u.id=ra.student_id AND ra.status='active' LEFT JOIN rooms r ON ra.room_id=r.id
    WHERE u.id=? AND u.role='student'`, [req.params.id]);
  if (!s) return res.status(404).send('Student not found');
  let provost = null, settings = {};
  try { [[provost]] = await db.query(`SELECT name, designation FROM administration WHERE role_type='provost' ORDER BY display_order, id LIMIT 1`); } catch(e) {}
  try { [[settings]] = await db.query('SELECT * FROM hall_settings WHERE id=1'); } catch(e) {}
  res.render('ai/id-card', { s, provost: provost || {}, settings: settings || {}, issued: new Date() });
}));
router.get('/analytics',          isAuthenticated, isAdmin, (req,res) => res.render('ai/analytics',          { title:'Smart Analytics',     user:req.session.user, success:[], error:[] }));

// ═════════════════════════════════════════════════════════════════════════════
// API 1 — AI CHATBOT
// POST /ai/chat   body: { message, history }
// ═════════════════════════════════════════════════════════════════════════════
router.post('/chat', isAuthenticated, asyncHandler(async (req, res) => {
  const { message, history = [] } = req.body;
  const user = req.session.user;

  const [[student]] = user.role === 'student'
    ? await db.query(`SELECT u.*, r.room_number, r.floor
        FROM users u
        LEFT JOIN room_allocations ra ON u.id=ra.student_id AND ra.status='active'
        LEFT JOIN rooms r ON ra.room_id=r.id
        WHERE u.id=?`, [user.id])
    : [[{}]];

  const [pending] = user.role === 'student'
    ? await db.query(`SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS months FROM monthly_dues WHERE student_id=? AND status='unpaid'`, [user.id])
    : [[]];

  const [notices] = await db.query(`SELECT title FROM notices WHERE status!='expired' ORDER BY created_at DESC LIMIT 3`);

  const [myComplaints] = user.role === 'student'
    ? await db.query(`SELECT subject, status FROM complaints WHERE student_id=? ORDER BY created_at DESC LIMIT 3`, [user.id])
    : [[]];

  const H = require('../utils/hallData');
  let vacancy = '', mealLine = '', duesLine = '';
  try { vacancy = H.vacancySummaryText(await H.getVacancy()); } catch (e) { console.error('chat vacancy:', e.message); }
  if (user.role === 'student') {
    try {
      const r = await H.getStudentReport(user.id);
      mealLine = `এই মাসে meal: ${r.meals.qty}টি token, মোট ৳${r.meals.total}, projected ৳${r.meals.projected}, গত মাসে ৳${r.meals.lastMonthTotal}`;
      duesLine = r.dues.unpaid.map(d => `${d.month} ${d.year} ৳${d.amount}${d.overdue ? ' (overdue)' : ''}`).join(', ');
    } catch (e) { console.error('chat report:', e.message); }
  }

  let menuLine = '';
  try {
    const [menus] = await db.query(`SELECT meal_type, items, price FROM meal_menus WHERE menu_date=CURDATE() ORDER BY FIELD(meal_type,'breakfast','lunch','dinner')`);
    menuLine = menus.map(m => `${m.meal_type}: ${m.items} (৳${m.price})`).join(' | ');
  } catch (e) {}

  const system = `তুমি July-6 Hall, PUST (Pabna University of Science and Technology) এর AI Assistant। তোমার নাম "HMS AI"।
Bangla এবং English দুই ভাষায় কথা বলো। User যে ভাষায় লিখবে তুমি সেই ভাষায় উত্তর দাও। Concise ও helpful থাকো।

Current user:
- নাম: ${user.name}
- Role: ${user.role}
- Room: ${student.room_number || 'Assigned নেই'}
- Floor: ${student.floor || '—'}
- Pending dues: ৳${pending[0]?.total || 0}${duesLine ? ' (' + duesLine + ')' : ''}
- ${mealLine || 'Meal data: n/a'}
- আজকের menu: ${menuLine || 'এখনো দেওয়া হয়নি'}
- Seat খালি: ${vacancy || 'তথ্য নেই'}
- My complaints: ${myComplaints.map(c=>`${c.subject}(${c.status})`).join(', ') || 'কোনোটি নেই'}
- Latest notices: ${notices.map(n=>n.title).join(' | ') || 'নেই'}

Hall info:
- Hall fee: প্রতি মাসের শেষ দিনের মধ্যে bKash এ দিতে হবে
- Visitor hours: সকাল ৮টা – রাত ৮টা, Quiet hours: রাত ১০টা – সকাল ৭টা
- Complaints 24-72 ঘণ্টায় resolve হয়, WiFi password: Office থেকে নিতে হবে
- Dining: Breakfast 7-9AM, Lunch 12-2PM, Dinner 7-9PM
শুধু hall-related বিষয়ে সাহায্য করো।`;

  try {
    const reply = await callClaude(system, message, history.slice(-10));
    res.json({ ok: true, reply });
  } catch (err) {
    console.error('AI chat error:', err.message);
    res.json({ ok: false, reply: '❌ AI সাময়িকভাবে unavailable। ' + (err.message || '') });
  }
}));

// ═════════════════════════════════════════════════════════════════════════════
// API 2 — SMART COMPLAINT SUBMIT (AI routing + socket notification)
// POST /ai/smart-complaint
// ═════════════════════════════════════════════════════════════════════════════
router.post('/smart-complaint', isAuthenticated, asyncHandler(async (req, res) => {
  const { subject, description, location } = req.body;
  const user = req.session.user;
  if (!subject || !description) return res.json({ ok:false, message:'Subject এবং description দিন।' });

  const { triageComplaint, applyTriage, PRIORITY_LABEL } = require('../utils/complaintTriage');
  const t = await triageComplaint({ subject, description, location });
  const [result] = await db.query(
    `INSERT INTO complaints (student_id, subject, description, category, status) VALUES (?,?,?,?,'pending')`,
    [user.id, subject, description, t.dbCategory]
  );
  await applyTriage(req.app, result.insertId, t, { subject, location, reportedBy: user.name, room: user.room_number });

  const who = t.assignee ? `${t.assignee.name} (${t.assignee.designation || t.route.label})` : 'Admin';
  res.json({
    ok: true, complaintId: result.insertId, category: t.category, severity: PRIORITY_LABEL[t.priority],
    notifyTarget: who, notifyEmoji: t.route.emoji, aiResponse: t.aiResponse,
    message: `Complaint submitted! ${t.route.emoji} ${who} কে notify করা হয়েছে।`,
  });
}));

// ═════════════════════════════════════════════════════════════════════════════
// API 3 — AI COMPLAINT REPLY DRAFT (admin)
// POST /ai/complaint-reply   body: { complaint_id }
// ═════════════════════════════════════════════════════════════════════════════
router.post('/complaint-reply', isAuthenticated, isAdmin, asyncHandler(async (req, res) => {
  const [[c]] = await db.query(
    `SELECT c.*, u.name AS student_name FROM complaints c JOIN users u ON c.student_id=u.id WHERE c.id=?`,
    [req.body.complaint_id]
  );
  if (!c) return res.json({ ok:false, message:'Not found' });

  try {
    const raw = await callClaude(
      `তুমি July-6 Hall এর admin। Complaint এর professional response Banglish এ 2-3 sentence এ draft করো।
JSON: {"response":"...","priority":"high/medium/low","days":1-5}`,
      `Category:${c.category}, Subject:${c.subject}, Description:${c.description}, Student:${c.student_name}`
    );
    const m = raw.match(/\{[\s\S]*?\}/);
    const p = m ? JSON.parse(m[0]) : { response: raw, priority:'medium', days:2 };
    res.json({ ok:true, ...p });
  } catch(err) { res.json({ ok:false, message:err.message }); }
}));

// ═════════════════════════════════════════════════════════════════════════════
// API 4 — AI NOTICE GENERATOR (admin)
// POST /ai/generate-notice   body: { topic, language }
// ═════════════════════════════════════════════════════════════════════════════
router.post('/generate-notice', isAuthenticated, isAdmin, asyncHandler(async (req, res) => {
  const { topic, language='bangla', date, signer_name, signer_designation } = req.body;
  if (!topic) return res.json({ ok:false, message:'Topic দিন।' });
  try {
    // Date + signature are NOT written by AI — they come from the admin's input.
    const d = date ? new Date(date) : new Date();
    const dateStr = isNaN(d) ? new Date().toLocaleDateString('en-GB') : d.toLocaleDateString('en-GB');
    let name = (signer_name || '').trim(), desig = (signer_designation || '').trim();
    if (!name) {
      const [[prov]] = await db.query(`SELECT name, designation FROM administration WHERE role_type='provost' ORDER BY display_order, id LIMIT 1`).catch(() => [[null]]);
      if (prov) { name = prov.name; desig = desig || prov.designation || 'Provost'; }
      else { name = req.session.user.name; desig = desig || 'Admin'; }
    }
    const body = await callClaude(
      `তুমি July-6 Hall, PUST এর official notice writer।
${language==='bangla'?'সম্পূর্ণ বাংলায় লিখো।':'Write in English.'}
Format: প্রথম লাইনে শুধু Title, তারপর Body (2-3 paragraph)।
তারিখ, স্বাক্ষর, নাম, পদবি, যোগাযোগ কিছুই লিখবে না — এগুলো সিস্টেম নিজে যোগ করবে। শুধু title ও body দাও।`,
      `Topic: "${topic}"`
    );
    const title = body.split('\n')[0].replace(/[*#\[\]]/g,'').trim().slice(0, 120);
    const label = language==='bangla' ? 'তারিখ' : 'Date';
    const notice = `${body.trim()}\n\n${label}: ${dateStr}\n\n${name}\n${desig}\nJuly-6 Hall, PUST`;
    const urgent = /জরুরি|emergency|fire|বিদ্যুৎ|shutdown|বন্ধ/i.test(topic);
    res.json({ ok:true, notice, title, priority: urgent?'high':'normal', date: d.toISOString().slice(0,10) });
  } catch(err) { res.json({ ok:false, message:err.message }); }
}));

// POST /ai/post-notice — saves the generated notice and reports real success/failure
router.post('/post-notice', isAuthenticated, isAdmin, asyncHandler(async (req, res) => {
  let { title, content, priority, publish_date } = req.body;
  title = String(title || '').replace(/[*#]/g, '').trim().slice(0, 200);
  content = String(content || '').trim();
  if (!title || !content) return res.json({ ok:false, message:'Title বা content খালি।' });
  try {
    const [r] = await db.query(
      'INSERT INTO notices (title, content, posted_by, priority, publish_date, status) VALUES (?, ?, ?, ?, ?, "active")',
      [title, content, req.session.user.id, priority === 'urgent' ? 'urgent' : 'normal', publish_date || null]
    );
    req.app.get('io')?.emit('notice:changed', {});
    res.json({ ok:true, id:r.insertId });
  } catch (err) {
    console.error('post-notice error:', err.message);
    res.json({ ok:false, message:'Save হয়নি: ' + err.message });
  }
}));

// ═════════════════════════════════════════════════════════════════════════════
// API 5 — AI DOCUMENT GENERATOR
// POST /ai/generate-document   body: { type, student_id? }
// ═════════════════════════════════════════════════════════════════════════════
router.post('/generate-document', isAuthenticated, isAdmin, asyncHandler(async (req, res) => {
  const targetId = req.body.student_id;
  if (!targetId) return res.json({ ok:false, message:'Student select করুন।' });

  const [[s]] = await db.query(
    `SELECT u.*, r.room_number FROM users u
     LEFT JOIN room_allocations ra ON u.id=ra.student_id AND ra.status='active'
     LEFT JOIN rooms r ON ra.room_id=r.id WHERE u.id=?`, [targetId]
  );
  if (!s) return res.json({ ok:false, message:'Student not found' });

  const today = new Date().toLocaleDateString('en-GB');
  const prompts = {
    'leaving-certificate': `Write an official Hall Leaving Certificate for: Name:${s.name}, Student ID:${s.student_id}, Dept:${s.department||'N/A'}, Room:${s.room_number||'N/A'}, Hall:July-6 Hall PUST, Date:${today}. State conduct was satisfactory, dues cleared, free to vacate. Signed by Hall Provost.`,
    'character-certificate': `Write an official Character Certificate for: Name:${s.name}, Student ID:${s.student_id}, Dept:${s.department||'N/A'}, Hall:July-6 Hall PUST, Date:${today}. Mention good conduct. Signed by Hall Provost.`,
    'residence-proof': `Write a Residence Proof / Bonafide Letter for: Name:${s.name}, Student ID:${s.student_id}, Room:${s.room_number||'N/A'}, Hall:July-6 Hall PUST, Date:${today}. Certify bonafide resident. Signed by Hall Provost.`,
  };
  try {
    const document = await callClaude('তুমি July-6 Hall, PUST এর official document writer। Formal, professional। শুধু document text দাও।', prompts[req.body.type] || `Generate ${req.body.type} for ${s.name}`);
    res.json({ ok:true, document, student_name:s.name });
  } catch(err) { res.json({ ok:false, message:err.message }); }
}));

// ═════════════════════════════════════════════════════════════════════════════
// API 6 — AI ANALYTICS (admin)
// GET /ai/analytics-data
// ═════════════════════════════════════════════════════════════════════════════
router.get('/analytics-data', isAuthenticated, isAdmin, asyncHandler(async (req, res) => {
  const [[stats]] = await db.query(`SELECT
    (SELECT COUNT(*) FROM users WHERE role='student' AND status='active') AS total_students,
    (SELECT COUNT(*) FROM rooms) AS total_rooms,
    (SELECT COUNT(*) FROM rooms WHERE status!='maintenance' AND occupied<capacity) AS available_rooms,
    (SELECT COUNT(*) FROM complaints WHERE status='pending') AS pending_complaints,
    (SELECT COUNT(*) FROM complaints WHERE status='resolved') AS resolved_complaints,
    (SELECT COALESCE(SUM(amount),0) FROM monthly_dues WHERE status='paid' AND MONTH(paid_on)=MONTH(NOW()) AND YEAR(paid_on)=YEAR(NOW())) AS monthly_revenue,
    (SELECT COALESCE(SUM(amount),0) FROM monthly_dues WHERE status='unpaid') AS pending_revenue`);

  const [byCategory] = await db.query(`SELECT category, COUNT(*) AS count FROM complaints GROUP BY category ORDER BY count DESC`);

  let insight = 'AI analysis unavailable. Check GEMINI_API_KEY in .env.';
  try {
    insight = await callClaude(
      `তুমি July-6 Hall, PUST এর data analyst। Hall data দেখে বাংলায় key insights, সমস্যা, এবং 3টি recommendation দাও। Max 150 words।`,
      `Stats: ${JSON.stringify({...stats, byCategory})}`
    );
  } catch(e) {}
  res.json({ ok:true, stats, byCategory, insight });
}));

router.callClaude = callClaude;
module.exports = router;
