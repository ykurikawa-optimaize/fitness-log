/* トレ記録 — 筋トレ・食事・体重の個人記録アプリ（PWA / 端末内保存 + 任意でGoogleスプレッドシート自動バックアップ） */
'use strict';

// ---------- 初期データ ----------
const STORAGE_KEY = 'fitlog.v1';
const SCHEMA_VERSION = 1;

const DEFAULT_GOALS = { kcal: 2000, p: 125, f: 50, c: 265, fMin: 40, cMin: 150, kcalMin: 1500, kcalWeek: 1850, bodyFat: 13.5, weight: null, exerciseAdd: 0.5 };

// 栄養値は目安（日本食品標準成分表・メーカー公表値ベースの概算）。設定タブから編集可能。
const DEFAULT_PRESETS = [
  { name: '白ご飯 180g', kcal: 281, p: 4.5, f: 0.5, c: 66.8 },
  { name: '白ご飯 155g', kcal: 242, p: 3.9, f: 0.5, c: 57.5 },
  { name: '豚汁 1杯', kcal: 150, p: 8, f: 8, c: 10 },
  { name: '鶏ハム＆野菜', kcal: 200, p: 30, f: 4, c: 8 },
  { name: 'ブロッコリーチキンエッグ', kcal: 300, p: 35, f: 12, c: 8 },
  { name: 'ザバス ミルクプロテイン', kcal: 102, p: 15, f: 0, c: 10.2 },
  { name: 'ホエイプロテイン（水）', kcal: 115, p: 21, f: 1.5, c: 4 },
  { name: 'おにぎり 鮭', kcal: 180, p: 5, f: 1.5, c: 38 },
  { name: 'おにぎり 明太子', kcal: 175, p: 5, f: 1, c: 38 },
  { name: '飲むヨーグルト', kcal: 130, p: 6, f: 1, c: 24 },
  { name: 'りんご 1/2個', kcal: 80, p: 0.2, f: 0.3, c: 21 },
  { name: 'バナナ 1/2本', kcal: 43, p: 0.6, f: 0.1, c: 11 },
  { name: 'ゆで卵 1個', kcal: 76, p: 6.5, f: 5.2, c: 0.2 },
  { name: '納豆 1パック', kcal: 90, p: 7.5, f: 4.5, c: 5.5 },
];

const DEFAULT_TEMPLATES = [
  { name: '押す日', kind: 'strength', exercises: ['ベンチプレス', 'インクラインダンベルプレス', 'ショルダープレス', 'サイドレイズ', 'トライセプスプッシュダウン', 'ケーブルオーバーエクステンション'] },
  { name: '引く日', kind: 'strength', exercises: ['ラットプルダウン', 'シーテッドロー', 'ダンベルロー', 'フェイスプル', 'アームカール', 'ケーブルチョッパー'] },
  { name: '下半身の日', kind: 'strength', exercises: ['スクワット', 'ルーマニアンデッドリフト', 'レッグプレス', 'ランジ', 'カーフレイズ', 'ブルガリアンスクワット'] },
  { name: '有酸素・スポーツ', kind: 'cardio', exercises: ['テニス', 'ランニング', 'ウォーキング'] },
];

const SLOTS = ['朝', '昼', '夕', '間食'];

// ---------- ユーティリティ ----------
const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const todayStr = () => ymd(new Date());
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const numOrNull = v => { if (v === '' || v == null) return null; const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const r1 = n => Math.round(n * 10) / 10;
const fmt = n => (n == null ? '–' : (Math.round(n * 10) / 10).toLocaleString('ja-JP'));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const WD = ['日', '月', '火', '水', '木', '金', '土'];

function defaultSlot() {
  const h = new Date().getHours();
  if (h < 10) return '朝';
  if (h < 15) return '昼';
  if (h < 17) return '間食';
  return '夕';
}

// ---------- 状態と保存 ----------
function freshState() {
  return {
    version: SCHEMA_VERSION,
    goals: { ...DEFAULT_GOALS },
    presets: DEFAULT_PRESETS.map(p => ({ id: uid(), ...p })),
    templates: DEFAULT_TEMPLATES.map(t => ({ id: uid(), ...t })),
    days: {},
    lastBackupAt: null,
    updatedAt: 0,
  };
}

function normalize(s) {
  const base = freshState();
  const out = { ...base, ...s };
  delete out.sync;
  out.goals = { ...base.goals, ...(s.goals || {}) };
  out.presets = Array.isArray(s.presets) ? s.presets : base.presets;
  out.templates = Array.isArray(s.templates) ? s.templates : base.templates;
  out.days = s.days && typeof s.days === 'object' ? s.days : {};
  return out;
}

// 保存先は2か所：localStorage（同期・高速）と IndexedDB（予備コピー）。
// 起動時は両方を読み、新しい方を採用する（片方が消えても復旧できる）。
const IDB = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('no indexedDB'));
      const req = indexedDB.open('fitlog', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => { this.db = req.result; resolve(this.db); };
      req.onerror = () => reject(req.error);
    });
  },
  async get(key) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const r = db.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  async set(key, val) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
};

let storageOk = { local: true, idb: true };

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return freshState();
    return normalize(JSON.parse(raw));
  } catch (e) {
    console.error(e);
    storageOk.local = false;
    return freshState();
  }
}

let state = load();
let ui = { tab: 'today', date: todayStr(), mealSlot: defaultSlot(), chartRange: 30 };

let idbTimer = null;
function save() {
  state.updatedAt = Date.now();
  const json = JSON.stringify(state);
  try {
    localStorage.setItem(STORAGE_KEY, json);
    storageOk.local = true;
  } catch (e) {
    storageOk.local = false;
    console.error(e);
  }
  clearTimeout(idbTimer);
  idbTimer = setTimeout(() => {
    IDB.set(STORAGE_KEY, json).then(() => { storageOk.idb = true; renderSaveBadge(); })
      .catch(e => { storageOk.idb = false; console.error(e); renderSaveBadge(); });
  }, 300);
  if (!storageOk.local && !storageOk.idb) toast('⚠ 保存に失敗しました。バックアップを書き出してください');
  renderSaveBadge();
}

// IndexedDB 側の方が新しければ採用（localStorage が消された場合の復旧）
async function reconcileStorage() {
  try {
    const raw = await IDB.get(STORAGE_KEY);
    const other = raw ? normalize(JSON.parse(raw)) : null;
    if (other && (other.updatedAt || 0) > (state.updatedAt || 0)) {
      state = other;
      try { localStorage.setItem(STORAGE_KEY, raw); } catch (_) { storageOk.local = false; }
      render();
    } else if (state.updatedAt) {
      await IDB.set(STORAGE_KEY, JSON.stringify(state));
    }
  } catch (e) {
    storageOk.idb = false;
    console.error(e);
    renderSaveBadge();
  }
}

// 端末がストレージを自動削除しないよう要求（対応ブラウザのみ）
let persisted = null;
async function requestPersist() {
  if (!navigator.storage || !navigator.storage.persist) return;
  try {
    persisted = await navigator.storage.persisted();
    if (!persisted) persisted = await navigator.storage.persist();
  } catch (_) { /* ignore */ }
  if (ui.tab === 'data') render();
}

const BACKUP_REMIND_DAYS = 7;
function backupOverdue() {
  if (!Object.keys(state.days).length) return false;
  if (!state.lastBackupAt) return true;
  return Date.now() - state.lastBackupAt > BACKUP_REMIND_DAYS * 86400000;
}

function day(date = ui.date, create = false) {
  let d = state.days[date];
  if (!d && create) {
    d = state.days[date] = { meals: [], workouts: [], body: null, note: '' };
  }
  return d || { meals: [], workouts: [], body: null, note: '' };
}

function cleanupDay(date) {
  const d = state.days[date];
  if (d && !d.meals.length && !d.workouts.length && !d.body && !d.note) delete state.days[date];
}

function totals(date = ui.date) {
  const t = { kcal: 0, p: 0, f: 0, c: 0 };
  for (const m of day(date).meals) { t.kcal += num(m.kcal); t.p += num(m.p); t.f += num(m.f); t.c += num(m.c); }
  return t;
}

// ---------- トースト ----------
let toastTimer;
function toast(msg, undoFn) {
  const el = $('#toast');
  el.innerHTML = esc(msg) + (undoFn ? '<button type="button">元に戻す</button>' : '');
  el.className = 'show' + (undoFn ? ' undo' : '');
  if (undoFn) el.querySelector('button').onclick = () => { undoFn(); el.className = ''; };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, undoFn ? 4000 : 2000);
}

// ---------- モーダル ----------
function openModal(html, onSubmit, onOpen) {
  const dlg = $('#modal');
  const form = $('#modalForm');
  form.innerHTML = html;
  form.onsubmit = e => {
    const action = e.submitter && e.submitter.value;
    if (action === 'cancel') return;
    const res = onSubmit(new FormData(form), action);
    if (res === false) e.preventDefault();
  };
  dlg.showModal();
  if (onOpen) onOpen(form);
}

// ---------- ヘッダー ----------
function renderHeader() {
  const d = parseYmd(ui.date);
  const isToday = ui.date === todayStr();
  $('#dateLabel').innerHTML = `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）<small>${isToday ? '今日' : d.getFullYear()}</small>`;
  $('#datePicker').value = ui.date;
  renderSaveBadge();
}

function renderSaveBadge() {
  const b = $('#syncBadge');
  if (!storageOk.local && !storageOk.idb) { b.className = 'sync-badge err'; b.textContent = '⚠ 保存失敗'; return; }
  if (backupOverdue()) { b.className = 'sync-badge warn'; b.textContent = 'バックアップ推奨'; return; }
  b.className = 'sync-badge ok'; b.textContent = '✓ 保存済';
}

// ---------- 今日タブ ----------
function viewToday() {
  const t = totals();
  const g = state.goals;
  const d = day();
  const burn = dayBurn();
  const goalK = kcalGoal();
  const addK = goalK - g.kcal;
  const remain = goalK - t.kcal;
  const isPast = ui.date < todayStr();
  const bar = (label, v, goal, color, unit, min, mid) => {
    const pct = goal ? Math.min(100, (v / goal) * 100) : 0;
    const over = goal && v > goal;
    const hasMin = min > 0 && goal > min;
    const hasMid = mid > 0 && goal > mid && (!hasMin || mid > min);
    let note = '';
    if (hasMin && hasMid && v >= min) {
      const r = Math.round(mid - v);
      note = r > 0 ? `<div class="bar-note ok">✓ 最低 ${fmt(min)}${unit} クリア・平日目安 ${fmt(mid)}${unit} まであと ${fmt(r)}${unit}</div>`
        : `<div class="bar-note">平日目安 ${fmt(mid)}${unit} を ${fmt(-r)}${unit} 超え</div>`;
    } else if (hasMin) {
      const short = Math.round(min - v);
      note = short <= 0 ? `<div class="bar-note ok">✓ 最低ライン ${fmt(min)}${unit} クリア</div>`
        : isPast && d.meals.length ? `<div class="bar-note warn">⚠ 最低ライン ${fmt(min)}${unit} に届かず（${fmt(short)}${unit} 不足）</div>`
        : `<div class="bar-note">最低ライン ${fmt(min)}${unit} まであと ${fmt(short)}${unit}</div>`;
    }
    return `<div class="bar-row">
      <div class="bar-head"><span>${label}</span><span><b>${fmt(v)}</b> / ${fmt(goal)}${unit}</span></div>
      <div class="bar${over ? ' over' : ''}"><i style="width:${pct}%;background:${color}"></i>${hasMin ? `<s class="min-mark" style="left:${(min / goal) * 100}%" title="最低ライン"></s>` : ''}${hasMid ? `<s class="min-mark mid" style="left:${(mid / goal) * 100}%" title="平日目安"></s>` : ''}</div>
      ${note}
    </div>`;
  };

  const doneSets = d.workouts.reduce((a, w) => a + (w.kind === 'cardio' ? (w.done ? 1 : 0) : w.sets.filter(s => s.done).length), 0);
  const totalSets = d.workouts.reduce((a, w) => a + (w.kind === 'cardio' ? 1 : w.sets.length), 0);
  const volume = d.workouts.reduce((a, w) => a + (w.kind === 'cardio' ? 0 : w.sets.filter(s => s.done).reduce((x, s) => x + num(s.w) * num(s.r), 0)), 0);

  const body = d.body;
  const avg7 = weightAvg(ui.date, 7);
  const lbm = body && body.weight && body.bodyFat != null ? body.weight * (1 - body.bodyFat / 100) : null;

  return `
  <section class="card">
    <h2>摂取カロリー <span class="sub">目標 ${addK ? `${fmt(g.kcal)} ＋ 運動した分 ${fmt(addK)} = ${fmt(goalK)}` : fmt(goalK)} kcal</span></h2>
    <div class="hero"><span class="big">${fmt(t.kcal)}</span><span class="unit">kcal</span>
      <span class="muted small">${remain >= 0 ? `あと ${fmt(remain)} kcal` : `${fmt(-remain)} kcal オーバー`}</span></div>
    ${bar('カロリー', t.kcal, goalK, 'var(--kcal)', 'kcal', g.kcalMin, g.kcalWeek)}
    ${bar('タンパク質 P', t.p, g.p, 'var(--p)', 'g')}
    ${bar('脂質 F', t.f, g.f, 'var(--f)', 'g', g.fMin)}
    ${bar('炭水化物 C', t.c, g.c, 'var(--c)', 'g', g.cMin)}
    <div class="btn-row" style="margin-top:12px">
      <button class="btn primary" data-act="goto" data-tab="meals">＋ 食事を記録</button>
    </div>
  </section>

  ${weekCard()}

  <section class="card">
    <h2>運動 <span class="sub">${d.workouts.length ? `${doneSets}/${totalSets} 完了・消費 約${fmt(burn)} kcal` : ''}</span></h2>
    ${d.workouts.length ? `
      <ul class="list">${d.workouts.map(w => `
        <li><div class="grow"><div class="name">${esc(w.name)}</div>
          <div class="meta">${w.kind === 'cardio'
            ? `${w.minutes ? w.minutes + '分' : ''}${w.distance ? ' / ' + w.distance + 'km' : ''}`
            : w.sets.filter(s => s.done).map(s => `${fmt(num(s.w))}kg×${s.r || 0}`).join('・') || '未完了'}${burnOf(w) ? `・約${fmt(burnOf(w))}kcal` : ''}</div></div>
          ${(w.kind === 'cardio' ? w.done : w.sets.length && w.sets.every(s => s.done)) ? '<span class="pill done">✓</span>' : ''}
        </li>`).join('')}</ul>
      ${volume ? `<p class="muted small" style="margin:8px 0 0">総挙上量 ${fmt(volume)} kg</p>` : ''}
      ${burn ? `<p class="muted small" style="margin:4px 0 0">消費は安静時を除いた運動分の推定です。目標カロリーに${{0: '加えない設定', 0.5: '半分を加算', 1: '全量を加算'}[g.exerciseAdd ?? 0.5] || '加算'}しています。</p>` : ''}`
      : '<p class="empty">まだ記録がありません</p>'}
    <div class="btn-row" style="margin-top:8px">
      <button class="btn" data-act="goto" data-tab="workout">筋トレを記録</button>
    </div>
  </section>

  <section class="card">
    <h2>体重・体脂肪率 <span class="sub">目標 ${fmt(g.bodyFat)}%</span></h2>
    <div class="stats">
      <div class="stat"><div class="v">${body && body.weight ? fmt(body.weight) : '–'}</div><div class="l">体重 kg</div></div>
      <div class="stat"><div class="v">${body && body.bodyFat != null ? fmt(body.bodyFat) : '–'}</div><div class="l">体脂肪率 %</div></div>
      <div class="stat"><div class="v">${avg7 ? fmt(avg7) : '–'}</div><div class="l">7日平均 kg</div></div>
    </div>
    ${lbm ? `<p class="muted small" style="margin:8px 0 0">除脂肪量 ${fmt(lbm)} kg ・ 目標${fmt(g.bodyFat)}%まで脂肪 約${fmt(Math.max(0, body.weight - lbm / (1 - g.bodyFat / 100)))} kg</p>` : ''}
    <div class="btn-row" style="margin-top:10px">
      <button class="btn" data-act="body-edit">${body ? '体重を修正' : '体重を記録'}</button>
    </div>
  </section>

  <section class="card">
    <h2>Claudeと連携</h2>
    <div class="btn-row">
      <button class="btn primary" data-act="paste-import">📋 Claudeの記録を貼り付け</button>
      <button class="btn" data-act="copy-claude">Claudeに送る</button>
    </div>
  </section>

  <section class="card">
    <h2>メモ</h2>
    <textarea id="dayNote" rows="2" placeholder="体調・睡眠・テニスなど" style="width:100%;border:1px solid var(--line);background:var(--bg);border-radius:10px;padding:10px;font-size:16px">${esc(d.note || '')}</textarea>
  </section>`;
}

function weightAvg(date, n) {
  const vals = [];
  for (let i = 0; i < n; i++) {
    const b = state.days[addDays(date, -i)]?.body;
    if (b && b.weight) vals.push(b.weight);
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

// ---------- 消費カロリー（推定） ----------
// 安静時の分を除いた「運動で増えた分」= (METs − 1) × 体重kg × 時間h。METs は国立健康・栄養研究所「身体活動のメッツ表」等の目安値
const MET_TABLE = [
  [/シングルス/, 8], [/ダブルス/, 6], [/テニス/, 7.3],
  [/ジョギング|ジョグ/, 7], [/ランニング|マラソン/, 8.3], [/ウォーキング|散歩|散策|歩/, 3.5],
  [/自転車|サイクリング|ペアペア|バイク/, 4], [/水泳|スイム|プール/, 6],
  [/縄跳び|なわとび/, 10], [/HIIT|サーキット/, 8], [/ストレッチ|ヨガ|ピラティス/, 2.5],
  [/サッカー|フットサル|バスケ/, 7], [/バドミントン|卓球/, 5], [/ゴルフ/, 4.3], [/登山|ハイキング/, 6],
];
const STRENGTH_METS = 5;          // 筋トレ（中強度）
const MIN_PER_SET = 3;            // 1セット＝休憩込み約3分
function metsFor(name) { for (const [re, m] of MET_TABLE) if (re.test(name)) return m; return 4; }
const okWeight = w => typeof w === 'number' && w >= 20 && w <= 300;
function bodyWeightAt(date) {
  for (let i = 0; i < 120; i++) { const b = state.days[addDays(date, -i)]?.body; if (b && okWeight(b.weight)) return b.weight; }
  const any = Object.keys(state.days).sort().reverse().map(k => state.days[k].body).find(b => b && okWeight(b.weight));
  return any ? any.weight : (state.goals.weight || 65);
}
function estimateBurn(w, date) {
  const kg = bodyWeightAt(date);
  if (w.kind === 'cardio') return Math.round((metsFor(w.name) - 1) * kg * num(w.minutes) / 60);
  const sets = (w.sets || []).filter(s => s.done).length;
  return Math.round((STRENGTH_METS - 1) * kg * sets * MIN_PER_SET / 60);
}
function burnOf(w, date = ui.date) { return w.kcal != null && w.kcal !== '' ? Math.abs(num(w.kcal)) : estimateBurn(w, date); }
function dayBurn(date = ui.date) { return day(date).workouts.reduce((a, w) => a + burnOf(w, date), 0); }
function kcalGoal(date = ui.date) { return state.goals.kcal + Math.round(dayBurn(date) * (state.goals.exerciseAdd ?? 0.5)); }

// ---------- 週の収支 ----------
// 週は月曜はじまり。過去の日で食事の記録がない日は、目標・摂取の両方から除く（記録漏れで「貯金」に見えないように）
function weekDates(date) {
  const d = parseYmd(date);
  const offset = (d.getDay() + 6) % 7; // 月=0
  const mon = addDays(date, -offset);
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
}
function weekSummary(date = ui.date) {
  const dates = weekDates(date);
  const rows = dates.map(k => {
    const has = (state.days[k]?.meals || []).length > 0;
    return { date: k, has, goal: kcalGoal(k), intake: has ? totals(k).kcal : 0, p: has ? totals(k).p : 0, past: k < date, today: k === date };
  });
  const counted = rows.filter(r => r.past && r.has);
  const ahead = rows.filter(r => !r.past);
  const target = [...counted, ...ahead].reduce((a, r) => a + r.goal, 0);
  const before = counted.reduce((a, r) => a + r.intake, 0);
  const balance = counted.reduce((a, r) => a + (r.intake - r.goal), 0); // ＋は食べ過ぎ
  const perDay = ahead.length ? (target - before) / ahead.length : 0;
  const pDays = rows.filter(r => r.has && (r.past || r.today));
  const pAvg = pDays.length ? pDays.reduce((a, r) => a + r.p, 0) / pDays.length : null;
  const intakeAll = rows.filter(r => r.has && (r.past || r.today)).reduce((a, r) => a + r.intake, 0);
  return { rows, target, before, balance, perDay, aheadDays: ahead.length, pAvg, intakeAll, missing: rows.filter(r => r.past && !r.has).length };
}
function weekCard() {
  const w = weekSummary();
  const r0 = parseYmd(w.rows[0].date), r6 = parseYmd(w.rows[6].date);
  const max = Math.max(...w.rows.map(r => Math.max(r.goal, r.intake)), 1);
  const W = 320, H = 110, B = 18, T = 14, gap = 8, bw = (W - gap * 6) / 7;
  const y = v => T + (1 - v / max) * (H - T - B);
  const bars = w.rows.map((r, i) => {
    const x = i * (bw + gap);
    const dd = parseYmd(r.date);
    const lbl = `${WD[dd.getDay()]}`;
    const h = r.has ? Math.max(2, (H - B) - y(r.intake)) : 0;
    const over = r.has && r.intake > r.goal;
    return `<g><title>${dd.getMonth() + 1}/${dd.getDate()} 摂取 ${fmt(r.intake)} / 目標 ${fmt(r.goal)} kcal</title>
      ${r.has ? `<rect x="${x}" y="${y(r.intake)}" width="${bw}" height="${h}" rx="4" fill="var(--kcal)" opacity="${r.today ? 1 : 0.75}"/>` : ''}
      ${over ? `<rect x="${x}" y="${y(r.intake)}" width="${bw}" height="${y(r.goal) - y(r.intake)}" rx="4" fill="url(#overHatch)"/>` : ''}
      <line x1="${x - 1}" x2="${x + bw + 1}" y1="${y(r.goal)}" y2="${y(r.goal)}" stroke="var(--text)" stroke-width="1.5" stroke-dasharray="3 2" opacity=".55"/>
      <text x="${x + bw / 2}" y="${H - 4}" text-anchor="middle" font-size="11" fill="${r.today ? 'var(--text)' : 'var(--muted)'}" font-weight="${r.today ? 700 : 400}">${lbl}</text></g>`;
  }).join('');
  const bal = Math.round(w.balance);
  return `<section class="card">
    <h2>今週の収支 <span class="sub">${r0.getMonth() + 1}/${r0.getDate()}（月）〜${r6.getMonth() + 1}/${r6.getDate()}（日）</span></h2>
    <div class="stats">
      <div class="stat"><div class="v">${fmt(Math.round(w.perDay))}</div><div class="l">残り${w.aheadDays}日の<br>1日の目安 kcal</div></div>
      <div class="stat"><div class="v" style="color:${bal > 0 ? 'var(--warn)' : 'var(--text)'}">${fmt(Math.abs(bal))}</div><div class="l">昨日までの<br>${bal > 0 ? '食べ過ぎ' : '貯金'} kcal</div></div>
      <div class="stat"><div class="v">${w.pAvg != null ? fmt(Math.round(w.pAvg)) : '–'}</div><div class="l">P 1日平均 g<br>（目標 ${fmt(state.goals.p)}）</div></div>
    </div>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;margin-top:10px" role="img" aria-label="今週の日別摂取カロリー">
      <defs><pattern id="overHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="6" fill="var(--card)" opacity=".55"/></pattern></defs>
      ${bars}
    </svg>
    <p class="muted small" style="margin:4px 0 0">棒＝摂取、点線＝その日の目標（運動分を含む）。週の目標 ${fmt(Math.round(w.target))} kcal に対して、今週ここまで ${fmt(Math.round(w.intakeAll))} kcal。${w.missing ? `記録のない日（${w.missing}日）は計算から除いています。` : ''}</p>
  </section>`;
}

// ---------- 食事タブ ----------
function viewMeals() {
  const d = day();
  const t = totals();
  const g = state.goals;
  const bySlot = SLOTS.map(s => ({ slot: s, items: d.meals.filter(m => m.slot === s) }));
  return `
  <section class="card">
    <h2>今日の合計 <span class="sub">${fmt(t.kcal)} / ${fmt(kcalGoal())} kcal</span></h2>
    <div class="stats">
      <div class="stat"><div class="v" style="color:var(--p)">${fmt(t.p)}</div><div class="l">P / ${fmt(g.p)}g</div></div>
      <div class="stat"><div class="v" style="color:var(--f)">${fmt(t.f)}</div><div class="l">F / ${fmt(g.f)}g</div></div>
      <div class="stat"><div class="v" style="color:var(--c)">${fmt(t.c)}</div><div class="l">C / ${fmt(g.c)}g</div></div>
    </div>
  </section>

  <section class="card">
    <h2>ワンタップ追加</h2>
    <div class="seg" id="slotSeg">${SLOTS.map(s => `<button type="button" data-slot="${s}" class="${ui.mealSlot === s ? 'on' : ''}">${s}</button>`).join('')}</div>
    <div class="chips">
      ${state.presets.map(p => `<button class="chip" data-act="add-preset" data-id="${p.id}">
        <span class="n">${esc(p.name)}</span>
        <span class="k">${fmt(p.kcal)}kcal・P${fmt(p.p)} F${fmt(p.f)} C${fmt(p.c)}</span></button>`).join('')}
    </div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn primary" data-act="meal-manual">＋ 手入力・外食</button>
    </div>
  </section>

  <section class="card">
    <h2>記録</h2>
    ${d.meals.length ? bySlot.filter(s => s.items.length).map(s => `
      <div class="slot-label">${s.slot}（${fmt(s.items.reduce((a, m) => a + num(m.kcal), 0))} kcal）</div>
      <ul class="list">${s.items.map(m => `
        <li><div class="grow" data-act="meal-edit" data-id="${m.id}">
          <div class="name">${esc(m.name)}${m.qty && m.qty !== 1 ? ` ×${m.qty}` : ''}</div>
          <div class="meta">${fmt(m.kcal)}kcal・P${fmt(m.p)} F${fmt(m.f)} C${fmt(m.c)}${m.time ? '・' + m.time : ''}</div></div>
          <button class="del" data-act="meal-del" data-id="${m.id}" aria-label="削除">✕</button></li>`).join('')}</ul>`).join('')
      : '<p class="empty">まだ記録がありません</p>'}
  </section>`;
}

function mealForm(m = {}, title = '食事を追加', allowPreset = true) {
  return `<h3>${title}</h3>
  <label class="field">メニュー名<input name="name" required value="${esc(m.name || '')}" placeholder="例：牛丼 並"></label>
  <div class="grid2">
    <label class="field">区分<select name="slot">${SLOTS.map(s => `<option ${s === (m.slot || ui.mealSlot) ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
    <label class="field">時刻<input name="time" type="time" value="${esc(m.time || nowTime())}"></label>
  </div>
  <div class="grid4">
    <label class="field">kcal<input name="kcal" inputmode="decimal" value="${m.kcal ?? ''}"></label>
    <label class="field">P g<input name="p" inputmode="decimal" value="${m.p ?? ''}"></label>
    <label class="field">F g<input name="f" inputmode="decimal" value="${m.f ?? ''}"></label>
    <label class="field">C g<input name="c" inputmode="decimal" value="${m.c ?? ''}"></label>
  </div>
  <p class="muted small" style="margin:-4px 0 10px">kcal を空欄にすると P×4 + F×9 + C×4 で自動計算します。</p>
  ${allowPreset ? `<label class="field" style="display:flex;align-items:center;gap:8px;color:var(--text)"><input type="checkbox" name="toPreset" style="width:22px;height:22px"> よく食べるメニューに登録する</label>` : ''}
  <div class="btn-row"><button class="btn" value="cancel" formnovalidate>キャンセル</button><button class="btn primary" value="ok">保存</button></div>`;
}

function readMeal(fd) {
  const p = num(fd.get('p')), f = num(fd.get('f')), c = num(fd.get('c'));
  const kcalRaw = String(fd.get('kcal') || '').trim();
  const kcal = kcalRaw === '' ? Math.round(p * 4 + f * 9 + c * 4) : num(kcalRaw);
  return { name: String(fd.get('name')).trim(), slot: fd.get('slot'), time: fd.get('time'), kcal: r1(kcal), p: r1(p), f: r1(f), c: r1(c) };
}

// ---------- 筋トレタブ ----------
function lastPerformance(name, beforeDate) {
  const dates = Object.keys(state.days).filter(k => k < beforeDate).sort().reverse();
  for (const k of dates) {
    const w = state.days[k].workouts.find(x => x.name === name);
    if (w) return { date: k, w };
  }
  return null;
}

function viewWorkout() {
  const d = day();
  return `
  <section class="card">
    <h2>テンプレートから追加</h2>
    <div class="chips">${state.templates.map(t => `
      <button class="chip" data-act="tpl-apply" data-id="${t.id}">
        <span class="n">${esc(t.name)}</span>
        <span class="k">${t.exercises.length}種目${t.kind === 'cardio' ? '・有酸素' : ''}</span></button>`).join('')}</div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn" data-act="ex-add">＋ 種目を1つ追加</button>
    </div>
  </section>

  <section class="card" id="exCard">
    <h2>今日のメニュー</h2>
    ${d.workouts.length ? d.workouts.map(exerciseBlock).join('') : '<p class="empty">テンプレートか「種目を追加」から始めましょう</p>'}
  </section>`;
}

function exerciseBlock(w) {
  const prev = lastPerformance(w.name, ui.date);
  let prevText = '';
  if (prev) {
    const dd = parseYmd(prev.date);
    const desc = prev.w.kind === 'cardio'
      ? `${prev.w.minutes || '–'}分${prev.w.distance ? ' / ' + prev.w.distance + 'km' : ''}`
      : prev.w.sets.map(s => `${fmt(num(s.w))}×${s.r || 0}`).join(', ');
    prevText = `<div class="ex-prev">前回 ${dd.getMonth() + 1}/${dd.getDate()}：${esc(desc)}</div>`;
  }
  if (w.kind === 'cardio') {
    return `<div class="ex" data-wid="${w.id}">
      <div class="ex-head"><span class="name">${esc(w.name)}</span>
        <button type="button" class="check ${w.done ? 'on' : ''}" data-act="cardio-done" data-wid="${w.id}" aria-label="完了">✓</button>
        <button class="del" data-act="ex-del" data-wid="${w.id}" aria-label="種目を削除">✕</button></div>
      ${prevText}
      <div class="cardio-row">
        <label class="field">時間（分）<input inputmode="numeric" data-f="minutes" data-wid="${w.id}" value="${w.minutes ?? ''}"></label>
        <label class="field">距離（km・任意）<input inputmode="decimal" data-f="distance" data-wid="${w.id}" value="${w.distance ?? ''}"></label>
      </div>
      <label class="field">消費 kcal（空欄なら自動で推定）<input inputmode="numeric" data-f="kcal" data-wid="${w.id}" value="${w.kcal ?? ''}" placeholder="自動：約${estimateBurn(w, ui.date)} kcal"></label>
      <label class="field">メモ<input data-f="note" data-wid="${w.id}" value="${esc(w.note || '')}" placeholder="例：ダブルス2セット"></label>
    </div>`;
  }
  return `<div class="ex" data-wid="${w.id}">
    <div class="ex-head"><span class="name">${esc(w.name)}</span>
      <button class="del" data-act="ex-del" data-wid="${w.id}" aria-label="種目を削除">✕</button></div>
    ${prevText}
    ${w.sets.map((s, i) => `
      <div class="set-row">
        <span class="idx">${i + 1}</span>
        <span class="unit-wrap"><input inputmode="decimal" data-f="w" data-wid="${w.id}" data-i="${i}" value="${s.w ?? ''}" placeholder="重量"><span>kg</span></span>
        <span class="unit-wrap"><input inputmode="numeric" data-f="r" data-wid="${w.id}" data-i="${i}" value="${s.r ?? ''}" placeholder="回数"><span>回</span></span>
        <button type="button" class="check ${s.done ? 'on' : ''}" data-act="set-done" data-wid="${w.id}" data-i="${i}" aria-label="セット完了">✓</button>
        <button class="del" data-act="set-del" data-wid="${w.id}" data-i="${i}" aria-label="セット削除">−</button>
      </div>`).join('')}
    <div class="btn-row">
      <button class="btn small" data-act="set-add" data-wid="${w.id}">＋ セット</button>
    </div>
    <div class="ex-prev" style="margin-top:6px" data-burn="${w.id}">消費の目安 約${burnOf(w)} kcal（完了セット×${MIN_PER_SET}分で推定）</div>
    <label class="field" style="margin-top:8px">メモ<input data-f="note" data-wid="${w.id}" value="${esc(w.note || '')}" placeholder="フォーム・感触など"></label>
  </div>`;
}

function newExercise(name, kind) {
  if (kind === 'cardio') return { id: uid(), name, kind, minutes: null, distance: null, done: false, note: '' };
  const prev = lastPerformance(name, ui.date);
  const sets = prev && prev.w.kind !== 'cardio' && prev.w.sets.length
    ? prev.w.sets.map(s => ({ w: s.w, r: s.r, done: false }))
    : [{ w: null, r: null, done: false }, { w: null, r: null, done: false }, { w: null, r: null, done: false }];
  return { id: uid(), name, kind: 'strength', sets, note: '' };
}

function findWorkout(wid) { return day().workouts.find(w => w.id === wid); }

// ---------- 体重タブ ----------
function viewBody() {
  const entries = Object.keys(state.days).sort()
    .map(k => ({ date: k, ...(state.days[k].body || {}) }))
    .filter(e => e.weight || e.bodyFat != null);
  const from = ui.chartRange ? addDays(todayStr(), -ui.chartRange + 1) : (entries[0]?.date || todayStr());
  const ranged = entries.filter(e => e.date >= from);
  const b = day().body;
  return `
  <section class="card">
    <h2>${ui.date === todayStr() ? '今日' : '選択日'}の測定</h2>
    <div class="stats">
      <div class="stat"><div class="v">${b && b.weight ? fmt(b.weight) : '–'}</div><div class="l">体重 kg</div></div>
      <div class="stat"><div class="v">${b && b.bodyFat != null ? fmt(b.bodyFat) : '–'}</div><div class="l">体脂肪率 %</div></div>
      <div class="stat"><div class="v">${b && b.weight && b.bodyFat != null ? fmt(b.weight * (1 - b.bodyFat / 100)) : '–'}</div><div class="l">除脂肪 kg</div></div>
    </div>
    <div class="btn-row" style="margin-top:10px"><button class="btn primary" data-act="body-edit">${b ? '修正する' : '記録する'}</button></div>
    <p class="note" style="margin:10px 0 0">家庭用体組成計は水分量で1〜2%ぶれます。「起床・トイレ後・朝食前」など毎回同じタイミングで測るのがおすすめです。</p>
  </section>

  <div class="seg range-seg" id="rangeSeg">
    ${[[30, '30日'], [90, '90日'], [365, '1年'], [0, '全期間']].map(([v, l]) => `<button type="button" data-range="${v}" class="${ui.chartRange === v ? 'on' : ''}">${l}</button>`).join('')}
  </div>

  <section class="card">
    <h2>体重 <span class="sub">kg</span></h2>
    ${lineChart(ranged.filter(e => e.weight).map(e => ({ x: e.date, y: e.weight })), { unit: 'kg', target: state.goals.weight, from })}
  </section>

  <section class="card">
    <h2>体脂肪率 <span class="sub">% ・ 点線は目標 ${fmt(state.goals.bodyFat)}%</span></h2>
    ${lineChart(ranged.filter(e => e.bodyFat != null).map(e => ({ x: e.date, y: e.bodyFat })), { unit: '%', target: state.goals.bodyFat, from })}
  </section>

  <section class="card">
    <details><summary>表で見る（${ranged.length}件）</summary>
      <table class="tbl"><thead><tr><th>日付</th><th>体重</th><th>体脂肪</th><th>摂取kcal</th></tr></thead>
      <tbody>${ranged.slice().reverse().map(e => `<tr><td>${e.date.slice(5).replace('-', '/')}</td><td>${fmt(e.weight)}</td><td>${fmt(e.bodyFat)}</td><td>${fmt(totals(e.date).kcal || null)}</td></tr>`).join('')}</tbody></table>
    </details>
  </section>`;
}

// 単一系列の折れ線（SVG）。ホバー/タップでツールチップ。
function lineChart(points, { unit, target, from }) {
  if (points.length === 0) return '<p class="empty">データがありません</p>';
  const W = 340, H = 180, L = 36, R = 10, T = 12, B = 24;
  const x0 = parseYmd(from < points[0].x ? from : points[0].x).getTime();
  const x1 = Math.max(parseYmd(points[points.length - 1].x).getTime(), parseYmd(todayStr()).getTime());
  const ys = points.map(p => p.y).concat(target != null ? [target] : []);
  let yMin = Math.min(...ys), yMax = Math.max(...ys);
  const padY = Math.max(0.5, (yMax - yMin) * 0.15);
  yMin = Math.floor((yMin - padY) * 2) / 2; yMax = Math.ceil((yMax + padY) * 2) / 2;
  const sx = t => L + (x1 === x0 ? (W - L - R) / 2 : ((t - x0) / (x1 - x0)) * (W - L - R));
  const sy = v => T + (1 - (v - yMin) / (yMax - yMin)) * (H - T - B);
  const pts = points.map(p => ({ ...p, px: sx(parseYmd(p.x).getTime()), py: sy(p.y) }));

  const ticks = 4;
  const grid = Array.from({ length: ticks + 1 }, (_, i) => yMin + ((yMax - yMin) * i) / ticks);
  const xLabels = [x0, (x0 + x1) / 2, x1].map(t => { const d = new Date(t); return { px: sx(t), l: `${d.getMonth() + 1}/${d.getDate()}` }; });
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${p.px.toFixed(1)},${p.py.toFixed(1)}`).join('');
  const last = pts[pts.length - 1];

  const data = encodeURIComponent(JSON.stringify(pts.map(p => [p.px, p.py, p.x, p.y])));
  return `<div class="chart-wrap" data-points="${data}" data-unit="${unit}" data-w="${W}">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="推移グラフ">
      ${grid.map(v => `<line x1="${L}" x2="${W - R}" y1="${sy(v)}" y2="${sy(v)}" stroke="var(--grid)" stroke-width="1"/>
        <text class="axis" x="${L - 6}" y="${sy(v) + 3}" text-anchor="end">${r1(v)}</text>`).join('')}
      ${xLabels.map((x, i) => `<text class="axis" x="${x.px}" y="${H - 6}" text-anchor="${['start', 'middle', 'end'][i]}">${x.l}</text>`).join('')}
      ${target != null ? `<line x1="${L}" x2="${W - R}" y1="${sy(target)}" y2="${sy(target)}" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="4 4"/>` : ''}
      <path d="${path}" fill="none" stroke="var(--chart)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      ${pts.length <= 14 ? pts.map(p => `<circle cx="${p.px}" cy="${p.py}" r="3" fill="var(--chart)" stroke="var(--card)" stroke-width="2"/>`).join('') : ''}
      <circle cx="${last.px}" cy="${last.py}" r="4.5" fill="var(--chart)" stroke="var(--card)" stroke-width="2"/>
      <text x="${Math.min(last.px, W - R)}" y="${last.py - 10}" text-anchor="end" font-size="11" font-weight="700" fill="var(--text)">${fmt(last.y)}${unit}</text>
      <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="var(--muted)" stroke-width="1" opacity="0"/>
      <circle class="hl" r="5" fill="var(--chart)" stroke="var(--card)" stroke-width="2" opacity="0"/>
      <rect x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent" class="hit"/>
    </svg>
    <div class="chart-tip"></div>
  </div>`;
}

function bindCharts(root) {
  root.querySelectorAll('.chart-wrap').forEach(wrap => {
    const pts = JSON.parse(decodeURIComponent(wrap.dataset.points));
    const unit = wrap.dataset.unit;
    const svg = wrap.querySelector('svg');
    const tip = wrap.querySelector('.chart-tip');
    const cross = svg.querySelector('.cross');
    const hl = svg.querySelector('.hl');
    const W = Number(wrap.dataset.w);
    const move = e => {
      const rect = svg.getBoundingClientRect();
      const scale = rect.width / W;
      const vx = (e.clientX - rect.left) / scale;
      let best = pts[0];
      for (const p of pts) if (Math.abs(p[0] - vx) < Math.abs(best[0] - vx)) best = p;
      cross.setAttribute('x1', best[0]); cross.setAttribute('x2', best[0]); cross.setAttribute('opacity', 1);
      hl.setAttribute('cx', best[0]); hl.setAttribute('cy', best[1]); hl.setAttribute('opacity', 1);
      const d = parseYmd(best[2]);
      tip.textContent = `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}） ${fmt(best[3])}${unit}`;
      tip.style.left = `${Math.max(60, Math.min(rect.width - 60, best[0] * scale))}px`;
      tip.style.top = `${best[1] * scale}px`;
      tip.classList.add('show');
    };
    const leave = () => { tip.classList.remove('show'); cross.setAttribute('opacity', 0); hl.setAttribute('opacity', 0); };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', leave);
  });
}

function bodyModal() {
  const b = day().body || {};
  const prevW = (() => { for (let i = 1; i < 60; i++) { const x = state.days[addDays(ui.date, -i)]?.body; if (x) return x; } return null; })();
  openModal(`<h3>体重・体脂肪率</h3>
    <div class="grid2">
      <label class="field">体重 kg<input name="weight" inputmode="decimal" value="${b.weight ?? ''}" placeholder="${prevW?.weight ?? '65.5'}" autofocus></label>
      <label class="field">体脂肪率 %<input name="bodyFat" inputmode="decimal" value="${b.bodyFat ?? ''}" placeholder="${prevW?.bodyFat ?? '15.8'}"></label>
    </div>
    <label class="field">服装補正 kg（パジャマ等を引く・例 0.5）<input name="clothes" inputmode="decimal" value="0" placeholder="例 0.5"></label>
    <div class="grid2">
      <label class="field">時刻<input name="time" type="time" value="${esc(b.time || nowTime())}"></label>
      <label class="field">タイミング<select name="timing">${['起床後・朝食前', '朝食後', '夜', 'その他'].map(o => `<option ${o === (b.timing || '起床後・朝食前') ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
    </div>
    <div class="btn-row">
      ${day().body ? '<button class="btn danger" value="delete" formnovalidate>削除</button>' : ''}
      <button class="btn" value="cancel" formnovalidate>キャンセル</button><button class="btn primary" value="ok">保存</button></div>`,
  (fd, action) => {
    const d = day(ui.date, true);
    if (action === 'delete') { d.body = null; cleanupDay(ui.date); save(); render(); return; }
    let w = numOrNull(fd.get('weight'));
    const bf = numOrNull(fd.get('bodyFat'));
    if (w == null && bf == null) { toast('体重か体脂肪率を入力してください'); return false; }
    let cl = Math.abs(num(fd.get('clothes')));
    if (cl >= 10) cl = cl / 1000;               // 500 のように g で入れた場合
    if (w != null) w = r1(w - cl);
    if (w != null && !okWeight(w)) { toast('体重がおかしな値です。服装補正は kg（例 0.5）で入れてください'); return false; }
    d.body = { weight: w, bodyFat: bf, time: fd.get('time'), timing: fd.get('timing') };
    save(); render(); toast('保存しました');
  });
}

// ---------- 設定・データタブ ----------
function viewData() {
  const g = state.goals;
  const nDays = Object.keys(state.days).length;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const last = state.lastBackupAt ? new Date(state.lastBackupAt) : null;
  const ok = (b, y, n) => b ? `<b style="color:var(--good)">✓ ${y}</b>` : `<b style="color:var(--warn)">△ ${n}</b>`;
  return `
  <section class="card">
    <h2>保存状況 <span class="sub">${nDays}日分の記録</span></h2>
    <ul class="list small">
      <li><div class="grow">端末内に自動保存（2か所に二重保存）</div>${ok(storageOk.local || storageOk.idb, '正常', '失敗')}</li>
      <li><div class="grow">ホーム画面アプリとして起動</div>${ok(standalone, 'はい', 'ブラウザで表示中')}</li>
      <li><div class="grow">ブラウザによる自動削除の防止</div>${ok(persisted || standalone, '有効', '未確認')}</li>
      <li><div class="grow">最後のバックアップ</div>${last ? `<span>${last.getMonth() + 1}/${last.getDate()} ${pad(last.getHours())}:${pad(last.getMinutes())}</span>` : '<b style="color:var(--warn)">未実施</b>'}</li>
    </ul>
    ${standalone ? '' : '<p class="note">iPhone は Safari の共有ボタン →「ホーム画面に追加」、Android は Chrome のメニュー →「ホーム画面に追加」で追加すると、データが消えにくくなりオフラインでも使えます。</p>'}
  </section>

  <section class="card">
    <h2>バックアップ</h2>
    <p class="small muted" style="margin-top:0">機種変更・誤削除に備えて、週1回くらいファイルに保存しておくと安心です。共有メニューから「ファイルに保存」や Google ドライブ / iCloud Drive を選べます。</p>
    <button class="btn primary block" data-act="backup-share">バックアップを保存（JSON）</button>
    <div class="btn-row" style="margin-top:8px">
      <button class="btn small" data-act="backup-import">ファイルを読み込む（追加・復元）</button>
      <button class="btn small" data-act="paste-import">コードを貼り付け</button>
    </div>
    <input type="file" id="importFile" accept="application/json,.json" class="visually-hidden">
    <p class="slot-label">CSV書き出し（スプレッドシートで開ける）</p>
    <div class="btn-row">
      <button class="btn small" data-act="csv" data-kind="daily">日別まとめ</button>
      <button class="btn small" data-act="csv" data-kind="meals">食事明細</button>
      <button class="btn small" data-act="csv" data-kind="workouts">筋トレ明細</button>
      <button class="btn small" data-act="csv" data-kind="body">体重履歴</button>
    </div>
  </section>

  <section class="card">
    <h2>目標</h2>
    <div class="grid2">
      <label class="field">カロリー kcal<input id="g_kcal" inputmode="numeric" value="${g.kcal}"></label>
      <label class="field">目標体脂肪率 %<input id="g_bodyFat" inputmode="decimal" value="${g.bodyFat ?? ''}"></label>
      <label class="field">P タンパク質 g<input id="g_p" inputmode="numeric" value="${g.p}"></label>
      <label class="field">F 脂質 g<input id="g_f" inputmode="numeric" value="${g.f}"></label>
      <label class="field">C 炭水化物 g<input id="g_c" inputmode="numeric" value="${g.c}"></label>
      <label class="field">カロリー 最低ライン<input id="g_kcalMin" inputmode="numeric" value="${g.kcalMin ?? ''}"></label>
      <label class="field">カロリー 平日目安<input id="g_kcalWeek" inputmode="numeric" value="${g.kcalWeek ?? ''}"></label>
      <label class="field">F 最低ライン g<input id="g_fMin" inputmode="numeric" value="${g.fMin ?? ''}"></label>
      <label class="field">C 最低ライン g<input id="g_cMin" inputmode="numeric" value="${g.cMin ?? ''}"></label>
      <p class="muted small" style="grid-column:1/-1;margin:0">最低ライン＝減量中でもこれ以上はとりたい量（カロリーは基礎代謝が目安）。平日目安＝週末の分を帳尻合わせする日の目安。脂質は体重×0.6g（ホルモン維持）、炭水化物は筋トレの質を保つ目安。空欄で非表示。</p>
      <label class="field">目標体重 kg（任意）<input id="g_weight" inputmode="decimal" value="${g.weight ?? ''}"></label>
      <label class="field" style="grid-column:1/-1">運動の消費カロリーを目標に加える<select id="g_exAdd">${[[0, '加えない'], [0.5, '半分を加える（おすすめ）'], [1, '全部加える']].map(([v, l]) => `<option value="${v}" ${(g.exerciseAdd ?? 0.5) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <p class="muted small" id="pfcCheck"></p>
    <button class="btn primary block" data-act="goals-save">目標を保存</button>
  </section>

  <section class="card">
    <h2>よく食べるメニュー <span class="sub">${state.presets.length}件</span></h2>
    <ul class="list">${state.presets.map((p, i) => `
      <li><div class="grow" data-act="preset-edit" data-id="${p.id}"><div class="name">${esc(p.name)}</div>
        <div class="meta">${fmt(p.kcal)}kcal・P${fmt(p.p)} F${fmt(p.f)} C${fmt(p.c)}</div></div>
        <button class="del" data-act="preset-up" data-id="${p.id}" aria-label="上へ" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="del" data-act="preset-del" data-id="${p.id}" aria-label="削除">✕</button></li>`).join('')}</ul>
    <button class="btn block" data-act="preset-new" style="margin-top:8px">＋ メニューを追加</button>
  </section>

  <section class="card">
    <h2>筋トレテンプレート</h2>
    <ul class="list">${state.templates.map(t => `
      <li><div class="grow" data-act="tpl-edit" data-id="${t.id}"><div class="name">${esc(t.name)}</div>
        <div class="meta">${esc(t.exercises.join('、'))}</div></div>
        <button class="del" data-act="tpl-del" data-id="${t.id}" aria-label="削除">✕</button></li>`).join('')}</ul>
    <button class="btn block" data-act="tpl-new" style="margin-top:8px">＋ テンプレートを追加</button>
  </section>

  <p class="muted small" style="text-align:center">トレ記録 v1 ・ データはこの端末のブラウザに保存されています</p>`;
}

function tplModal(t) {
  const isNew = !t;
  t = t || { name: '', kind: 'strength', exercises: [] };
  openModal(`<h3>${isNew ? 'テンプレートを追加' : 'テンプレートを編集'}</h3>
    <label class="field">名前<input name="name" required value="${esc(t.name)}"></label>
    <label class="field">種類<select name="kind"><option value="strength" ${t.kind !== 'cardio' ? 'selected' : ''}>筋トレ（重量×回数）</option><option value="cardio" ${t.kind === 'cardio' ? 'selected' : ''}>有酸素・スポーツ（時間）</option></select></label>
    <label class="field">種目（1行に1つ）<textarea name="ex" rows="6">${esc(t.exercises.join('\n'))}</textarea></label>
    <div class="btn-row"><button class="btn" value="cancel" formnovalidate>キャンセル</button><button class="btn primary" value="ok">保存</button></div>`,
  fd => {
    const data = { name: String(fd.get('name')).trim(), kind: fd.get('kind'), exercises: String(fd.get('ex')).split('\n').map(s => s.trim()).filter(Boolean) };
    if (!data.exercises.length) { toast('種目を1つ以上入力してください'); return false; }
    if (isNew) state.templates.push({ id: uid(), ...data }); else Object.assign(t, data);
    save(); render();
  });
}

// ---------- CSV / バックアップ ----------
function csvRows(kind) {
  const dates = Object.keys(state.days).sort();
  if (kind === 'daily') {
    const rows = [['日付', '曜日', '摂取kcal', 'P(g)', 'F(g)', 'C(g)', '体重(kg)', '体脂肪率(%)', '筋トレ種目数', '完了セット数', '総挙上量(kg)', '有酸素(分)', '運動消費kcal(推定)', '目標kcal', 'メモ']];
    for (const k of dates) {
      const d = state.days[k], t = totals(k);
      const str = d.workouts.filter(w => w.kind !== 'cardio');
      const car = d.workouts.filter(w => w.kind === 'cardio');
      rows.push([k, WD[parseYmd(k).getDay()], r1(t.kcal), r1(t.p), r1(t.f), r1(t.c), d.body?.weight ?? '', d.body?.bodyFat ?? '',
        str.length, str.reduce((a, w) => a + w.sets.filter(s => s.done).length, 0),
        str.reduce((a, w) => a + w.sets.filter(s => s.done).reduce((x, s) => x + num(s.w) * num(s.r), 0), 0),
        car.reduce((a, w) => a + num(w.minutes), 0), dayBurn(k), kcalGoal(k), d.note || '']);
    }
    return rows;
  }
  if (kind === 'meals') {
    const rows = [['日付', '区分', '時刻', 'メニュー', 'kcal', 'P(g)', 'F(g)', 'C(g)']];
    for (const k of dates) for (const m of state.days[k].meals) rows.push([k, m.slot, m.time || '', m.name, m.kcal, m.p, m.f, m.c]);
    return rows;
  }
  if (kind === 'workouts') {
    const rows = [['日付', '種目', '種類', 'セット', '重量(kg)', '回数', '完了', '時間(分)', '距離(km)', '消費kcal(推定)', 'メモ']];
    for (const k of dates) for (const w of state.days[k].workouts) {
      if (w.kind === 'cardio') rows.push([k, w.name, '有酸素', '', '', '', w.done ? '○' : '', w.minutes ?? '', w.distance ?? '', burnOf(w, k), w.note || '']);
      else w.sets.forEach((s, i) => rows.push([k, w.name, '筋トレ', i + 1, s.w ?? '', s.r ?? '', s.done ? '○' : '', '', '', i === 0 ? burnOf(w, k) : '', i === 0 ? (w.note || '') : '']));
    }
    return rows;
  }
  if (kind === 'body') {
    const rows = [['日付', '時刻', 'タイミング', '体重(kg)', '体脂肪率(%)', '除脂肪量(kg)']];
    for (const k of dates) { const b = state.days[k].body; if (b) rows.push([k, b.time || '', b.timing || '', b.weight ?? '', b.bodyFat ?? '', b.weight && b.bodyFat != null ? r1(b.weight * (1 - b.bodyFat / 100)) : '']); }
    return rows;
  }
  return [];
}

function toCsv(rows) {
  return '﻿' + rows.map(r => r.map(v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
}

async function shareOrDownload(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const file = new File([blob], filename, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return true;
}

function backupJson() {
  return JSON.stringify({ app: 'fitlog', exportedAt: new Date().toISOString(), ...state }, null, 1);
}

async function doBackup() {
  const done = await shareOrDownload(`fitlog-backup-${todayStr()}.json`, backupJson(), 'application/json');
  if (done) { state.lastBackupAt = Date.now(); save(); render(); toast('バックアップしました'); }
}

// 今の記録を残したまま、ファイルの記録を足す（idが同じものは追加しない）
function mergeFrom(obj) {
  const prev = JSON.stringify(state);
  let added = 0;
  for (const [date, src] of Object.entries(obj.days || {})) {
    const d = day(date, true);
    // replaceMeals: この日の食事を丸ごと入れ替える（idが違う古い行も消して訂正するため）
    if (src.replaceMeals && Array.isArray(src.meals)) d.meals = [];
    // 同じidの記録はファイルの内容で上書き（訂正版を読み込めるように）
    for (const m of src.meals || []) {
      const i = m.id ? d.meals.findIndex(x => x.id === m.id) : -1;
      if (i >= 0) d.meals[i] = { ...m }; else d.meals.push({ ...m, id: m.id || uid() });
      added++;
    }
    for (const w of src.workouts || []) {
      const i = w.id ? d.workouts.findIndex(x => x.id === w.id) : -1;
      if (i >= 0) d.workouts[i] = { ...w }; else d.workouts.push({ ...w, id: w.id || uid() });
      added++;
    }
    if (src.body && (!d.body || obj.partial)) { d.body = src.body; added++; }
    if (src.note && !(d.note || '').includes(src.note)) { d.note = d.note ? `${d.note}\n${src.note}` : src.note; added++; }
    cleanupDay(date);
  }
  // よく食べるメニュー：同じ名前なら栄養値を更新、なければ追加
  for (const pr of obj.presets || []) {
    if (!pr || !pr.name) continue;
    const vals = { name: pr.name, kcal: num(pr.kcal), p: num(pr.p), f: num(pr.f), c: num(pr.c) };
    const ex = state.presets.find(x => x.name === pr.name);
    if (ex) Object.assign(ex, vals); else state.presets.push({ id: uid(), ...vals });
    added++;
  }
  // 筋トレのメニュー（テンプレート）：同じ名前なら足りない種目を追加、なければ新規
  for (const t of obj.templates || []) {
    if (!t || !t.name || !Array.isArray(t.exercises)) continue;
    const ex = state.templates.find(x => x.name === t.name);
    if (ex) { for (const n of t.exercises) if (!ex.exercises.includes(n)) { ex.exercises.push(n); added++; } }
    else { state.templates.push({ id: uid(), name: t.name, kind: t.kind || 'strength', exercises: [...t.exercises] }); added++; }
  }
  save();
  render();
  toast(`${added}件の記録を反映しました`, () => { state = normalize(JSON.parse(prev)); save(); render(); });
}

function restoreFrom(obj) {
  if (!obj || typeof obj !== 'object' || !obj.days) throw new Error('バックアップ形式ではありません');
  const prev = JSON.stringify(state);
  state = normalize(obj);
  save();
  render();
  toast(`${Object.keys(state.days).length}日分を復元しました`, () => { state = normalize(JSON.parse(prev)); save(); render(); });
}

let lastVisibleToday = true;
document.addEventListener('visibilitychange', () => {
  // 日付をまたいでアプリに戻ったら今日に切り替え
  if (document.visibilityState === 'visible' && lastVisibleToday && ui.date !== todayStr()) { ui.date = todayStr(); render(); }
  if (document.visibilityState === 'hidden') lastVisibleToday = ui.date === todayStr();
});

// ---------- 描画 ----------
const VIEWS = { today: viewToday, meals: viewMeals, workout: viewWorkout, body: viewBody, data: viewData };

function render() {
  renderHeader();
  const view = $('#view');
  view.innerHTML = VIEWS[ui.tab]();
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
  bindCharts(view);
  if (ui.tab === 'data') updatePfcCheck();
}

function updatePfcCheck() {
  const el = $('#pfcCheck'); if (!el) return;
  const k = num($('#g_p').value) * 4 + num($('#g_f').value) * 9 + num($('#g_c').value) * 4;
  el.textContent = `PFCから計算：${fmt(k)} kcal（目標 ${fmt(num($('#g_kcal').value))} kcal）`;
}

function setTab(tab) {
  ui.tab = tab;
  render();
  window.scrollTo(0, 0);
}

// ---------- イベント ----------
$('#tabbar').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });
$('#prevDay').onclick = () => { ui.date = addDays(ui.date, -1); render(); };
$('#nextDay').onclick = () => { ui.date = addDays(ui.date, 1); render(); };
$('#dateLabel').onclick = () => {
  const p = $('#datePicker');
  if (p.showPicker) { try { p.showPicker(); return; } catch (_) { /* fallthrough */ } }
  ui.date = todayStr(); render();
};
$('#datePicker').onchange = e => { if (e.target.value) { ui.date = e.target.value; render(); } };
$('#syncBadge').onclick = () => setTab('data');

const view = $('#view');

view.addEventListener('click', e => {
  const seg = e.target.closest('[data-slot]');
  if (seg) { ui.mealSlot = seg.dataset.slot; render(); return; }
  const rng = e.target.closest('[data-range]');
  if (rng) { ui.chartRange = Number(rng.dataset.range); render(); return; }

  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const id = el.dataset.id;
  const wid = el.dataset.wid;
  const i = el.dataset.i != null ? Number(el.dataset.i) : null;

  switch (act) {
    case 'goto': setTab(el.dataset.tab); break;

    // 食事
    case 'add-preset': {
      const p = state.presets.find(x => x.id === id); if (!p) return;
      const m = { id: uid(), name: p.name, slot: ui.mealSlot, time: nowTime(), kcal: p.kcal, p: p.p, f: p.f, c: p.c };
      day(ui.date, true).meals.push(m);
      save(); render();
      toast(`${ui.mealSlot}に「${p.name}」を追加`, () => { const d = day(); d.meals = d.meals.filter(x => x.id !== m.id); cleanupDay(ui.date); save(); render(); });
      break;
    }
    case 'meal-manual':
      openModal(mealForm(), fd => {
        const m = { id: uid(), ...readMeal(fd) };
        if (!m.name) return false;
        day(ui.date, true).meals.push(m);
        if (fd.get('toPreset')) state.presets.push({ id: uid(), name: m.name, kcal: m.kcal, p: m.p, f: m.f, c: m.c });
        save(); render(); toast('追加しました');
      });
      break;
    case 'meal-edit': {
      const m = day().meals.find(x => x.id === id); if (!m) return;
      openModal(mealForm(m, '食事を編集', false), fd => { Object.assign(m, readMeal(fd)); save(); render(); });
      break;
    }
    case 'meal-del': {
      const d = day(); const idx = d.meals.findIndex(x => x.id === id); if (idx < 0) return;
      const [m] = d.meals.splice(idx, 1);
      cleanupDay(ui.date); save(); render();
      toast(`「${m.name}」を削除`, () => { day(ui.date, true).meals.splice(idx, 0, m); save(); render(); });
      break;
    }

    // 筋トレ
    case 'tpl-apply': {
      const t = state.templates.find(x => x.id === id); if (!t) return;
      const d = day(ui.date, true);
      if (t.kind === 'cardio') {
        openModal(`<h3>${esc(t.name)}</h3><p class="muted small">追加する種目を選んでください</p>
          <div class="chips">${t.exercises.map(n => `<button class="chip" value="${esc(n)}"><span class="n">${esc(n)}</span></button>`).join('')}</div>
          <div class="btn-row" style="margin-top:12px"><button class="btn" value="cancel" formnovalidate>キャンセル</button></div>`,
        (fd, action) => { d.workouts.push(newExercise(action, 'cardio')); save(); render(); });
        return;
      }
      const existing = new Set(d.workouts.map(w => w.name));
      const added = t.exercises.filter(n => !existing.has(n));
      added.forEach(n => d.workouts.push(newExercise(n, 'strength')));
      save(); render();
      toast(added.length ? `${t.name}：${added.length}種目を追加（前回の重量を反映）` : 'すでに追加済みです');
      break;
    }
    case 'ex-add': {
      const known = [...new Set([...state.templates.flatMap(t => t.exercises), ...Object.values(state.days).flatMap(d => d.workouts.map(w => w.name))])];
      openModal(`<h3>種目を追加</h3>
        <label class="field">種目名<input name="name" list="exList" required placeholder="例：懸垂"></label>
        <datalist id="exList">${known.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
        <label class="field">種類<select name="kind"><option value="strength">筋トレ（重量×回数）</option><option value="cardio">有酸素・スポーツ（時間）</option></select></label>
        <div class="btn-row"><button class="btn" value="cancel" formnovalidate>キャンセル</button><button class="btn primary" value="ok">追加</button></div>`,
      fd => { day(ui.date, true).workouts.push(newExercise(String(fd.get('name')).trim(), fd.get('kind'))); save(); render(); });
      break;
    }
    case 'ex-del': {
      const d = day(); const idx = d.workouts.findIndex(w => w.id === wid); if (idx < 0) return;
      const [w] = d.workouts.splice(idx, 1);
      cleanupDay(ui.date); save(); render();
      toast(`「${w.name}」を削除`, () => { day(ui.date, true).workouts.splice(idx, 0, w); save(); render(); });
      break;
    }
    case 'set-add': {
      const w = findWorkout(wid); if (!w) return;
      const last = w.sets[w.sets.length - 1];
      w.sets.push({ w: last?.w ?? null, r: last?.r ?? null, done: false });
      save(); render();
      break;
    }
    case 'set-del': {
      const w = findWorkout(wid); if (!w) return;
      w.sets.splice(i, 1); save(); render();
      break;
    }
    case 'set-done': {
      const w = findWorkout(wid); if (!w) return;
      const s = w.sets[i]; s.done = !s.done;
      el.classList.toggle('on', s.done);
      if (s.done && navigator.vibrate) navigator.vibrate(15);
      const bl = view.querySelector(`[data-burn="${wid}"]`); if (bl) bl.textContent = `消費の目安 約${burnOf(w)} kcal（完了セット×${MIN_PER_SET}分で推定）`;
      save();
      break;
    }
    case 'cardio-done': {
      const w = findWorkout(wid); if (!w) return;
      w.done = !w.done; el.classList.toggle('on', w.done); save();
      break;
    }

    // 体重
    case 'body-edit': bodyModal(); break;

    // 設定
    case 'goals-save': {
      state.goals = {
        kcal: num($('#g_kcal').value), p: num($('#g_p').value), f: num($('#g_f').value), c: num($('#g_c').value),
        fMin: numOrNull($('#g_fMin').value), cMin: numOrNull($('#g_cMin').value),
        kcalMin: numOrNull($('#g_kcalMin').value), kcalWeek: numOrNull($('#g_kcalWeek').value),
        bodyFat: numOrNull($('#g_bodyFat').value), weight: numOrNull($('#g_weight').value),
        exerciseAdd: Number($('#g_exAdd').value),
      };
      save(); render(); toast('目標を保存しました');
      break;
    }
    case 'preset-new':
    case 'preset-edit': {
      const p = act === 'preset-edit' ? state.presets.find(x => x.id === id) : null;
      openModal(`<h3>${p ? 'メニューを編集' : 'メニューを追加'}</h3>
        <label class="field">名前<input name="name" required value="${esc(p?.name || '')}"></label>
        <div class="grid4">
          <label class="field">kcal<input name="kcal" inputmode="decimal" value="${p?.kcal ?? ''}"></label>
          <label class="field">P g<input name="p" inputmode="decimal" value="${p?.p ?? ''}"></label>
          <label class="field">F g<input name="f" inputmode="decimal" value="${p?.f ?? ''}"></label>
          <label class="field">C g<input name="c" inputmode="decimal" value="${p?.c ?? ''}"></label>
        </div>
        <div class="btn-row"><button class="btn" value="cancel" formnovalidate>キャンセル</button><button class="btn primary" value="ok">保存</button></div>`,
      fd => {
        const m = readMeal(fd);
        const data = { name: m.name, kcal: m.kcal, p: m.p, f: m.f, c: m.c };
        if (p) Object.assign(p, data); else state.presets.push({ id: uid(), ...data });
        save(); render();
      });
      break;
    }
    case 'preset-up': {
      const idx = state.presets.findIndex(x => x.id === id);
      if (idx > 0) { [state.presets[idx - 1], state.presets[idx]] = [state.presets[idx], state.presets[idx - 1]]; save(); render(); }
      break;
    }
    case 'preset-del': {
      const idx = state.presets.findIndex(x => x.id === id); if (idx < 0) return;
      const [p] = state.presets.splice(idx, 1); save(); render();
      toast(`「${p.name}」を削除`, () => { state.presets.splice(idx, 0, p); save(); render(); });
      break;
    }
    case 'tpl-new': tplModal(null); break;
    case 'tpl-edit': tplModal(state.templates.find(x => x.id === id)); break;
    case 'tpl-del': {
      const idx = state.templates.findIndex(x => x.id === id); if (idx < 0) return;
      const [t] = state.templates.splice(idx, 1); save(); render();
      toast(`「${t.name}」を削除`, () => { state.templates.splice(idx, 0, t); save(); render(); });
      break;
    }
    case 'backup-share': doBackup(); break;
    case 'backup-import': $('#importFile').click(); break;
    case 'paste-import': pasteImport(); break;
    case 'copy-claude': copyForClaude(); break;
    case 'csv': {
      const kind = el.dataset.kind;
      const names = { daily: '日別まとめ', meals: '食事明細', workouts: '筋トレ明細', body: '体重履歴' };
      shareOrDownload(`fitlog-${names[kind]}-${todayStr()}.csv`, toCsv(csvRows(kind)), 'text/csv');
      break;
    }
  }
});

// 入力欄（セット重量・回数・メモ）は入力のたびに保存
view.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'dayNote') {
    day(ui.date, true).note = t.value; cleanupDay(ui.date); save();
    return;
  }
  if (t.id && t.id.startsWith('g_')) { updatePfcCheck(); return; }
  const f = t.dataset.f, wid = t.dataset.wid;
  if (!f || !wid) return;
  const w = findWorkout(wid); if (!w) return;
  if (f === 'note') w.note = t.value;
  else if (f === 'w' || f === 'r') w.sets[Number(t.dataset.i)][f] = numOrNull(t.value);
  else if (f === 'minutes' || f === 'distance' || f === 'kcal') w[f] = numOrNull(t.value);
  if (f === 'minutes') { const k = view.querySelector(`input[data-f="kcal"][data-wid="${wid}"]`); if (k) k.placeholder = `自動：約${estimateBurn(w, ui.date)} kcal`; }
  save();
});

view.addEventListener('change', e => {
  if (e.target.id !== 'importFile') return;
  const file = e.target.files[0]; if (!file) return;
  file.text().then(txt => showImportModal(parseImport(txt), `「${file.name}」`))
    .catch(err => toast('読み込み失敗：' + err.message));
  e.target.value = '';
});

// ---------- Claude との受け渡し（コード／リンク） ----------
// 形式: "FITLOG1:" + base64url(UTF-8 JSON)。URL の #import=… でも受け取れる（# 以降はサーバーに送られない）
const CODE_PREFIX = 'FITLOG1:';
function toB64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64Url(b64) {
  const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}
function parseImport(text) {
  let t = String(text || '').trim().replace(/^```\w*|```$/g, '').trim();
  const i = t.indexOf(CODE_PREFIX);
  if (i >= 0) t = fromB64Url(t.slice(i + CODE_PREFIX.length).replace(/\s+/g, ''));
  const obj = JSON.parse(t);
  if (obj && typeof obj === 'object' && !obj.days && Array.isArray(obj.presets)) obj.days = {};
  if (!obj || typeof obj !== 'object' || !obj.days) throw new Error('記録データではありません');
  return obj;
}
function describeImport(obj) {
  return Object.keys(obj.days).sort().map(k => {
    const d = obj.days[k], dt = parseYmd(k), parts = [];
    if (d.meals && d.meals.length) parts.push(`食事${d.meals.length}件（${fmt(d.meals.reduce((a, m) => a + num(m.kcal), 0))}kcal）`);
    if (d.replaceMeals) parts.push('<span style="color:#d9534f">※この日の食事は今の記録を消してこの内容に入れ替え</span>');
    if (d.workouts && d.workouts.length) parts.push(`運動${d.workouts.length}件`);
    if (d.body) parts.push('体重');
    if (d.note) parts.push('メモ');
    return `<li><b>${dt.getMonth() + 1}/${dt.getDate()}（${WD[dt.getDay()]}）</b> ${parts.join('・') || '—'}</li>`;
  }).join('') + ((obj.presets || []).length ? `<li><b>よく食べるメニュー ${obj.presets.length}件</b>：${obj.presets.map(p => esc(p.name)).join('、')}</li>` : '')
    + (obj.templates || []).map(t => `<li><b>筋トレメニュー「${esc(t.name)}」</b>に種目：${t.exercises.map(esc).join('、')}</li>`).join('');
}
function showImportModal(obj, label) {
  openModal(`<h3>${esc(label)}を読み込む</h3>
    <ul class="small" style="padding-left:18px;margin:0 0 10px">${describeImport(obj)}</ul>
    <p class="note"><b>追加</b>：今の記録は残したまま足します（同じ記録は二重にならず、訂正版なら上書き）。${obj.partial ? '' : '<br><b>置き換え</b>：今の記録をすべてこの内容にします（機種変更時の復元用）。'}</p>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn" value="cancel" formnovalidate>キャンセル</button>
      ${obj.partial ? '' : '<button class="btn danger" value="replace">置き換え</button>'}
      <button class="btn primary" value="merge">追加</button></div>`,
  (fd, action) => {
    if (action === 'replace') restoreFrom(obj);
    else mergeFrom(obj);
    const first = Object.keys(obj.days).sort().pop();
    if (first) { ui.date = first; ui.tab = 'today'; render(); }
    else if ((obj.presets || []).length) { ui.tab = 'meals'; render(); }
    else if ((obj.templates || []).length) { ui.tab = 'workout'; render(); }
  });
}
function manualPasteModal() {
  openModal(`<h3>Claudeからの記録を貼り付け</h3>
    <label class="field">Claudeが送った「FITLOG1:…」のコード、または記録ファイルの中身を貼り付けてください<textarea name="code" rows="5" required></textarea></label>
    <div class="btn-row"><button class="btn" value="cancel" formnovalidate>キャンセル</button><button class="btn primary" value="ok">次へ</button></div>`,
  fd => {
    let obj;
    try { obj = parseImport(fd.get('code')); } catch (e) { toast('読み取れませんでした：' + e.message); return false; }
    setTimeout(() => showImportModal(obj, 'Claudeからの記録'), 0);
  });
}
async function pasteImport() {
  try {
    const txt = await navigator.clipboard.readText();
    // コード（FITLOG1:…）でも、記録ファイルの中身（JSON）をそのままコピーしたものでもOK
    if (txt && (txt.includes(CODE_PREFIX) || txt.includes('"days"'))) return showImportModal(parseImport(txt), 'Claudeからの記録');
  } catch (_) { /* 許可されない端末では手動貼り付け */ }
  manualPasteModal();
}
async function copyForClaude() {
  const days = {};
  // 今日までの7日分（別の日を開いていれば、その日までの7日分も含める）
  for (const end of new Set([todayStr(), ui.date]))
    for (let i = 0; i < 7; i++) { const k = addDays(end, -i); if (state.days[k]) days[k] = state.days[k]; }
  if (!Object.keys(days).length) { toast('この1週間の記録がありません'); return; }
  const code = CODE_PREFIX + toB64Url(JSON.stringify({ app: 'fitlog', partial: true, goals: state.goals, days }));
  try {
    await navigator.clipboard.writeText(code);
    toast('コピーしました。Claudeのチャットに貼り付けてください');
  } catch (_) {
    openModal(`<h3>Claudeに送る記録</h3><p class="small muted">下の文字を全部選択してコピーし、Claudeに貼り付けてください。</p>
      <textarea rows="6" readonly style="width:100%;font-size:12px" onclick="this.select()">${esc(code)}</textarea>
      <div class="btn-row" style="margin-top:8px"><button class="btn primary" value="cancel">閉じる</button></div>`, () => {});
  }
}
function importFromHash() {
  const m = location.hash.match(/^#import=(.+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  try { showImportModal(parseImport(CODE_PREFIX + m[1]), 'Claudeからの記録'); }
  catch (e) { toast('リンクの記録を読み取れませんでした'); }
}
window.addEventListener('hashchange', importFromHash);

// ---------- Service Worker（オフライン対応） ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW登録失敗', err));
  // 新しい版が有効になったら1回だけ自動で再読み込み（開き直さなくても最新版になる）
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true; location.reload();
  });
}

render();
reconcileStorage();
requestPersist();
importFromHash();
