// AI + keyword triage for complaints: category, priority, who to notify.
const db = require('../config/db');

// priority: 4 = critical, 3 = high, 2 = medium, 1 = low
const PRIORITY_LABEL = { 4: 'Critical', 3: 'High', 2: 'Medium', 1: 'Low' };

// category → who handles it (role key, label, designation keywords to match in `administration`)
const ROUTES = {
  food:        { role: 'dining_manager', staffType: 'dining_manager', label: 'Dining Manager',    emoji: '🍽️', match: ['dining', 'mess', 'canteen', 'kitchen', 'ডাইনিং'] },
  fire:        { role: 'provost',        staffType: 'provost',        label: 'Hall Provost',      emoji: '🔥', match: [], provost: true },
  emergency:   { role: 'provost',        staffType: 'provost',        label: 'Hall Provost',      emoji: '🚨', match: [], provost: true },
  harassment:  { role: 'provost',        staffType: 'provost',        label: 'Hall Provost',      emoji: '🚨', match: [], provost: true },
  electrical:  { role: 'electrician',    staffType: 'electrician',    label: 'Electrician',       emoji: '⚡', match: ['electric', 'ইলেক'] },
  water:       { role: 'maintenance',    staffType: 'maintenance',    label: 'Maintenance Staff', emoji: '💧', match: ['maint', 'plumb', 'engineer', 'মেইনটেন'] },
  maintenance: { role: 'maintenance',    staffType: 'maintenance',    label: 'Maintenance Staff', emoji: '🔧', match: ['maint', 'engineer', 'মেইনটেন'] },
  cleaning:    { role: 'cleaner',        staffType: 'cleaner',        label: 'Cleaning Staff',    emoji: '🧹', match: ['clean', 'sweeper', 'পরিচ্ছন্ন'] },
  security:    { role: 'security',       staffType: 'security',       label: 'Security Guard',    emoji: '🛡️', match: ['secur', 'guard', 'নিরাপত্তা'] },
  wifi:        { role: 'admin',          staffType: null,             label: 'Admin (IT)',        emoji: '📶', match: [] },
  payment:     { role: 'accountant',     staffType: 'accountant',     label: 'Accountant / Office', emoji: '💳', match: ['office', 'accountant'] },
  other:       { role: 'admin',          staffType: null,             label: 'Admin',             emoji: '📋', match: [] },
};

// Fallback when AI is down / rate-limited
const KEYWORDS = [
  ['fire',       4, /আগুন|fire|smoke|ধোঁয়া|short.?circuit|spark/i],
  ['emergency',  4, /emergency|জরুরি|অসুস্থ|ambulance|injur|আহত|unconscious/i],
  ['harassment', 4, /harass|ragging|র‍্যাগ|মারামারি|fight|threat|হুমকি|bully/i],
  ['security',   3, /theft|চুরি|stolen|security|নিরাপত্তা|বহিরাগত|intruder/i],
  ['electrical', 3, /বিদ্যুৎ|electric|fan|ফ্যান|light|লাইট|বাতি|socket|switch|সুইচ|power/i],
  ['food',       2, /খাবার|food|meal|dining|পোকা|rice|ভাত|mess|kitchen|রান্না/i],
  ['cleaning',   2, /নোংরা|dirty|clean|পরিষ্কার|ময়লা|garbage|trash/i],
  ['water',      3, /পানি|water|tap|ট্যাপ|toilet|টয়লেট|bathroom|বাথরুম|leak|pipe/i],
  ['wifi',       2, /wifi|wi-fi|internet|ইন্টারনেট|network/i],
  ['payment',    1, /payment|fee|bkash|বিকাশ|due|বকেয়া|টাকা/i],
  ['maintenance',2, /ভাঙা|broken|repair|মেরামত|door|দরজা|window|জানালা|bed|খাট|lock|তালা/i],
];

function keywordTriage(text) {
  for (const [cat, pr, re] of KEYWORDS) if (re.test(text)) return { category: cat, priority: pr };
  return { category: 'other', priority: 2 };
}

const toPriority = sev => ({ critical: 4, high: 3, medium: 2, low: 1 }[String(sev || '').toLowerCase()] || 2);
const toDbCategory = c =>
  ['water', 'plumbing', 'toilet'].includes(c) ? 'water'
  : ['electrical', 'fire', 'gas'].includes(c) ? 'electricity'
  : ['meal', 'food', 'dining', 'kitchen'].includes(c) ? 'food'
  : ['security', 'theft', 'fight', 'harassment'].includes(c) ? 'security'
  : ['maintenance', 'structural', 'cleaning'].includes(c) ? 'maintenance'
  : 'other';

function normalizeCategory(c) {
  c = String(c || 'other').toLowerCase().trim();
  const map = { meal: 'food', dining: 'food', kitchen: 'food', plumbing: 'water', toilet: 'water', gas: 'emergency',
                structural: 'maintenance', theft: 'security', fight: 'harassment', internet: 'wifi', fee: 'payment' };
  c = map[c] || c;
  return ROUTES[c] ? c : 'other';
}

// Pick who handles it: 1) a staff ACCOUNT of the right type (the least busy one),
// 2) a person listed in Administration (display only, no login), 3) otherwise the Admin.
// The Provost is only ever picked automatically for fire/emergency/harassment.
async function findAssignee(route) {
  const { STAFF_TYPES } = require('./staffTypes');
  try {
    if (route.staffType) {
      const [rows] = await db.query(
        `SELECT u.id, u.name, u.phone,
           (SELECT COUNT(*) FROM complaints c WHERE c.assigned_user_id=u.id AND c.status!='resolved') AS open_n
         FROM users u WHERE u.role='staff' AND u.status='active' AND u.staff_type=? ORDER BY open_n ASC, u.id ASC LIMIT 1`, [route.staffType]);
      if (rows[0]) return { userId: rows[0].id, adminId: null, name: rows[0].name, designation: STAFF_TYPES[route.staffType].label, phone: rows[0].phone };
    }
    const [people] = await db.query('SELECT * FROM administration ORDER BY FIELD(role_type,"staff","assistant_provost","provost","contact"), display_order, id');
    let hit = null;
    if (route.provost) hit = people.find(p => p.role_type === 'provost');
    else if (route.match.length) hit = people.find(p => p.role_type !== 'provost' && route.match.some(k => `${p.designation || ''} ${p.department || ''}`.toLowerCase().includes(k.toLowerCase())));
    return hit ? { userId: null, adminId: hit.id, name: hit.name, designation: hit.designation || hit.role_type, phone: hit.phone } : null;
  } catch (e) { return null; }
}

// AI sometimes calls any electrical fault "fire"/"emergency" and wakes the Provost.
// Only keep fire/emergency when the text really talks about fire, smoke, shock, injury etc.
const REAL_EMERGENCY = /আগুন|fire|smoke|ধোঁয়া|spark|স্পার্ক|শক|shock|electrocut|গ্যাস|gas|ambulance|injur|আহত|অজ্ঞান|unconscious|অসুস্থ/i;
const ELECTRICAL = /বিদ্যুৎ|current|electric|fan|ফ্যান|light|লাইট|বাতি|socket|সকেট|switch|সুইচ|power|লোডশেডিং|voltage|wire|তার/i;
function guardCategory(category, text, priority) {
  if ((category === 'fire' || category === 'emergency') && !REAL_EMERGENCY.test(text)) {
    return { category: ELECTRICAL.test(text) ? 'electrical' : 'maintenance', priority: Math.min(priority, 3) };
  }
  return { category, priority };
}

// Main entry. Never throws — always returns a usable result.
async function triageComplaint({ subject, description, location }) {
  const text = `${subject} ${description}`;
  let { category, priority } = keywordTriage(text);
  let summary = subject, aiResponse = '', usedAI = false;

  try {
    const { callClaude } = require('../routes/ai');
    const raw = await Promise.race([
      callClaude(
        `You triage complaints for a university hall of residence. Return ONLY JSON, no markdown:
{"category":"food|fire|emergency|harassment|electrical|water|maintenance|cleaning|security|wifi|payment|other",
 "severity":"critical|high|medium|low",
 "summary":"one short line in the student's language",
 "response":"2 sentence polite acknowledgement to the student in Banglish, say it was forwarded to the right person"}
Severity guide: critical = danger to life/safety (fire, gas, assault, medical emergency); high = affects many/safety/health (no water, no power, theft, food poisoning); medium = normal repair/service; low = minor/suggestion.`,
        `Subject: ${subject}\nDescription: ${description}\nLocation: ${location || '-'}`
      ),
      new Promise((_, rej) => setTimeout(() => rej(new Error('AI timeout')), 12000)),
    ]);
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) {
      const p = JSON.parse(m[0]);
      category = normalizeCategory(p.category);
      priority = Math.max(toPriority(p.severity), category === 'fire' || category === 'emergency' ? 4 : 1);
      summary = (p.summary || subject).slice(0, 250);
      aiResponse = p.response || '';
      usedAI = true;
    }
  } catch (e) { console.error('Complaint AI triage fallback (keywords):', e.message); }

  category = normalizeCategory(category);
  ({ category, priority } = guardCategory(category, text, priority));
  const route = ROUTES[category];
  const assignee = await findAssignee(route);
  const severity = priority >= 3 ? 'high' : priority === 2 ? 'medium' : 'low';

  return {
    category, dbCategory: toDbCategory(category), priority, severity, summary, aiResponse, usedAI,
    route, assignee,
  };
}

// Save triage result + push real-time notifications
async function applyTriage(app, complaintId, t, ctx) {
  const a = t.assignee;
  await db.query(
    `UPDATE complaints SET category=?, severity=?, priority=?, location=?, ai_summary=?, ai_response=?, notify_role=?,
       assigned_to=?, assigned_user_id=?, assigned_name=?, assigned_designation=?, assigned_phone=? WHERE id=?`,
    [t.dbCategory, t.severity, t.priority, ctx.location || '', t.summary, t.aiResponse, t.route.role,
     a ? a.adminId : null, a ? a.userId : null, a ? a.name : null, a ? a.designation : null, a ? a.phone : null, complaintId]
  );
  const io = app.get('io');
  if (io) {
    const payload = {
      complaintId, category: t.category, severity: t.severity, priority: t.priority,
      priorityLabel: PRIORITY_LABEL[t.priority], subject: ctx.subject, location: ctx.location || 'Not specified',
      reportedBy: ctx.reportedBy, room: ctx.room || '—',
      notifyRole: t.route.role, notifyLabel: a ? `${a.name} (${a.designation})` : 'Admin',
      emoji: t.route.emoji, summary: t.summary, time: new Date().toLocaleTimeString('en-GB'),
    };
    io.to(t.route.role).emit('new_complaint', payload);
    io.to('admin').emit('new_complaint', payload);
  }
}

module.exports = { triageComplaint, applyTriage, guardCategory, keywordTriage, PRIORITY_LABEL, ROUTES };
