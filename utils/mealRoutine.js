// Daily meal routine: keeps a weekly pattern and lets AI post each day's menu automatically.
const db = require('../config/db');

const MEALS = ['breakfast', 'lunch', 'dinner'];
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error('AI timeout')), ms))]);

async function aiAvailable() {
  const k = process.env.GEMINI_API_KEY || process.env.ANTHROPIC_API_KEY || '';
  return k && !/your|here/i.test(k);
}

// Ask AI to write one day's menu from the routine hints, avoiding repeats. Falls back to the hints.
async function composeDay(date, routineRows, recent) {
  const hints = Object.fromEntries(routineRows.map(r => [r.meal_type, r.items_hint]));
  if (!(await aiAvailable())) return { items: hints, usedAI: false };
  try {
    const { callClaude } = require('../routes/ai');
    const raw = await withTimeout(callClaude(
      `তুমি একটি university hall এর dining menu planner। দেওয়া routine hint অনুযায়ী আজকের menu বাংলায় লিখো।
নিয়ম: hint এর মূল খাবার রাখো, তবে সাম্প্রতিক menu র সাথে হুবহু এক হলে ছোট পরিবর্তন করো (যেমন ডাল/ভাজির ধরন)। অবাস্তব বা দামী খাবার যোগ করবে না। প্রতি বেলা সর্বোচ্চ ৮০ অক্ষর, কমা দিয়ে আলাদা।
শুধু JSON দাও: {"breakfast":"...","lunch":"...","dinner":"..."}`,
      JSON.stringify({ date: ymd(date), weekday: date.getDay(), routine_hints: hints, recent_menus: recent })), 20000);
    const m = raw.match(/\{[\s\S]*\}/);
    const p = m ? JSON.parse(m[0]) : {};
    const items = {};
    MEALS.forEach(t => { items[t] = String(p[t] || hints[t] || '').slice(0, 250); });
    return { items, usedAI: true };
  } catch (e) {
    console.error('Meal routine AI fallback (using routine hints):', e.message);
    return { items: hints, usedAI: false };
  }
}

/** Creates missing menus for today .. today+days-1. Safe to call repeatedly. */
async function generateMenus({ days = 2, io } = {}) {
  const [[adm]] = await db.query(`SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1`);
  if (!adm) return { created: [], skipped: 0, usedAI: false, note: 'No admin user' };
  const created = []; let skipped = 0, usedAI = false;
  for (let i = 0; i < days; i++) {
    const date = new Date(); date.setHours(12, 0, 0, 0); date.setDate(date.getDate() + i);
    const [existing] = await db.query('SELECT meal_type FROM meal_menus WHERE menu_date=?', [ymd(date)]);
    const have = new Set(existing.map(e => e.meal_type));
    const [rows] = await db.query('SELECT * FROM meal_routine WHERE weekday=? AND enabled=1', [date.getDay()]);
    const todo = rows.filter(r => !have.has(r.meal_type) && r.items_hint);
    skipped += rows.length - todo.length;
    if (!todo.length) continue;
    const [recent] = await db.query(`SELECT menu_date, meal_type, items FROM meal_menus ORDER BY menu_date DESC LIMIT 9`);
    const day = await composeDay(date, todo, recent);
    usedAI = usedAI || day.usedAI;
    for (const r of todo) {
      try {
        await db.query('INSERT INTO meal_menus (menu_date, meal_type, items, price, created_by, ai_generated) VALUES (?,?,?,?,?,1)',
          [ymd(date), r.meal_type, day.items[r.meal_type] || r.items_hint, r.price, adm.id]);
        created.push({ date: ymd(date), meal_type: r.meal_type, items: day.items[r.meal_type] || r.items_hint });
      } catch (e) { console.error('Meal routine insert failed:', e.message); }
    }
  }
  if (created.length) {
    console.log(`🍽️  Meal routine: created ${created.length} menu(s)${usedAI ? ' with AI' : ' from routine'}.`);
    if (io) io.emit('menu:changed', {});
  }
  return { created, skipped, usedAI };
}

async function autoEnabled() {
  try { const [[r]] = await db.query('SELECT auto_meal FROM hall_settings WHERE id=1'); return !r || r.auto_meal !== 0; }
  catch (e) { return false; }
}

function startMealRoutine(io) {
  const tick = async () => {
    try { if (await autoEnabled()) await generateMenus({ days: 2, io }); }
    catch (e) { console.error('Meal routine job error:', e.message); }
  };
  setTimeout(tick, 5000);               // shortly after startup (after migrations)
  setInterval(tick, 60 * 60 * 1000);    // then hourly: new day => new menu appears automatically
}

module.exports = { generateMenus, startMealRoutine, autoEnabled, ymd, MEALS };
