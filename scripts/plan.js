// يبني خطة نشر ثابتة لعدد من الأيام ويكتبها في month_plan.json و MONTH_PLAN.md
// الاستخدام:
//   node scripts/plan.js                              خطة جديدة من اليوم (بتوقيت الكويت) لـ ٣٠ يوم
//   node scripts/plan.js --start 2026-12-13 --days 30
//   node scripts/plan.js --append --days 30           يضيف ٣٠ يوم بعد آخر يوم في الخطة الحالية (ما يمسح القديم)
// publish.js يتبع الخطة إذا لقى فيها اليوم والفترة، وإذا خلصت الخطة يرجع للاختيار التلقائي.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PLAN_FILE = path.join(ROOT, 'month_plan.json');
const content = JSON.parse(fs.readFileSync(path.join(ROOT, 'content.json'), 'utf8'));
const schedule = JSON.parse(fs.readFileSync(path.join(ROOT, 'schedule.json'), 'utf8'));
const logFile = path.join(ROOT, 'posted_log.json');
const log = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, 'utf8')) : [];

const args = process.argv.slice(2);
const get = n => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const append = args.includes('--append');
const kuwaitToday = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
const isFriday = d => new Date(`${d}T12:00:00Z`).getUTCDay() === 5;
const addDays = (d, n) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const DAY_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const byId = new Map(content.items.map(i => [i.id, i]));
const order = new Map(content.items.map((it, i) => [it.id, i]));
const postedSlot = (date, slot) => log.find(e => e.date === date && e.slot === slot && e.media_id);

const existing = append && fs.existsSync(PLAN_FILE) ? JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8')) : { entries: {} };
const existingDates = Object.keys(existing.entries).sort();
const start = get('start') || (append && existingDates.length ? addDays(existingDates.at(-1), 1) : kuwaitToday());
const days = Number(get('days') || 30);

// عدد مرات الاستخدام وآخر يوم لكل عنصر: من السجل الحقيقي + أيام الخطة القديمة اللي ما انتشرت بعد
const uses = {};
const lastDay = {};
const bump = (id, date) => { uses[id] = (uses[id] || 0) + 1; if (!lastDay[id] || lastDay[id] < date) lastDay[id] = date; };
for (const e of log) if (e.media_id) bump(e.id, e.date);
for (const [date, row] of Object.entries(existing.entries)) {
  if (date >= start) continue;
  for (const [slot, e] of Object.entries(row)) if (!postedSlot(date, slot)) bump(e.id, date);
}

const rotation = {}; // عدّاد التناوب لكل فترة
// كمّل التناوب من حيث وقفت الخطة القديمة
for (const row of Object.values(existing.entries)) for (const e of Object.values(row)) rotation[e.pool] = (rotation[e.pool] || 0) + 1;

function pick(slot, date, usedToday) {
  const friday = isFriday(date) && schedule.friday[slot];
  const rule = friday || schedule.slots[slot];
  const key = `${slot}${friday ? '-friday' : ''}`;
  const groups = rule.rotate || [rule.types];
  const r = rotation[key] || 0;
  for (let g = 0; g < groups.length; g++) {
    const types = groups[(r + g) % groups.length];
    const pool = content.items.filter(i =>
      types.includes(i.type) &&
      (!rule.friday_only || i.friday) &&
      !(rule.exclude_friday_items && i.friday) &&
      !usedToday.has(i.id));
    if (!pool.length) continue;
    pool.sort((a, b) =>
      (uses[a.id] || 0) - (uses[b.id] || 0) ||
      String(lastDay[a.id] || '').localeCompare(String(lastDay[b.id] || '')) ||
      order.get(a.id) - order.get(b.id));
    rotation[key] = r + 1;
    return { item: pool[0], formats: rule.formats, pool: key };
  }
  throw new Error(`لا يوجد محتوى للفترة ${key} يوم ${date}`);
}

const entries = { ...existing.entries };
const missing = [];
const counts = {};
for (let d = 0; d < days; d++) {
  const date = addDays(start, d);
  const usedToday = new Set();
  const row = {};
  for (const slot of Object.keys(schedule.slots)) {
    const done = postedSlot(date, slot);
    if (done) { usedToday.add(done.id); continue; }
    const { item, formats, pool } = pick(slot, date, usedToday);
    usedToday.add(item.id);
    bump(item.id, date);
    counts[item.id] = (counts[item.id] || 0) + 1;
    row[slot] = { id: item.id, formats, pool };
    for (const f of formats) {
      const file = path.join(ROOT, 'output', item.id, { post: 'post.jpg', story: 'story.jpg', reel: 'reel.mp4' }[f]);
      if (!fs.existsSync(file)) missing.push(path.relative(ROOT, file));
    }
  }
  entries[date] = row;
}

const plan = { generated_at: new Date().toISOString(), start: Object.keys(entries).sort()[0], days: Object.keys(entries).length, entries };
fs.writeFileSync(PLAN_FILE, JSON.stringify(plan, null, 2) + '\n', 'utf8');

// MONTH_PLAN.md: من اليوم إلى آخر الخطة، مقسّم حسب الشهر
const snippet = t => { const w = String(t || '').replace(/[ً-ْٰ]/g, '').split(/\s+/); return w.slice(0, 6).join(' ') + (w.length > 6 ? '…' : ''); };
const label = it => it.type === 'آية' ? `${it.surah} ${it.ayah}` : (it.text ? snippet(it.text) : it.type);
const MONTH_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const allDates = Object.keys(entries).sort();
const from = kuwaitToday() > allDates[0] ? kuwaitToday() : allDates[0];
const md = [
  `# خطة النشر — من ${from} إلى ${allDates.at(-1)}`,
  '',
  '> تُولّد بالأمر `node scripts/plan.js --append --days 30` (يضيف شهر بعد آخر يوم). تقدر تعدّل `month_plan.json` يدوياً (غيّر id العنصر).',
  '',
  '🖼️ بوست صورة · 🎬 ريل مع تلاوة · ✅ منشور',
];
let month = '';
for (const date of allDates.filter(d => d >= from)) {
  const m = date.slice(0, 7);
  if (m !== month) {
    month = m;
    md.push('', `## ${MONTH_AR[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`, '', '| التاريخ | اليوم | 6:00 ص | 4:30 م | 9:00 م |', '|---|---|---|---|---|');
  }
  const cells = Object.keys(schedule.slots).map(slot => {
    const done = postedSlot(date, slot);
    if (done) return `✅ ${label(byId.get(done.id) || { type: done.id })}`;
    const e = entries[date]?.[slot];
    if (!e) return '—';
    const it = byId.get(e.id) || { type: e.id };
    return `${e.formats.includes('reel') ? '🎬' : '🖼️'} ${it.type === 'آية' ? '' : `${it.type}: `}${label(it)}`;
  });
  md.push(`| ${date} | ${DAY_AR[new Date(`${date}T12:00:00Z`).getUTCDay()]} | ${cells.join(' | ')} |`);
}
fs.writeFileSync(path.join(ROOT, 'MONTH_PLAN.md'), md.join('\n') + '\n', 'utf8');

const total = Object.values(counts).reduce((a, b) => a + b, 0);
const repeated = Object.values(counts).filter(n => n > 1).length;
console.log(`✅ ${append ? 'أُضيفت' : 'خطة'} ${days} يوم من ${start}: ${total} منشور، ${Object.keys(counts).length} عنصر مختلف، ${repeated} متكرر داخل الفترة`);
console.log(`   الخطة الكاملة الآن: ${allDates[0]} → ${allDates.at(-1)}`);
if (missing.length) {
  console.log(`⚠️ ${missing.length} ملف غير مولّد بعد — شغّل render.js:`);
  for (const m of [...new Set(missing)].slice(0, 20)) console.log('   ' + m);
  process.exitCode = 2;
}
