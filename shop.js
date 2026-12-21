/* Shop tab: CO2 and propane tanks, hazers, and shop supplies (haze fluid drum, cleaner, distilled water).
   Loaded before app.js; uses its helpers (sb, S, $view, esc, num, fmtDate, setTitle, toast, unitById, STATUS_LABEL, RANK) at run time.
   Data: shop_items / shop_moves / shop_level_readings / hazer_topoffs, views shop_item_status and hazer_status. */
'use strict';

const LOC_LABEL = { full: 'Full at shop', empty: 'Empty at shop', at_vendor: 'At Humphries', on_job: 'Out on a job', in_stock: 'On hand' };
const LOC_COL = { full: 'full_qty', empty: 'empty_qty', at_vendor: 'at_vendor_qty', on_job: 'on_job_qty', in_stock: 'in_stock_qty' };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const todayDenver = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

async function loadShop() {
  const [items, hazers] = await Promise.all([
    sb.from('shop_item_status').select('*').order('sort_order'),
    sb.from('hazer_status').select('*').order('code')
  ]);
  for (const r of [items, hazers]) if (r.error) throw r.error;
  S.shop = items.data; S.hazers = hazers.data;
}
const shopItem = (code) => (S.shop || []).find((i) => i.code === code);
const shopById = (id) => (S.shop || []).find((i) => i.item_id === id);

// What needs doing, worked out from the counts. Used by the Shop tab and the Due screen.
function shopTodo() {
  const run = [], buy = [];
  for (const i of S.shop || []) {
    if (i.kind === 'tank') {
      const ready = i.at_vendor_qty > 0 && i.vendor_ready_on && i.vendor_ready_on <= todayDenver();
      if (ready) run.push(`Pick up ${i.at_vendor_qty} × ${i.name} (ready)`);
      if (i.empty_qty > 0) run.push(`${i.vendor_mode === 'drop_off' ? 'Drop off' : i.vendor_mode === 'swap' ? 'Swap' : 'Fill'} ${i.empty_qty} × ${i.name}`);
    } else if (i.kind === 'supply' && i.in_stock_qty < (i.target_qty || 0)) {
      buy.push(`Buy ${plural(i.target_qty - i.in_stock_qty, i.code === 'DISTILLED' ? 'jug' : 'bottle')} of ${i.name.replace(/\s*\(.*\)/, '').toLowerCase()} (have ${i.in_stock_qty}, keep ${i.target_qty})`);
    } else if (i.kind === 'level' && i.level_percent != null && i.level_percent <= i.reorder_at_percent) {
      buy.push(`Order a new drum of haze fluid (at ${num(i.level_percent)}%)`);
    }
  }
  const topoff = (S.hazers || []).filter((h) => h.needs_topoff);
  const cleaning = (S.hazers || []).filter((h) => hazerCleaning(h.unit_id));
  return { run, buy, topoff, cleaning };
}
function hazerCleaning(unitId) {
  return S.status.find((s) => s.unit_id === unitId && (s.status === 'overdue' || s.status === 'due_soon'));
}

// Small block for the top of the Due screen.
function shopHomeHTML() {
  if (!S.shop) return '';
  const t = shopTodo();
  const rows = [];
  if (t.run.length) rows.push(['Humphries run needed', t.run.join(' · ')]);
  if (t.buy.length) rows.push(['Buy / order', t.buy.join(' · ')]);
  if (t.topoff.length) rows.push(['Hazers to top off', t.topoff.map((h) => h.name).join(', ')]);
  if (!rows.length) return '';
  return `<h2>Equipment</h2><div class="card">${rows.map(([a, b]) => `<a class="row" href="#/shop"><div class="grow"><div class="t">${esc(a)}</div><div class="s">${esc(b)}</div></div><span class="chev">›</span></a>`).join('')}</div>`;
}

// ---------- Shop tab ----------
async function viewShop() {
  setTitle('Equipment', false);
  await loadShop();
  const t = shopTodo();
  let html = '';
  if (t.run.length) html += `<div class="card" style="padding:14px"><div class="t" style="font-weight:700;color:var(--amber)">Humphries run needed</div>
    <ul class="small" style="margin:6px 0 0;padding-left:20px">${t.run.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    <a class="btn" href="#/shop-run">I did the Humphries run</a></div>`;
  else html += `<div class="banner green">All tanks are full or at Humphries.</div>`;
  if (t.buy.length) html += `<div class="banner amber">${t.buy.map(esc).join('<br>')}</div>`;

  html += `<h2>Tanks</h2>`;
  for (const i of S.shop.filter((x) => x.kind === 'tank')) html += tankCard(i);

  html += `<h2>Hazers</h2><div class="card">${(S.hazers || []).map((h) => {
    const c = hazerCleaning(h.unit_id);
    const pills = [h.needs_topoff ? '<span class="pill due_soon">Top off</span>' : '', c ? `<span class="pill ${c.status}">Clean</span>` : ''].join('');
    return `<a class="row" href="#/shop-hazer/${h.unit_id}"><div class="grow"><div class="t">${esc(h.name)}</div>
      <div class="s">${num(h.current_hours)} h${h.last_topoff_at ? ' · topped off ' + fmtDate(h.last_topoff_at) : ''}</div></div>${pills || '<span class="pill ok">Ready</span>'}</a>`;
  }).join('')}</div>`;

  html += `<h2>Supplies</h2><div class="card">${S.shop.filter((x) => x.kind !== 'tank').map((i) => {
    const low = i.kind === 'level' ? i.level_percent != null && i.level_percent <= i.reorder_at_percent : i.in_stock_qty < (i.target_qty || 0);
    const val = i.kind === 'level' ? (i.level_percent == null ? 'No reading' : num(i.level_percent) + '% full') : `${i.in_stock_qty} on hand · keep ${i.target_qty}`;
    return `<a class="row" href="#/shop-supply/${i.item_id}"><div class="grow"><div class="t">${esc(i.name)}</div><div class="s">${esc(val)}</div></div>
      <span class="pill ${low ? 'overdue' : 'ok'}">${low ? (i.kind === 'level' ? 'Order' : 'Buy') : 'OK'}</span></a>`;
  }).join('')}</div>`;
  html += `<a class="btn secondary" href="#/shop-history">History</a>`;
  $view.innerHTML = html;
}

function tankCard(i) {
  const cells = [['full', i.full_qty], ['empty', i.empty_qty]];
  if (i.vendor_mode === 'drop_off') cells.push(['at_vendor', i.at_vendor_qty]);
  if (i.on_job_qty > 0) cells.push(['on_job', i.on_job_qty]);
  const ready = i.at_vendor_qty > 0 && i.vendor_ready_on
    ? (i.vendor_ready_on <= todayDenver() ? `<div class="banner green small" style="margin:8px 0 0">Ready for pickup at Humphries</div>` : `<p class="small muted" style="margin:6px 0 0">Ready about ${fmtDate(i.vendor_ready_on)}</p>`) : '';
  const a = (act, label, show = true) => show ? `<a class="btn secondary" style="margin-top:8px;padding:10px" href="#/shop-move/${i.item_id}/${act}">${label}</a>` : '';
  const fillLabel = i.vendor_mode === 'swap' ? 'Swapped' : 'Filled';
  return `<div class="card" style="padding:12px 14px"><div style="font-weight:700">${esc(i.name)} <span class="muted small">(${i.total_qty})</span></div>
    <div class="grid2" style="grid-template-columns:repeat(${cells.length},1fr);margin-top:8px">${cells.map(([loc, n]) =>
      `<div class="stat center"><div class="n" style="${loc === 'empty' && n ? 'color:var(--red)' : ''}">${n}</div><div class="l">${LOC_LABEL[loc]}</div></div>`).join('')}</div>
    ${ready}
    <div class="grid2" style="margin-top:2px">
      ${a('use', 'Used one', i.full_qty > 0)}
      ${i.vendor_mode === 'drop_off' ? a('drop', 'Dropped off', i.empty_qty > 0) + a('pickup', 'Picked up', i.at_vendor_qty > 0) : a('fill', fillLabel, i.empty_qty > 0)}
      ${a('job_out', 'Took to a job', i.full_qty > 0)}${a('job_back', 'Back from job', i.on_job_qty > 0)}
      ${a('fix', 'Fix count')}
    </div></div>`;
}

// ---------- Move tanks / supplies ----------
const MOVES = {
  use: { title: 'Used', from: 'full', to: 'empty', q: 'How many were used up?' },
  drop: { title: 'Dropped off at Humphries', from: 'empty', to: 'at_vendor', q: 'How many did you drop off?' },
  pickup: { title: 'Picked up from Humphries', from: 'at_vendor', to: 'full', q: 'How many did you pick up (full)?' },
  fill: { title: 'Filled / swapped', from: 'empty', to: 'full', q: 'How many are full now?' },
  job_out: { title: 'Took to a job', from: 'full', to: 'on_job', q: 'How many went out?' },
  sup_use: { title: 'Used / opened', from: 'in_stock', to: null, q: 'How many were used or opened?' },
  sup_buy: { title: 'Bought', from: null, to: 'in_stock', q: 'How many did you buy?' }
};
async function viewShopMove(itemId, act) {
  if (!S.shop) await loadShop();
  const i = shopById(itemId); if (!i) { location.hash = '#/shop'; return; }
  if (act === 'fix') return viewShopFix(i);
  if (act === 'job_back') return viewShopJobBack(i);
  const m = MOVES[act]; if (!m) { location.hash = '#/shop'; return; }
  const max = m.from ? i[LOC_COL[m.from]] : 999;
  const def = act === 'drop' || act === 'pickup' || act === 'fill' ? max : 1;
  setTitle(i.name, true);
  $view.innerHTML = `<form id="f"><p class="muted" style="margin-top:0"><b>${esc(m.title)}</b>${m.from ? ` · ${max} ${LOC_LABEL[m.from].toLowerCase()}` : ''}</p>
    <label for="q">${esc(m.q)}</label><input id="q" type="number" inputmode="numeric" min="1" max="${max}" step="1" value="${Math.min(def, max)}" required>
    ${act === 'drop' ? `<label for="rd">Ready for pickup about</label><input id="rd" type="date" value="${addBizDays(todayDenver(), 3)}">
      <p class="small muted">Humphries usually takes 3 business days. Change it if they gave you a date.</p>` : ''}
    <label for="nt">Note (optional)</label><input id="nt">
    <button class="btn" type="submit">Save</button></form>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const qty = Number(document.getElementById('q').value);
    if (!(qty >= 1) || qty > max) return toast(`Enter 1 to ${max}`);
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const rd = document.getElementById('rd');
    const { error } = await sb.from('shop_moves').insert({ item_id: i.item_id, qty, from_loc: m.from, to_loc: m.to,
      est_ready_on: rd && rd.value ? rd.value : null, note: document.getElementById('nt').value.trim() || null });
    if (error) { btn.disabled = false; return toast('Error: ' + error.message); }
    toast('Saved'); history.back();
  };
}
function addBizDays(iso, n) {
  const d = new Date(iso + 'T12:00:00'); let added = 0;
  while (added < n) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) added++; }
  return d.toISOString().slice(0, 10);
}
function viewShopJobBack(i) {
  setTitle(i.name, true);
  $view.innerHTML = `<form id="f"><p class="muted" style="margin-top:0"><b>Back from a job</b> · ${i.on_job_qty} out</p>
    <label for="qf">Came back still full</label><input id="qf" type="number" inputmode="numeric" min="0" max="${i.on_job_qty}" value="0">
    <label for="qe">Came back empty</label><input id="qe" type="number" inputmode="numeric" min="0" max="${i.on_job_qty}" value="${i.on_job_qty}">
    <button class="btn" type="submit">Save</button></form>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const f = Number(qf.value) || 0, em = Number(qe.value) || 0;
    if (f + em < 1 || f + em > i.on_job_qty) return toast(`Total must be 1 to ${i.on_job_qty}`);
    const rows = [];
    if (f) rows.push({ item_id: i.item_id, qty: f, from_loc: 'on_job', to_loc: 'full' });
    if (em) rows.push({ item_id: i.item_id, qty: em, from_loc: 'on_job', to_loc: 'empty' });
    const { error } = await sb.from('shop_moves').insert(rows);
    if (error) return toast('Error: ' + error.message);
    toast('Saved'); history.back();
  };
}
// Fix count: type the real numbers; differences are saved as corrections so the history stays honest.
function viewShopFix(i) {
  setTitle('Fix count: ' + i.name, true);
  const locs = i.kind === 'tank' ? ['full', 'empty', ...(i.vendor_mode === 'drop_off' ? ['at_vendor'] : []), 'on_job'] : ['in_stock'];
  $view.innerHTML = `<form id="f"><p class="small muted" style="margin-top:0">Type what's really there after a count.</p>
    ${locs.map((l) => `<label for="c_${l}">${LOC_LABEL[l]}</label><input id="c_${l}" type="number" inputmode="numeric" min="0" step="1" value="${i[LOC_COL[l]]}">`).join('')}
    <p id="tot" class="small muted"></p>
    <button class="btn" type="submit">Save count</button></form>`;
  const total = () => locs.reduce((s, l) => s + (Number(document.getElementById('c_' + l).value) || 0), 0);
  const showTot = () => { if (i.total_qty) document.getElementById('tot').textContent = `Total ${total()} of ${i.total_qty}${total() !== i.total_qty ? ' (doesn\'t match; that\'s OK if a tank was added or lost)' : ''}`; };
  $view.querySelectorAll('input').forEach((el) => el.oninput = showTot); showTot();
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const rows = [];
    for (const l of locs) {
      const d = (Number(document.getElementById('c_' + l).value) || 0) - i[LOC_COL[l]];
      if (d > 0) rows.push({ item_id: i.item_id, qty: d, from_loc: null, to_loc: l, is_correction: true, note: 'Count fix' });
      if (d < 0) rows.push({ item_id: i.item_id, qty: -d, from_loc: l, to_loc: null, is_correction: true, note: 'Count fix' });
    }
    if (!rows.length) { history.back(); return; }
    const { error } = await sb.from('shop_moves').insert(rows);
    if (error) return toast('Error: ' + error.message);
    toast('Count saved'); history.back();
  };
}

// ---------- Humphries run: everything in one form ----------
async function viewShopRun() {
  await loadShop();
  setTitle('Humphries run', true);
  const tanks = S.shop.filter((i) => i.kind === 'tank');
  const field = (i, key, label, max) => max > 0 ? `<label for="${key}_${i.code}">${esc(label)} <span class="muted small">(${max} max)</span></label>
    <input id="${key}_${i.code}" data-item="${i.item_id}" data-k="${key}" data-max="${max}" type="number" inputmode="numeric" min="0" max="${max}" value="${max}">` : '';
  $view.innerHTML = `<form id="f"><p class="small muted" style="margin-top:0">Numbers are filled in with everything. Change any that didn't happen.</p>
    ${tanks.map((i) => i.vendor_mode === 'drop_off'
      ? field(i, 'pickup', `Picked up full: ${i.name}`, i.at_vendor_qty) + field(i, 'drop', `Dropped off empty: ${i.name}`, i.empty_qty)
      : field(i, 'fill', `${i.vendor_mode === 'swap' ? 'Swapped' : 'Filled'}: ${i.name}`, i.empty_qty)).join('')}
    <label for="rd">50 lb CO2 ready for pickup about</label><input id="rd" type="date" value="${addBizDays(todayDenver(), 3)}">
    <button class="btn" type="submit">Save Humphries run</button></form>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const rows = [];
    for (const el of $view.querySelectorAll('input[data-item]')) {
      const q = Number(el.value) || 0; if (!q) continue;
      if (q > Number(el.dataset.max)) return toast('Too many: ' + el.labels[0].textContent);
      const m = MOVES[el.dataset.k];
      rows.push({ item_id: el.dataset.item, qty: q, from_loc: m.from, to_loc: m.to, est_ready_on: el.dataset.k === 'drop' ? (rd.value || null) : null, note: 'Humphries run' });
    }
    if (!rows.length) return toast('Nothing to save');
    const btn = e.target.querySelector('button'); btn.disabled = true;
    // pick-ups first so the same tanks can't be counted twice
    rows.sort((a, b) => (a.from_loc === 'at_vendor' ? 0 : 1) - (b.from_loc === 'at_vendor' ? 0 : 1));
    const { error } = await sb.from('shop_moves').insert(rows);
    if (error) { btn.disabled = false; return toast('Error: ' + error.message); }
    toast('Humphries run saved'); location.hash = '#/shop';
  };
}

// ---------- Hazer: back from a gig ----------
async function viewShopHazer(unitId) {
  if (!S.hazers) await loadShop();
  const h = S.hazers.find((x) => x.unit_id === unitId); const u = unitById(unitId);
  if (!h || !u) { location.hash = '#/shop'; return; }
  setTitle(h.name, true);
  const c = hazerCleaning(unitId);
  const clean = S.status.find((s) => s.unit_id === unitId);
  const drum = shopItem('HAZE-DRUM');
  $view.innerHTML = `
    <div class="grid2"><div class="stat"><div class="n">${num(h.current_hours)}</div><div class="l">hours (estimated)</div></div>
      <div class="stat"><div class="n" style="font-size:16px">${h.needs_topoff ? 'Needs top-off' : h.last_topoff_at ? 'Topped off' : 'Not logged yet'}</div><div class="l">${h.last_topoff_at ? fmtDate(h.last_topoff_at) : 'fluid'}</div></div></div>
    ${c ? `<div class="banner ${c.status === 'overdue' ? 'red' : 'amber'}" style="margin-top:10px">Cleaning ${c.status === 'overdue' ? 'due now' : 'due soon'}. ${esc(remainingText(c, u))}</div>` : ''}
    <form id="f"><h2>Back from a gig</h2>
      <label for="hr">About how many hours did it run?</label><input id="hr" type="number" inputmode="decimal" step="0.5" min="0">
      <label class="check" style="border:0;padding:8px 0;font-weight:600"><input id="to" type="checkbox" checked style="width:auto;margin-right:10px">Topped off to 3/4</label>
      ${drum ? `<label for="dl">Haze drum level now, % <span class="muted small">(optional, last ${drum.level_percent == null ? '—' : num(drum.level_percent) + '%'})</span></label><input id="dl" type="number" inputmode="numeric" min="0" max="100">` : ''}
      <button class="btn" type="submit">Save</button></form>
    ${clean ? `<a class="btn secondary" href="#/service/${unitId}/${clean.service_item_id}">Log a cleaning</a>
      <p class="small muted">Cleaning: run Chauvet FCQ cleaner 60–90 s at full output, then distilled water at least 30 s. Due every 40 h or 60 days.</p>` : ''}
    <a class="btn secondary" href="#/unit/${unitId}">Service schedule, papers and history</a>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const ran = hr.value === '' ? null : Number(hr.value);
    const topped = document.getElementById('to').checked;
    const dlEl = document.getElementById('dl'); const lvl = dlEl && dlEl.value !== '' ? Number(dlEl.value) : null;
    if (ran == null && !topped && lvl == null) return toast('Nothing to save');
    if (lvl != null && (lvl < 0 || lvl > 100)) return toast('Drum level is 0 to 100');
    const btn = e.target.querySelector('button'); btn.disabled = true;
    if (ran) {
      const r = await sb.from('readings').insert({ unit_id: unitId, hours: Number(h.current_hours || 0) + ran, note: `Gig: about ${ran} h` });
      if (r.error) { btn.disabled = false; return toast('Error: ' + r.error.message); }
    }
    if (topped) {
      const r = await sb.from('hazer_topoffs').insert({ unit_id: unitId });
      if (r.error) { btn.disabled = false; return toast('Error: ' + r.error.message); }
    }
    if (lvl != null) {
      const r = await sb.from('shop_level_readings').insert({ item_id: drum.item_id, percent: lvl });
      if (r.error) { btn.disabled = false; return toast('Error: ' + r.error.message); }
    }
    toast('Saved'); S.loadedAt = 0; location.hash = '#/shop';
  };
}

// ---------- Supplies ----------
async function viewShopSupply(itemId) {
  if (!S.shop) await loadShop();
  const i = shopById(itemId); if (!i) { location.hash = '#/shop'; return; }
  setTitle(i.name, true);
  if (i.kind === 'level') {
    const est = i.level_percent == null ? '' : `About ${num(i.level_percent * 0.55, 1)} gal left. Order a new drum at ${num(i.reorder_at_percent)}%.`;
    $view.innerHTML = `<div class="stat"><div class="n">${i.level_percent == null ? '—' : num(i.level_percent) + '%'}</div><div class="l">full${i.level_recorded_at ? ' · checked ' + fmtDate(i.level_recorded_at) : ''}</div></div>
      <p class="small muted">${esc(est)}</p>
      <form id="f"><label for="pc">Drum level now, %</label><input id="pc" type="number" inputmode="numeric" min="0" max="100" required>
      <button class="btn" type="submit">Save level</button></form>
      <button class="btn secondary" id="nd">Started a new drum (100%)</button>`;
    const save = async (percent, isNew) => {
      const { error } = await sb.from('shop_level_readings').insert({ item_id: i.item_id, percent, new_container: isNew });
      if (error) return toast('Error: ' + error.message);
      toast('Saved'); history.back();
    };
    document.getElementById('f').onsubmit = (e) => { e.preventDefault(); const v = Number(pc.value); if (v < 0 || v > 100) return toast('0 to 100'); save(v, false); };
    document.getElementById('nd').onclick = () => save(100, true);
    return;
  }
  const word = i.code === 'DISTILLED' ? 'jug' : 'bottle';
  $view.innerHTML = `<div class="stat"><div class="n">${i.in_stock_qty}</div><div class="l">${word}s on hand · keep ${i.target_qty}</div></div>
    ${i.in_stock_qty < i.target_qty ? `<div class="banner amber" style="margin-top:10px">Buy ${plural(i.target_qty - i.in_stock_qty, word)}</div>` : ''}
    <div class="grid2"><a class="btn" href="#/shop-move/${i.item_id}/sup_buy">Bought some</a>${i.in_stock_qty > 0 ? `<a class="btn secondary" href="#/shop-move/${i.item_id}/sup_use">Used / opened</a>` : ''}</div>
    <a class="btn secondary" href="#/shop-move/${i.item_id}/fix">Fix count</a>`;
}

// ---------- History ----------
async function viewShopHistory() {
  setTitle('Equipment history', true);
  if (!S.shop) await loadShop();
  const [moves, levels, tops] = await Promise.all([
    sb.from('shop_moves').select('*').order('moved_at', { ascending: false }).limit(60),
    sb.from('shop_level_readings').select('*').order('recorded_at', { ascending: false }).limit(20),
    sb.from('hazer_topoffs').select('*').order('done_at', { ascending: false }).limit(20)]);
  const where = (l) => l ? LOC_LABEL[l].toLowerCase() : null;
  const ev = [
    ...(moves.data || []).map((m) => { const i = shopById(m.item_id); return { at: m.moved_at,
      t: `${m.qty} × ${i ? i.name : 'item'}`, s: [m.is_correction ? 'count fix: ' : '', m.from_loc && m.to_loc ? `${where(m.from_loc)} → ${where(m.to_loc)}` : m.to_loc ? `added to ${where(m.to_loc)}` : `removed from ${where(m.from_loc)}`,
        m.est_ready_on ? ` · ready ~${fmtDate(m.est_ready_on)}` : '', m.note ? ` · ${m.note}` : ''].join('') }; }),
    ...(levels.data || []).map((r) => ({ at: r.recorded_at, t: `Haze drum ${num(r.percent)}%`, s: r.new_container ? 'new drum' : (r.note || '') })),
    ...(tops.data || []).map((r) => ({ at: r.done_at, t: `${unitById(r.unit_id)?.name || 'Hazer'} topped off`, s: '' }))
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  $view.innerHTML = ev.length ? `<div class="card">${ev.map((e) => `<div class="row"><div class="grow"><div class="t">${esc(e.t)}</div><div class="s">${fmtDate(e.at)}${e.s ? ' · ' + esc(e.s) : ''}</div></div></div>`).join('')}</div>` : '<p class="muted">Nothing yet.</p>';
}
