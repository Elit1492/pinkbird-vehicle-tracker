/* Pink Bird Fleet — vehicle, trailer and machine maintenance.
   Plain JavaScript, no build step. Data lives in Supabase (row level security: team members only). */
'use strict';

const cfg = window.APP_CONFIG;
const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
});

const $view = document.getElementById('view');
const $title = document.getElementById('title');
const $back = document.getElementById('back');
const $tabs = document.getElementById('tabs');

const S = { user: null, me: null, units: [], status: [], openTrips: [], idle: [], checklist: [], trailers: [], hooks: [], loadedAt: 0 };

// ---------- helpers ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => (v === null || v === undefined || v === '') ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d === 0 ? 1 : d });
const fmtDate = (d) => d ? new Date(String(d).length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const unitById = (id) => S.units.find((u) => u.id === id);
const isTruck = (u) => u && u.checklist_group === 'truck';
const isTrailer = (u) => u && u.category === 'trailer';
const isLift = (u) => u && u.checklist_group === 'lift';
const STATUS_LABEL = { overdue: 'Overdue', due_soon: 'Due soon', ok: 'OK', unknown: 'Unknown', record: 'Record' };
const RANK = { overdue: 0, due_soon: 1, unknown: 2, ok: 3, record: 4 };

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2600);
}
function setTitle(text, showBack) { $title.textContent = text; $back.hidden = !showBack; }

// ---------- parking photos ----------
const photoField = (key, label) => `<label for="ph-${key}">${label}</label>
  <label class="photo" for="ph-${key}"><input id="ph-${key}" type="file" accept="image/*" capture="environment" hidden>
  <img id="pv-${key}" hidden alt=""><span id="pt-${key}">📷 Tap to take a photo</span></label>`;
function wirePhotos() {
  $view.querySelectorAll('input[type=file][id^="ph-"]').forEach((inp) => inp.onchange = () => {
    const key = inp.id.slice(3), f = inp.files[0], img = document.getElementById('pv-' + key);
    if (!f) return;
    img.src = URL.createObjectURL(f); img.hidden = false;
    document.getElementById('pt-' + key).textContent = 'Retake photo';
  });
}
const damageField = (key, name) => `<label for="dm-${key}">Any damage to ${esc(name)}? <span class="muted small">(optional)</span></label>
  <textarea id="dm-${key}" placeholder="e.g. new dent on rear bumper, cracked tail light"></textarea>
  ${photoField('dmg' + key, 'Damage photo <span class="muted small">(optional)</span>')}`;
const damageText = (key) => (document.getElementById('dm-' + key)?.value || '').trim();
// Records damage: shows in the unit's history as a problem, with an optional close-up photo
async function saveDamage(key, unitId, extra = {}) {
  const txt = damageText(key), f = photoFile('dmg' + key);
  if (!txt && !f) return null;
  const note = txt || 'Damage photo taken';
  if (f) { const perr = await savePhoto(f, unitId, { ...extra, note: 'DAMAGE: ' + note }); if (perr) return perr; }
  const r = await sb.from('checklist_runs').insert({ unit_id: unitId, trip_id: extra.trip_id || null, results: [{ item: 'Damage', ok: false, note }], failed_count: 1 });
  return r.error ? r.error.message : null;
}
const photoFile = (key) => document.getElementById('ph-' + key)?.files[0] || null;
async function shrinkPhoto(file) {  // ~1600px JPEG keeps uploads quick on cell data
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.8)) || file;
  } catch (e) { return file; }
}
// Uploads the photo and records it; returns an error message or null
async function savePhoto(file, unitId, extra = {}) {
  const blob = await shrinkPhoto(file);
  const path = `${unitId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
  const up = await sb.storage.from('return-photos').upload(path, blob, { contentType: blob.type || 'image/jpeg' });
  if (up.error) return up.error.message;
  const r = await sb.from('return_photos').insert({ unit_id: unitId, path, ...extra });
  return r.error ? r.error.message : null;
}
async function showLastPhoto(unitId) {
  const box = document.getElementById('lastphoto'); if (!box) return;
  const { data } = await sb.from('return_photos').select('path,taken_at,note').eq('unit_id', unitId).or('note.is.null,and(note.not.like.DAMAGE:*,note.not.like.CHECK-OUT*)').order('taken_at', { ascending: false }).limit(1);
  if (!data || !data.length) return;
  const { data: url } = await sb.storage.from('return-photos').createSignedUrl(data[0].path, 3600);
  if (!url) return;
  box.innerHTML = `<h2>Where it's parked</h2><a href="${url.signedUrl}" target="_blank" rel="noopener"><img class="parked" src="${url.signedUrl}" alt="Last parking photo"></a>
    <p class="small muted">Photo from ${fmtDate(data[0].taken_at)}${data[0].note ? ' · ' + esc(data[0].note) : ''}</p>`;
}
$back.onclick = () => history.length > 1 ? history.back() : (location.hash = '#/home');

function dueText(s) {
  const bits = [];
  if (s.due_miles != null) bits.push(num(s.due_miles) + ' mi');
  if (s.due_hours != null) bits.push(num(s.due_hours) + ' h');
  if (s.due_on) bits.push(fmtDate(s.due_on));
  return bits.length ? (s.override_active ? 'Set by hand: due ' : 'Due ') + bits.join(' or ') : 'Last done unknown';
}
function remainingText(s, u) {
  const bits = [];
  if (s.due_miles != null && u && u.current_miles != null) bits.push(num(s.due_miles - u.current_miles) + ' mi left');
  if (s.due_hours != null && u && u.current_hours != null) bits.push(num(s.due_hours - u.current_hours) + ' h left');
  if (s.due_on) { const days = Math.round((new Date(s.due_on + 'T12:00:00') - new Date()) / 86400000); const pl = (n) => n + (n === 1 ? ' day' : ' days'); bits.push(days >= 0 ? pl(days) + ' left' : pl(-days) + ' late'); }
  return bits.join(' · ');
}
function readingText(u) {
  const bits = [];
  if (u.tracks_miles && u.current_miles != null) bits.push(num(u.current_miles) + (isTrailer(u) ? ' trip mi' : ' mi'));
  if (u.tracks_hours && u.current_hours != null) bits.push(num(u.current_hours) + ' h');
  if (!bits.length) bits.push(u.tracks_miles || u.tracks_hours ? 'No reading yet' : 'Tracked by date');
  return bits.join(' · ');
}
function unitWorst(u) {
  let worst = 'ok';
  for (const s of S.status) if (s.unit_id === u.id && RANK[s.status] < RANK[worst]) worst = s.status;
  return worst;
}
function openTripFor(unitId) {
  const h = S.hooks.find((x) => x.trailer_id === unitId);
  return S.openTrips.find((t) => t.vehicle_id === unitId || (h && t.id === h.trip_id));
}
const trailerState = (id) => S.trailers.find((t) => t.trailer_id === id) || { state: 'shop' };
const hooksOnTrip = (tripId) => S.hooks.filter((h) => h.trip_id === tripId);
// Trailers that can be hooked up: at the shop, or left somewhere
const availableTrailers = () => S.units.filter((u) => isTrailer(u) && trailerState(u.id).state !== 'hooked');
const trailerOption = (u) => { const st = trailerState(u.id); return `<option value="${u.id}">${esc(u.name)}${st.state === 'dropped' ? ' — left at ' + esc(st.off_location) : ''}</option>`; };

// ---------- data ----------
async function loadAll() {
  const [units, status, trips, idle, checklist, trailers, hooks] = await Promise.all([
    sb.from('units').select('*').eq('active', true).order('sort_order'),
    sb.from('service_status').select('*'),
    sb.from('trips').select('*').is('in_at', null).order('out_at', { ascending: false }),
    sb.from('idle_units').select('*'),
    sb.from('checklist_items').select('*').eq('active', true).order('sort_order'),
    sb.from('trailer_status').select('*'),
    sb.from('trailer_hookups').select('*').is('off_at', null)
  ]);
  for (const r of [units, status, trips, idle, checklist, trailers, hooks]) if (r.error) throw r.error;
  S.units = units.data;
  // items with no interval (brake pads, rotors…) are repair records only: never due, never 'unknown'
  S.status = status.data.map((r) => r.interval_miles == null && r.interval_hours == null && r.interval_days == null && !r.override_active ? { ...r, status: 'record' } : r); S.openTrips = trips.data; S.idle = idle.data; S.checklist = checklist.data; S.trailers = trailers.data; S.hooks = hooks.data;
  S.loadedAt = Date.now();
  document.getElementById('sync').textContent = '';
}

// ---------- auth ----------
async function boot() {
  const { data } = await sb.auth.getSession();
  S.user = data.session?.user || null;
  sb.auth.onAuthStateChange((_e, session) => {
    const was = !!S.user; S.user = session?.user || null;
    if (was !== !!S.user) route();
  });
  window.addEventListener('hashchange', route);
  route();
}

function viewLogin() {
  $tabs.hidden = true; setTitle('Pink Bird Fleet', false);
  $view.innerHTML = `
    <div class="card" style="padding:16px">
      <p style="margin-top:0">Sign in to track vehicles, trailers and machines.</p>
      <form id="f">
        <label for="em">Email</label><input id="em" type="email" autocomplete="username" required>
        <label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
        <button class="btn" type="submit">Sign in</button>
      </form>
      <p id="err" class="small" style="color:var(--red)"></p>
    </div>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: em.value.trim().toLowerCase(), password: pw.value });
    btn.disabled = false;
    if (error) document.getElementById('err').textContent = 'Could not sign in: ' + error.message;
  };
}

// ---------- router ----------
async function route() {
  if (!S.user) return viewLogin();
  $tabs.hidden = false;
  if (!S.me) {
    const { data, error } = await sb.from('team_members').select('*').eq('user_id', S.user.id).maybeSingle();
    if (error || !data) {
      setTitle('Pink Bird Fleet', false);
      $view.innerHTML = `<div class="banner red">This login isn't on the Pink Bird team list. Ask Erik to add you.</div><button class="btn secondary" id="so">Sign out</button>`;
      document.getElementById('so').onclick = () => sb.auth.signOut();
      return;
    }
    S.me = data;
  }
  const [, page, a, b] = (location.hash || '#/home').split('/');
  const markTab = () => document.querySelectorAll('nav#tabs a').forEach((el) => el.classList.toggle('active', el.dataset.tab === tabFor(page, a)));
  markTab();
  try {
    if (!S.loadedAt || Date.now() - S.loadedAt > 15000 || ['home', 'units', 'vehicles', 'machines', 'out', 'unit', 'trip'].includes(page)) {
      document.getElementById('sync').textContent = 'Updating…';
      await loadAll(); markTab();
    }
    const views = { home: viewHome, units: () => viewUnits('vehicles'), vehicles: () => viewUnits('vehicles'), machines: () => viewUnits('machines'),
      trip: viewTrip, unhook: viewUnhook, hookup: viewHookup, liftout: viewLiftOut, liftin: viewLiftIn, docs: viewDocs, due: viewDue, out: viewOut, unit: viewUnit, checkout: viewCheckout, checkin: viewCheckin,
      use: viewUse, service: viewLogService, history: viewHistory, shop: viewShop, 'shop-move': viewShopMove, 'shop-run': viewShopRun,
      'shop-hazer': viewShopHazer, 'shop-supply': viewShopSupply, 'shop-history': viewShopHistory, more: viewMore, owner: viewOwner,
      'owner-unit': viewOwnerUnit, 'owner-add': viewOwnerAdd, password: viewPassword };
    await (views[page] || viewHome)(a, b);
    window.scrollTo(0, 0);
  } catch (err) {
    console.error(err);
    document.getElementById('sync').textContent = '';
    $view.innerHTML = `<div class="banner red">Couldn't load: ${esc(err.message || err)}</div><button class="btn" onclick="location.reload()">Try again</button>`;
  }
}
function tabFor(page, a) {
  if (['units', 'vehicles'].includes(page)) return 'vehicles';
  if (page === 'machines') return 'machines';
  if (['unit', 'checkout', 'use', 'service', 'history', 'liftout', 'docs', 'due'].includes(page)) { const u = unitById(a); return EQUIPMENT_GROUPS.includes(u?.checklist_group) ? 'shop' : u?.category === 'machine' ? 'machines' : 'vehicles'; }
  if (['out', 'checkin', 'trip', 'unhook', 'hookup', 'liftin'].includes(page)) return 'out';
  if (['more', 'owner', 'owner-unit', 'owner-add', 'password'].includes(page)) return 'more';
  if (page && page.startsWith('shop')) return 'shop';
  return 'home';
}

// ---------- Home: what's due ----------
async function viewHome() {
  setTitle('Due', false);
  try { await loadShop(); } catch (err) { console.error(err); S.shop = null; }
  const due = S.status.filter((s) => s.status === 'overdue' || s.status === 'due_soon')
    .sort((x, y) => RANK[x.status] - RANK[y.status] || (unitById(x.unit_id)?.sort_order ?? 0) - (unitById(y.unit_id)?.sort_order ?? 0));
  const over = due.filter((s) => s.status === 'overdue'), soon = due.filter((s) => s.status === 'due_soon');
  const item = (s) => { const u = unitById(s.unit_id); return `
    <a class="row" href="#/service/${s.unit_id}/${s.service_item_id}">
      <div class="grow"><div class="t">${esc(u?.name)}: ${esc(s.name)}</div><div class="s">${esc(dueText(s))}${remainingText(s, u) ? ' · ' + esc(remainingText(s, u)) : ''}</div></div>
      <span class="pill ${s.status}">${STATUS_LABEL[s.status]}</span></a>`; };
  let html = shopHomeHTML();
  if (!due.length && !S.idle.length) html += `<div class="banner green">All caught up. Nothing due.</div>`;
  if (S.idle.length) html += `<h2>Sitting 30+ days (stale gas)</h2><div class="card">${S.idle.map((i) => `
    <a class="row" href="#/use/${i.unit_id}"><div class="grow"><div class="t">${esc(i.name)}</div>
    <div class="s">Not used for ${i.days_idle} days. Run it 20–30 min under load; if fuel is 3+ months old, replace it.</div></div><span class="chev">›</span></a>`).join('')}</div>`;
  if (over.length) html += `<h2>Overdue (${over.length})</h2><div class="card">${over.map(item).join('')}</div>`;
  if (soon.length) html += `<h2>Due soon (${soon.length})</h2><div class="card">${soon.map(item).join('')}</div>`;
  const dropped = S.trailers.filter((t) => t.state === 'dropped');
  if (dropped.length) html += `<h2>Trailers left at events (${dropped.length})</h2><div class="card">${dropped.map((t) => `
    <a class="row" href="#/unit/${t.trailer_id}"><div class="grow"><div class="t">${esc(t.name)}</div><div class="s">Left at ${esc(t.off_location)} · ${fmtDate(t.off_at)}</div></div><span class="pill due_soon">Pick up</span></a>`).join('')}</div>`;
  if (S.openTrips.length) html += `<h2>Out right now</h2><div class="card">${S.openTrips.map(tripRow).join('')}</div>`;
  html += `<p class="small muted center">Tap an item to log it as done.</p>`;
  $view.innerHTML = html;
}
function tripRow(t) {
  const v = unitById(t.vehicle_id), trs = hooksOnTrip(t.id).map((h) => unitById(h.trailer_id)?.name).filter(Boolean);
  if (isLift(v)) return `<a class="row" href="#/liftin/${t.id}"><div class="grow"><div class="t">${esc(v?.name)}</div>
    <div class="s">At ${esc(t.destination || '?')} · out since ${fmtDate(t.out_at)} at ${num(t.out_hours)} h</div></div><span class="pill out">Open ›</span></a>`;
  return `<a class="row" href="#/trip/${t.id}"><div class="grow"><div class="t">${esc(v?.name)}${trs.length ? ' + ' + esc(trs.join(', ')) : ''}</div>
    <div class="s">Out since ${fmtDate(t.out_at)} at ${num(t.out_miles)} mi</div></div><span class="pill out">Open ›</span></a>`;
}

// ---------- One trip: check in, unhook a trailer, hook up a trailer ----------
function viewTrip(tripId) {
  const t = S.openTrips.find((x) => x.id === tripId); if (!t) { location.hash = '#/out'; return; }
  if (isLift(unitById(t.vehicle_id))) return viewLiftIn(tripId);
  const v = unitById(t.vehicle_id); setTitle(v?.name || 'Trip', true);
  const hs = hooksOnTrip(t.id);
  $view.innerHTML = `<p class="muted" style="margin-top:0">Out since ${fmtDate(t.out_at)} at <b>${num(t.out_miles)} mi</b>.</p>
    <a class="btn" href="#/checkin/${t.id}">Check in (back at the shop)</a>
    <h2>Trailer</h2>
    ${hs.length ? `<div class="card">${hs.map((h) => `<div class="row"><div class="grow"><div class="t">${esc(unitById(h.trailer_id)?.name)}</div><div class="s">Hooked at ${num(h.on_miles)} mi</div></div></div>`).join('')}</div>
      ${hs.map((h) => `<a class="btn secondary" href="#/unhook/${h.id}">Unhook ${esc(unitById(h.trailer_id)?.name)} here (leave it)</a>`).join('')}`
      : '<p class="muted small">No trailer hooked up.</p>'}
    <a class="btn secondary" href="#/hookup/${t.id}">Hook up a trailer</a>`;
}

// Leave a trailer somewhere (an event); the truck keeps going
function viewUnhook(hookId) {
  const h = S.hooks.find((x) => x.id === hookId); if (!h) { location.hash = '#/out'; return; }
  const tr = unitById(h.trailer_id), t = S.openTrips.find((x) => x.id === h.trip_id), v = unitById(t?.vehicle_id);
  setTitle('Unhook ' + (tr?.name || ''), true);
  $view.innerHTML = `<form id="f"><p class="muted" style="margin-top:0">Leaving <b>${esc(tr?.name)}</b>. ${esc(v?.name)} stays checked out.</p>
    <label for="loc">Where is it being left?</label><input id="loc" required placeholder="e.g. Smith wedding, Boulder">
    <label for="mi">${esc(v?.name)} odometer now <span class="muted small">(hooked at ${num(h.on_miles)})</span></label>
    <input id="mi" type="number" inputmode="decimal" step="0.1" required min="${h.on_miles}">
    <button class="btn" type="submit">Unhook and leave it</button></form>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const mi = Number(document.getElementById('mi').value);
    if (mi < Number(h.on_miles)) return toast('Odometer must be at least ' + num(h.on_miles));
    e.target.querySelector('button').disabled = true;
    const { error } = await sb.from('trailer_hookups').update({ off_at: new Date().toISOString(), off_miles: mi, off_location: document.getElementById('loc').value.trim() }).eq('id', h.id);
    if (error) { e.target.querySelector('button').disabled = false; return toast('Error: ' + error.message); }
    toast(`${tr?.name} left. ${num(mi - h.on_miles)} towed miles added.`); location.hash = '#/home';
  };
}

// Hook up a trailer (at the shop or left somewhere) to a truck that's already out
function viewHookup(tripId) {
  const t = S.openTrips.find((x) => x.id === tripId); if (!t) { location.hash = '#/out'; return; }
  const v = unitById(t.vehicle_id); setTitle('Hook up to ' + (v?.name || ''), true);
  const list = availableTrailers();
  if (!list.length) { $view.innerHTML = '<div class="banner amber">Every trailer is already hooked to a truck.</div>'; return; }
  $view.innerHTML = `<form id="f">
    <label for="tr">Which trailer?</label><select id="tr" required><option value="">Pick a trailer…</option>${list.map(trailerOption).join('')}</select>
    <label for="mi">${esc(v?.name)} odometer now <span class="muted small">(last: ${num(v?.current_miles)})</span></label>
    <input id="mi" type="number" inputmode="decimal" step="0.1" required>
    <div id="trcl"></div>
    <button class="btn" type="submit">Hook up</button></form>`;
  const sel = document.getElementById('tr');
  sel.onchange = () => { const u = unitById(sel.value); document.getElementById('trcl').innerHTML = u ? checklistHTML(u, 't') : ''; wireChecklists(); };
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const tr = unitById(sel.value); if (!tr) return toast('Pick a trailer');
    const mi = Number(document.getElementById('mi').value);
    const c = readChecklist('t'); if (c.missing) return toast(`Answer all checklist items (${c.missing} left)`);
    e.target.querySelector('button').disabled = true;
    const { error } = await sb.from('trailer_hookups').insert({ trip_id: t.id, trailer_id: tr.id, on_miles: mi });
    if (error) { e.target.querySelector('button').disabled = false; return toast('Error: ' + error.message); }
    if (c.results.length) await sb.from('checklist_runs').insert({ unit_id: tr.id, trip_id: t.id, results: c.results, failed_count: c.failed });
    toast(`${tr.name} hooked to ${v?.name}`); location.hash = '#/home';
  };
}

// ---------- Units ----------
const MACHINE_GROUPS = [['Generators', 'generator'], ['Lifts', 'lift']];
const EQUIPMENT_GROUPS = ['hazer'];  // shown on the Equipment (shop) tab, not Machines
function viewUnits(kind) {
  const machines = kind === 'machines';
  setTitle(machines ? 'Machines' : 'Vehicles', false);
  const known = MACHINE_GROUPS.map((g) => g[1]);
  const groups = machines
    ? [...MACHINE_GROUPS.map(([label, g]) => [label, (u) => u.category === 'machine' && u.checklist_group === g]),
       ['Other machines', (u) => u.category === 'machine' && !known.includes(u.checklist_group) && !EQUIPMENT_GROUPS.includes(u.checklist_group)]]
    : [['Vehicles', (u) => u.category === 'vehicle'], ['Trailers', (u) => u.category === 'trailer']];
  $view.innerHTML = groups.map(([label, f]) => {
    const list = S.units.filter(f); if (!list.length) return '';
    return `<h2>${label}</h2><div class="card">${list.map((u) => { const w = unitWorst(u); const t = openTripFor(u.id); const dr = isTrailer(u) && trailerState(u.id).state === 'dropped'; return `
      <a class="row" href="#/unit/${u.id}"><div class="grow"><div class="t">${esc(u.name)}</div><div class="s">${esc(readingText(u))}${dr ? ' · left at ' + esc(trailerState(u.id).off_location) : ''}</div></div>
      ${t ? '<span class="pill out">Out</span>' : ''}${dr ? '<span class="pill due_soon">Left out</span>' : ''}<span class="pill ${w}">${STATUS_LABEL[w]}</span></a>`; }).join('')}</div>`;
  }).join('');
}

function viewUnit(id) {
  const u = unitById(id); if (!u) { location.hash = '#/units'; return; }
  setTitle(u.name, true);
  const trip = openTripFor(u.id);
  const items = S.status.filter((s) => s.unit_id === u.id).sort((x, y) => RANK[x.status] - RANK[y.status] || x.name.localeCompare(y.name));
  const rec = items.filter((s) => s.status === 'record').sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const svc = items.filter((s) => s.kind !== 'check' && s.status !== 'record'), chk = items.filter((s) => s.kind === 'check' && s.status !== 'record');
  let actions = '';
  if (isTruck(u)) actions = trip && trip.vehicle_id === u.id
    ? `<a class="btn" href="#/checkin/${trip.id}">Check in (back at the shop)</a>`
    : `<a class="btn" href="#/checkout/${u.id}">Check out (going out)</a>`;
  else if (isTrailer(u)) {
    const st = trailerState(u.id);
    if (st.state === 'hooked') actions = `<div class="banner amber">Hooked to ${esc(unitById(st.vehicle_id)?.name)}. Towed miles are added when it's unhooked or the truck checks in.</div>`;
    else if (st.state === 'dropped') actions = `<div class="banner amber">Left at ${esc(st.off_location)} since ${fmtDate(st.off_at)}.</div>
      <a class="btn" href="#/checkout/${u.id}">Pick it up with a truck</a>
      <p class="small muted">If the truck is already out, open its trip on the Out tab and tap "Hook up a trailer".</p>
      <button class="btn secondary" id="back-shop">It's back at the shop</button>
      <form id="bs-form" hidden>${photoField('bs', 'Photo of where it\'s parked (required)')}${damageField('bs', u.name)}<button class="btn" type="submit">Mark back at the shop</button></form>`;
    else actions = `<a class="btn" href="#/checkout/${u.id}">Check out (going out)</a><p class="small muted">You'll pick the truck pulling it. Towed miles are added when the truck checks in.</p>`;
  }
  else if (isLift(u)) actions = trip
    ? `<div class="banner amber">Out at ${esc(trip.destination || '?')} since ${fmtDate(trip.out_at)}.</div><a class="btn" href="#/liftin/${trip.id}">Check in (back at the shop)</a>`
    : `<a class="btn" href="#/liftout/${u.id}">Check out (going out)</a><a class="btn secondary" href="#/use/${u.id}">Just log hours</a>`;
  else actions = `<a class="btn" href="#/use/${u.id}">${u.tracks_hours ? 'Prep / log hours' : 'Run checklist'}</a>`;
  const row = (s) => `<a class="row" href="#/service/${u.id}/${s.service_item_id}"><div class="grow"><div class="t">${esc(s.name)}</div>
    <div class="s">${esc(dueText(s))}${remainingText(s, u) ? ' · ' + esc(remainingText(s, u)) : ''}</div></div><span class="pill ${s.status}">${STATUS_LABEL[s.status]}</span></a>`;
  $view.innerHTML = `
    <div class="grid2">
      ${u.tracks_miles ? `<div class="stat"><div class="n">${num(u.current_miles)}</div><div class="l">${isTrailer(u) ? 'trip miles' : 'miles'}</div></div>` : ''}
      ${u.tracks_hours ? `<div class="stat"><div class="n">${num(u.current_hours)}</div><div class="l">hours</div></div>` : ''}
    </div>
    <p class="small muted">${esc([u.year, u.make, u.model].filter(Boolean).join(' '))}${u.fuel ? ' · ' + esc(u.fuel) : ''}${u.reading_updated_at ? ' · reading updated ' + fmtDate(u.reading_updated_at) : ''}</p>
    ${u.notes ? `<p class="small">${esc(u.notes)}</p>` : ''}
    ${actions}
    <div id="lastphoto"></div>
    <div class="btns"><a class="btn secondary" href="#/service/${u.id}">Log service</a><a class="btn secondary" href="#/history/${u.id}">History</a></div>
    ${items.length ? `<a class="btn secondary" href="#/due/${u.id}">Change when something is due</a>` : ''}
    ${svc.length ? `<h2>Service schedule</h2><div class="card">${svc.map(row).join('')}</div>` : ''}
    ${chk.length ? `<h2>Regular checks</h2><div class="card">${chk.map(row).join('')}</div>` : ''}
    ${rec.length ? `<h2>Replacement records</h2><div class="card">${rec.map((s) => `<a class="row" href="#/service/${u.id}/${s.service_item_id}"><div class="grow"><div class="t">${esc(s.name)}</div>
      <div class="s">${s.last_done_on ? 'Last done ' + fmtDate(s.last_done_on) + (s.last_done_miles != null ? ' at ' + num(s.last_done_miles) + ' mi' : '') : 'Not logged yet · tap to log'}</div></div><span class="chev">›</span></a>`).join('')}</div>` : ''}
    <div id="records"></div>`;
  showLastPhoto(u.id); showRecords(u.id);
  const bs = document.getElementById('back-shop');
  if (bs) {
    wirePhotos();
    bs.onclick = () => { bs.hidden = true; document.getElementById('bs-form').hidden = false; };
    document.getElementById('bs-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = photoFile('bs'); if (!f) return toast('Take a photo of where it\'s parked');
      const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Saving…';
      const hid = trailerState(u.id).hookup_id;
      const perr = await savePhoto(f, u.id, { hookup_id: hid });
      if (perr) { btn.disabled = false; btn.textContent = 'Mark back at the shop'; return toast('Photo error: ' + perr); }
      const derr = await saveDamage('bs', u.id, { hookup_id: hid });
      if (derr) { btn.disabled = false; btn.textContent = 'Mark back at the shop'; return toast('Damage note error: ' + derr); }
      const { error } = await sb.from('trailer_hookups').update({ returned_at: new Date().toISOString() }).eq('id', hid);
      if (error) { btn.disabled = false; return toast('Error: ' + error.message); }
      toast('Marked back at the shop'); S.loadedAt = 0; route();
    };
  }
}
// ---------- service records: photos + documents (copied to Google Drive by a script) ----------
const FILE_ACCEPT = 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.txt,.heic';
const filesField = (label) => `<label for="sf">${label} <span class="muted small">(optional)</span></label>
  <label class="photo" for="sf"><input id="sf" type="file" accept="${FILE_ACCEPT}" multiple hidden><span>📎 Add photos or documents</span></label>
  <div id="sf-list" class="small muted"></div>`;
const pickedFiles = [];
function wireFiles() {
  pickedFiles.length = 0;
  const inp = document.getElementById('sf'), list = document.getElementById('sf-list');
  const draw = () => { list.innerHTML = pickedFiles.map((f, i) => `<div class="row" style="padding:6px 0"><div class="grow">${f.type.startsWith('image/') ? '📷' : '📄'} ${esc(f.name)}</div><button type="button" class="link" data-i="${i}" style="border:0;background:none;color:var(--red);font:inherit">Remove</button></div>`).join('');
    list.querySelectorAll('button[data-i]').forEach((b) => b.onclick = () => { pickedFiles.splice(Number(b.dataset.i), 1); draw(); }); };
  inp.onchange = () => { for (const f of inp.files) pickedFiles.push(f); inp.value = ''; draw(); };
}
// Uploads one record file; returns an error message or null
async function saveServiceFile(file, unitId, logId, title, docType) {
  const isImg = file.type.startsWith('image/') && !/heic|heif/i.test(file.type);
  const blob = isImg ? await shrinkPhoto(file) : file;
  let name = file.name || 'file';
  if (isImg && blob !== file) name = name.replace(/\.[^.]+$/, '') + '.jpg';
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);
  const path = `${unitId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`;
  const up = await sb.storage.from('service-files').upload(path, blob, { contentType: blob.type || file.type || 'application/octet-stream' });
  if (up.error) return `${name}: ${up.error.message}`;
  const r = await sb.from('service_files').insert({ unit_id: unitId, service_log_id: logId || null, title: title || null, doc_type: docType || null, file_name: name, mime: blob.type || file.type || null, size_bytes: blob.size, path });
  return r.error ? `${name}: ${r.error.message}` : null;
}
async function uploadPicked(unitId, logId, title, btn, docType) {
  const errs = [];
  for (let i = 0; i < pickedFiles.length; i++) {
    if (btn) btn.textContent = `Uploading ${i + 1} of ${pickedFiles.length}…`;
    const e = await saveServiceFile(pickedFiles[i], unitId, logId, title, docType); if (e) errs.push(e);
  }
  return errs;
}
async function signedFiles(rows) {
  if (!rows.length) return [];
  const { data } = await sb.storage.from('service-files').createSignedUrls(rows.map((r) => r.path), 3600);
  return rows.map((r, i) => ({ ...r, url: data?.[i]?.signedUrl }));
}
const fileIcon = (f) => (f.mime || '').startsWith('image/') ? '📷' : '📄';
const PAPER_TYPES = ['Title', 'Registration', 'Insurance card', 'Manual', 'Other'];
async function showRecords(unitId) {
  const box = document.getElementById('records'); if (!box) return;
  const { data } = await sb.from('service_files').select('*, service_logs(performed_on, description, service_items(name))').eq('unit_id', unitId).order('uploaded_at', { ascending: false }).limit(60);
  const rows = await signedFiles(data || []);
  const papers = rows.filter((f) => !f.service_log_id).sort((a, b) => PAPER_TYPES.indexOf(a.doc_type) - PAPER_TYPES.indexOf(b.doc_type));
  const recs = rows.filter((f) => f.service_log_id);
  const line = (f, sub) => `<a class="row" href="${esc(f.url || '#')}" target="_blank" rel="noopener">
      <div class="grow"><div class="t">${fileIcon(f)} ${esc(f.title || f.file_name)}</div><div class="s">${sub}</div></div><span class="chev">›</span></a>`;
  box.innerHTML = `<h2>Papers</h2><div class="card">${papers.map((f) => line(f, `Added ${fmtDate(f.uploaded_at)}`)).join('') || '<div class="row muted">No title, registration or insurance card yet.</div>'}</div>
    <a class="btn secondary" href="#/docs/${unitId}">Add a paper (title, registration, insurance…)</a>
    <h2>Service records</h2><div class="card">${recs.map((f) => line(f, `${fmtDate(f.service_logs?.performed_on || f.uploaded_at)} · ${esc(f.service_logs?.service_items?.name || f.service_logs?.description || 'Service')}`)).join('') || '<div class="row muted">No service photos or receipts yet. Add them when you log a service.</div>'}</div>`;
}
function viewDocs(unitId) {
  const u = unitById(unitId); if (!u) return viewUnits();
  setTitle('Add a paper', true);
  $view.innerHTML = `<form id="f"><p class="muted" style="margin-top:0"><b>${esc(u.name)}</b></p>
    <label for="ty">What is it?</label><select id="ty" required><option value="">Pick one…</option>${PAPER_TYPES.map((t) => `<option>${t}</option>`).join('')}</select>
    <label for="ti">Details <span class="muted small">(optional)</span></label><input id="ti" placeholder="e.g. 2027, Progressive, Genie manual">
    ${filesField('Files').replace(' <span class="muted small">(optional)</span>', '')}
    <button class="btn" type="submit">Save</button></form>`;
  wireFiles();
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    if (!pickedFiles.length) return toast('Add at least one photo or document');
    const ty = document.getElementById('ty').value; if (!ty) return toast('Pick what it is');
    const det = document.getElementById('ti').value.trim();
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    const errs = await uploadPicked(u.id, null, det ? `${ty} - ${det}` : ty, btn, ty);
    if (errs.length) { btn.disabled = false; btn.textContent = 'Save'; return toast('Upload failed: ' + errs.join('; ')); }
    toast('Saved'); location.hash = '#/unit/' + u.id;
  };
}

// ---------- checklist component ----------
function checklistFor(u) {
  return S.checklist.filter((c) => c.checklist_group === u.checklist_group && (!c.only_unit_codes || c.only_unit_codes.includes(u.code)));
}
function checklistHTML(u, key) {
  const items = checklistFor(u);
  if (!items.length) return '';
  return `<h2>${esc(u.name)} checklist</h2><div class="card" data-cl="${key}">${items.map((c, i) => `
    <div class="check" data-i="${i}" data-text="${esc(c.text)}"><div class="txt">${esc(c.text)}<input class="note" placeholder="What's wrong?" hidden></div>
    <div class="seg"><button type="button" data-v="ok">OK</button><button type="button" data-v="bad">✗</button></div></div>`).join('')}</div>`;
}
function wireChecklists() {
  $view.querySelectorAll('.check .seg button').forEach((b) => b.onclick = () => {
    const row = b.closest('.check'); row.dataset.v = b.dataset.v;
    row.querySelectorAll('.seg button').forEach((x) => x.className = x === b ? (b.dataset.v === 'ok' ? 'on-ok' : 'on-bad') : '');
    row.querySelector('.note').hidden = b.dataset.v !== 'bad';
  });
}
function readChecklist(key) {
  const card = $view.querySelector(`[data-cl="${key}"]`); if (!card) return { results: [], missing: 0, failed: 0 };
  const rows = [...card.querySelectorAll('.check')];
  const results = rows.map((r) => ({ item: r.dataset.text, ok: r.dataset.v === 'ok', answered: !!r.dataset.v, note: r.querySelector('.note').value.trim() || null }));
  return { results: results.map(({ answered, ...x }) => x), missing: results.filter((r) => !r.answered).length, failed: results.filter((r) => r.answered && !r.ok).length };
}

// ---------- Check out a truck (with optional trailer) ----------
function viewCheckout(id) {
  const picked = unitById(id); if (!picked) return viewUnits();
  // Started from a trailer: pick which truck is pulling it. Started from a truck: optionally pick a trailer.
  const fromTrailer = isTrailer(picked);
  const busyV = new Set(S.openTrips.map((t) => t.vehicle_id));
  const trailers = availableTrailers();
  const busyT = new Set(S.units.filter((x) => isTrailer(x) && trailerState(x.id).state === 'hooked').map((x) => x.id));
  const trucks = S.units.filter((x) => isTruck(x) && !busyV.has(x.id));
  setTitle('Check out ' + picked.name, true);
  if (fromTrailer && busyT.has(picked.id)) { $view.innerHTML = '<div class="banner amber">This trailer is already out. Check in its truck first.</div>'; return; }
  if (fromTrailer && !trucks.length) { $view.innerHTML = '<div class="banner amber">Every truck is already checked out.</div>'; return; }
  $view.innerHTML = `<form id="f">
    ${fromTrailer ? `<label for="vh">Which truck is pulling it?</label>
      <select id="vh" required><option value="">Pick a truck…</option>${trucks.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select>` : ''}
    <div id="readings"></div>
    ${fromTrailer ? '' : `<label for="tr">Pulling a trailer?</label>
      <select id="tr"><option value="">No trailer</option>${trailers.map(trailerOption).join('')}</select>`}
    <div id="vcl"></div><div id="trcl"></div>
    <label for="nt">Notes (optional)</label><textarea id="nt"></textarea>
    <button class="btn" type="submit">Check out</button></form>`;
  const vehicle = () => fromTrailer ? unitById(document.getElementById('vh').value) : picked;
  const trailer = () => fromTrailer ? picked : unitById(document.getElementById('tr').value);
  const drawVehicle = () => {
    const u = vehicle();
    document.getElementById('readings').innerHTML = u ? `
      <label for="mi">${esc(u.name)} odometer miles now <span class="muted small">(last: ${num(u.current_miles)})</span></label>
      <input id="mi" type="number" inputmode="decimal" step="0.1" required>
      ${u.tracks_hours ? `<label for="hr">Engine hours now <span class="muted small">(last: ${num(u.current_hours)})</span></label><input id="hr" type="number" inputmode="decimal" step="0.1" required>` : ''}` : '';
    document.getElementById('vcl').innerHTML = u ? checklistHTML(u, 'v') : ''; wireChecklists();
  };
  const drawTrailer = () => { const t = trailer(); document.getElementById('trcl').innerHTML = t ? checklistHTML(t, 't') : ''; wireChecklists(); };
  if (fromTrailer) document.getElementById('vh').onchange = drawVehicle; else document.getElementById('tr').onchange = drawTrailer;
  drawVehicle(); drawTrailer();
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const u = vehicle(); if (!u) return toast('Pick the truck that is pulling it');
    const miles = Number(document.getElementById('mi').value);
    const hrsEl = document.getElementById('hr'); const hours = hrsEl ? Number(hrsEl.value) : null;
    if (u.current_miles != null && miles < Number(u.current_miles) && !confirmLower('miles', miles, u.current_miles)) return;
    if (hrsEl && u.current_hours != null && hours < Number(u.current_hours) && !confirmLower('hours', hours, u.current_hours)) return;
    const cv = readChecklist('v'), ct = readChecklist('t');
    if (cv.missing + ct.missing) { toast(`Answer all checklist items (${cv.missing + ct.missing} left)`); return; }
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    const trailerId = trailer()?.id || null;
    const { data: trip, error } = await sb.from('trips').insert({ vehicle_id: u.id, out_miles: miles, out_hours: hours,
      note: document.getElementById('nt').value.trim() || null }).select().single();
    if (error) { btn.disabled = false; return toast('Error: ' + error.message); }
    if (trailerId) {
      const hk = await sb.from('trailer_hookups').insert({ trip_id: trip.id, trailer_id: trailerId, on_miles: miles });
      if (hk.error) toast('Checked out, but trailer not attached: ' + hk.error.message);
    }
    const runs = [{ unit_id: u.id, trip_id: trip.id, results: cv.results, failed_count: cv.failed }];
    if (trailerId) runs.push({ unit_id: trailerId, trip_id: trip.id, results: ct.results, failed_count: ct.failed });
    const r2 = await sb.from('checklist_runs').insert(runs.filter((r) => r.results.length));
    if (r2.error) toast('Checked out, but checklist not saved: ' + r2.error.message);
    else toast(cv.failed + ct.failed ? `Checked out. ${cv.failed + ct.failed} problem(s) noted.` : 'Checked out');
    location.hash = '#/home';
  };
}
function confirmLower(what, v, last) { return window.confirm(`That's lower than the last reading (${num(last)} ${what}). Save anyway?`); }

// ---------- Check in ----------
function viewCheckin(tripId) {
  const t = S.openTrips.find((x) => x.id === tripId); if (!t) { location.hash = '#/out'; return; }
  if (isLift(unitById(t.vehicle_id))) return viewLiftIn(tripId);
  const u = unitById(t.vehicle_id), hs = hooksOnTrip(t.id);
  setTitle('Check in ' + (u?.name || ''), true);
  const names = hs.map((h) => unitById(h.trailer_id)?.name).filter(Boolean);
  $view.innerHTML = `<form id="f">
    <p class="muted">Went out ${fmtDate(t.out_at)} at <b>${num(t.out_miles)} mi</b>${names.length ? ` pulling <b>${esc(names.join(', '))}</b>` : ''}.</p>
    <label for="mi">Odometer miles now</label><input id="mi" type="number" inputmode="decimal" step="0.1" required min="${t.out_miles}">
    ${u?.tracks_hours ? `<label for="hr">Engine hours now</label><input id="hr" type="number" inputmode="decimal" step="0.1" required>` : ''}
    <p id="trip" class="small muted"></p>
    ${photoField('v', `Photo of ${esc(u?.name)} where it's parked (required)`)}
    ${damageField('v', u?.name)}
    ${hs.map((h) => { const tr = unitById(h.trailer_id); return `
      <label>Did ${esc(tr?.name)} come back with you?</label>
      <div class="seg hk" data-h="${h.id}" style="width:100%"><button type="button" data-v="yes" style="flex:1">Yes, it's back</button><button type="button" data-v="no" style="flex:1">No, I left it</button></div>
      <div id="back-${h.id}" hidden>${photoField(h.id, `Photo of ${esc(tr?.name)} where it's parked (required)`)}${damageField(h.id, tr?.name)}</div>
      <div id="left-${h.id}" hidden>
        <label for="loc-${h.id}">Where was it left?</label><input id="loc-${h.id}" placeholder="e.g. Smith wedding, Boulder">
        <label for="omi-${h.id}">Odometer when you unhooked it <span class="muted small">(hooked at ${num(h.on_miles)})</span></label>
        <input id="omi-${h.id}" type="number" inputmode="decimal" step="0.1" min="${h.on_miles}"></div>`; }).join('')}
    <label>Any problems on the trip?</label>
    <div class="seg" id="prob" style="width:100%"><button type="button" data-v="no" style="flex:1">No problems</button><button type="button" data-v="yes" style="flex:1">Yes, problems</button></div>
    <textarea id="nt" placeholder="What happened?" hidden style="margin-top:10px"></textarea>
    <button class="btn" type="submit">Check in</button></form>`;
  const wireSeg = (seg, after) => seg.querySelectorAll('button').forEach((b) => b.onclick = () => {
    seg.dataset.v = b.dataset.v;
    seg.querySelectorAll('button').forEach((x) => x.className = x === b ? (b.dataset.v === seg.dataset.good ? 'on-ok' : 'on-bad') : '');
    after(b.dataset.v);
  });
  const prob = document.getElementById('prob'); prob.dataset.good = 'no';
  wireSeg(prob, (v) => { document.getElementById('nt').hidden = v !== 'yes'; });
  document.querySelectorAll('.seg.hk').forEach((seg) => { seg.dataset.good = 'yes'; wireSeg(seg, (v) => { document.getElementById('left-' + seg.dataset.h).hidden = v !== 'no'; document.getElementById('back-' + seg.dataset.h).hidden = v !== 'yes'; }); });
  wirePhotos();
  const mi = document.getElementById('mi');
  mi.oninput = () => { const d = Number(mi.value) - Number(t.out_miles); document.getElementById('trip').textContent = mi.value && d >= 0 ? `Trip: ${num(d)} mi` : ''; };
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const miles = Number(mi.value);
    if (miles < Number(t.out_miles)) return toast('Miles must be at least ' + num(t.out_miles));
    const hrsEl = document.getElementById('hr');
    if (!photoFile('v')) return toast(`Take a photo of ${u?.name} where it's parked`);
    const left = [], back = [];
    for (const h of hs) {
      const v = document.querySelector(`.seg.hk[data-h="${h.id}"]`).dataset.v, nm = unitById(h.trailer_id)?.name;
      if (!v) return toast(`Answer: did ${nm} come back with you?`);
      if (v === 'no') {
        const loc = document.getElementById('loc-' + h.id).value.trim(), om = document.getElementById('omi-' + h.id).value;
        if (!loc) return toast(`Where was ${nm} left?`);
        if (om === '' || Number(om) < Number(h.on_miles) || Number(om) > miles) return toast(`Odometer when ${nm} was unhooked: between ${num(h.on_miles)} and ${num(miles)}`);
        left.push({ h, loc, om: Number(om) });
      } else {
        if (!photoFile(h.id)) return toast(`Take a photo of ${nm} where it's parked`);
        back.push(h);
      }
    }
    if (!prob.dataset.v) return toast('Answer: any problems on the trip?');
    const note = prob.dataset.v === 'yes' ? document.getElementById('nt').value.trim() : '';
    if (prob.dataset.v === 'yes' && !note) return toast('Describe the problem');
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Saving photos…';
    const fail = (m) => { btn.disabled = false; btn.textContent = 'Check in'; toast(m); };
    for (const [file, unitId, extra] of [[photoFile('v'), t.vehicle_id, { trip_id: t.id }], ...back.map((h) => [photoFile(h.id), h.trailer_id, { trip_id: t.id, hookup_id: h.id }])]) {
      const perr = await savePhoto(file, unitId, extra); if (perr) return fail('Photo error: ' + perr);
    }
    for (const [key, unitId, extra] of [['v', t.vehicle_id, { trip_id: t.id }], ...back.map((h) => [h.id, h.trailer_id, { trip_id: t.id, hookup_id: h.id }])]) {
      const derr = await saveDamage(key, unitId, extra); if (derr) return fail('Damage note error: ' + derr);
    }
    // trailers left behind first; the check-in closes the rest at the trip's end miles
    for (const l of left) {
      const r = await sb.from('trailer_hookups').update({ off_at: new Date().toISOString(), off_miles: l.om, off_location: l.loc }).eq('id', l.h.id);
      if (r.error) return fail('Error: ' + r.error.message);
    }
    const { error } = await sb.from('trips').update({ in_at: new Date().toISOString(), in_miles: miles, in_hours: hrsEl ? Number(hrsEl.value) : null,
      in_by: S.user.id, note: [t.note, prob.dataset.v === 'yes' ? 'TRIP PROBLEM: ' + note : 'Trip: no problems'].filter(Boolean).join(' | ') }).eq('id', t.id);
    if (error) return fail('Error: ' + error.message);
    if (prob.dataset.v === 'yes') {  // shows in the unit's history as a problem
      const res = [{ item: 'Problem on trip', ok: false, note }];
      await sb.from('checklist_runs').insert([t.vehicle_id, ...hs.map((h) => h.trailer_id)].map((id) => ({ unit_id: id, trip_id: t.id, results: res, failed_count: 1 })));
    }
    toast(left.length ? `Checked in. ${left.map((l) => unitById(l.h.trailer_id)?.name).join(', ')} marked as left.` : 'Checked in'); location.hash = '#/home';
  };
}

// ---------- Scissor lifts: check out / check in ----------
function viewLiftOut(id) {
  const u = unitById(id); if (!u) return viewUnits('machines');
  setTitle('Check out ' + u.name, true);
  if (openTripFor(u.id)) { $view.innerHTML = '<div class="banner amber">This lift is already out. Check it in first.</div>'; return; }
  $view.innerHTML = `<form id="f">
    <label for="hr">Hour meter now <span class="muted small">(last: ${num(u.current_hours)})</span></label>
    <input id="hr" type="number" inputmode="decimal" step="0.1" required>
    <label for="dest">Where is it going?</label><input id="dest" required placeholder="e.g. Smith wedding, Boulder">
    ${checklistHTML(u, 'u')}
    ${photoField('out', `Photo of ${esc(u.name)} (required)`)}
    <button class="btn" type="submit">Check out</button></form>`;
  wireChecklists(); wirePhotos();
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const hv = Number(document.getElementById('hr').value), dest = document.getElementById('dest').value.trim();
    if (!dest) return toast('Where is it going?');
    if (u.current_hours != null && hv < Number(u.current_hours) && !confirmLower('hours', hv, u.current_hours)) return;
    const c = readChecklist('u');
    if (c.missing) return toast(`Answer all checklist items (${c.missing} left)`);
    if (!photoFile('out')) return toast(`Take a photo of ${u.name}`);
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Saving…';
    const fail = (m) => { btn.disabled = false; btn.textContent = 'Check out'; toast(m); };
    const { data: trip, error } = await sb.from('trips').insert({ vehicle_id: u.id, out_hours: hv, out_by: S.user.id, destination: dest }).select().single();
    if (error) return fail('Error: ' + error.message);
    const perr = await savePhoto(photoFile('out'), u.id, { trip_id: trip.id, note: 'CHECK-OUT: ' + dest });
    if (perr) return fail('Checked out, but the photo failed: ' + perr);
    if (c.results.length) await sb.from('checklist_runs').insert({ unit_id: u.id, trip_id: trip.id, results: c.results, failed_count: c.failed });
    toast(c.failed ? `Checked out. ${c.failed} problem(s) noted.` : 'Checked out'); location.hash = '#/home';
  };
}
function viewLiftIn(tripId) {
  const t = S.openTrips.find((x) => x.id === tripId); if (!t) { location.hash = '#/out'; return; }
  const u = unitById(t.vehicle_id);
  setTitle('Check in ' + (u?.name || ''), true);
  $view.innerHTML = `<form id="f">
    <p class="muted" style="margin-top:0">Went to <b>${esc(t.destination || '?')}</b> on ${fmtDate(t.out_at)} at <b>${num(t.out_hours)} h</b>.</p>
    <label for="hr">Hour meter now</label><input id="hr" type="number" inputmode="decimal" step="0.1" required min="${t.out_hours ?? 0}">
    ${photoField('v', `Photo of ${esc(u?.name)} where it's parked (required)`)}
    ${damageField('v', u?.name)}
    <button class="btn" type="submit">Check in</button></form>`;
  wirePhotos();
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const hv = Number(document.getElementById('hr').value);
    if (t.out_hours != null && hv < Number(t.out_hours)) return toast('Hours must be at least ' + num(t.out_hours));
    if (!photoFile('v')) return toast(`Take a photo of ${u?.name} where it's parked`);
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Saving…';
    const fail = (m) => { btn.disabled = false; btn.textContent = 'Check in'; toast(m); };
    const perr = await savePhoto(photoFile('v'), u.id, { trip_id: t.id }); if (perr) return fail('Photo error: ' + perr);
    const derr = await saveDamage('v', u.id, { trip_id: t.id }); if (derr) return fail('Damage note error: ' + derr);
    const { error } = await sb.from('trips').update({ in_at: new Date().toISOString(), in_hours: hv, in_by: S.user.id }).eq('id', t.id);
    if (error) return fail('Error: ' + error.message);
    toast(`Checked in. ${num(hv - (t.out_hours || 0))} h used.`); location.hash = '#/home';
  };
}

// ---------- Out tab ----------
function viewOut() {
  setTitle('Out', false);
  const trucks = S.units.filter((u) => isTruck(u) && !openTripFor(u.id));
  const trailers = availableTrailers();
  const list = (arr) => arr.map((u) => { const st = isTrailer(u) ? trailerState(u.id) : {}; return `<a class="row" href="#/checkout/${u.id}"><div class="grow"><div class="t">${esc(u.name)}</div><div class="s">${st.state === 'dropped' ? 'Left at ' + esc(st.off_location) : esc(readingText(u))}</div></div><span class="chev">›</span></a>`; }).join('');
  $view.innerHTML = `${S.openTrips.length ? `<h2>Out now — tap to check in or drop a trailer</h2><div class="card">${S.openTrips.map(tripRow).join('')}</div>` : '<div class="banner green">Nothing is checked out.</div>'}
    <h2>Check out a vehicle</h2><div class="card">${list(trucks) || '<div class="row muted">All vehicles are out.</div>'}</div>
    <h2>Check out a trailer</h2><div class="card">${list(trailers) || '<div class="row muted">All trailers are out.</div>'}</div>
    <h2>Check out a scissor lift</h2><div class="card">${S.units.filter((u) => isLift(u) && !openTripFor(u.id)).map((u) => `<a class="row" href="#/liftout/${u.id}"><div class="grow"><div class="t">${esc(u.name)}</div><div class="s">${esc(readingText(u))}</div></div><span class="chev">›</span></a>`).join('') || '<div class="row muted">All lifts are out.</div>'}</div>`;
}

// ---------- Machines / cart / trailer: checklist + reading ----------
function viewUse(id) {
  const u = unitById(id); if (!u) return viewUnits();
  setTitle(u.name, true);
  $view.innerHTML = `<form id="f">
    ${u.tracks_hours ? `<label for="hr">Hour meter now <span class="muted small">(last: ${num(u.current_hours)})</span></label><input id="hr" type="number" inputmode="decimal" step="0.1">
      <p class="small muted">Enter the hour meter whenever it's used. Leave blank if you're only running the checklist.</p>` : ''}
    ${checklistHTML(u, 'u')}
    <label for="nt">Notes (optional)</label><textarea id="nt"></textarea>
    <button class="btn" type="submit">Save</button></form>`;
  wireChecklists();
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const hrsEl = document.getElementById('hr'); const hv = hrsEl && hrsEl.value !== '' ? Number(hrsEl.value) : null;
    if (hv != null && u.current_hours != null && hv < Number(u.current_hours) && !confirmLower('hours', hv, u.current_hours)) return;
    const c = readChecklist('u');
    if (c.missing) return toast(`Answer all checklist items (${c.missing} left)`);
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const note = document.getElementById('nt').value.trim() || null;
    if (hv != null) { const r = await sb.from('readings').insert({ unit_id: u.id, hours: hv, note }); if (r.error) { btn.disabled = false; return toast('Error: ' + r.error.message); } }
    if (c.results.length) { const r = await sb.from('checklist_runs').insert({ unit_id: u.id, results: c.results, failed_count: c.failed, note }); if (r.error) { btn.disabled = false; return toast('Error: ' + r.error.message); } }
    toast(c.failed ? `Saved. ${c.failed} problem(s) noted.` : 'Saved'); location.hash = '#/unit/' + u.id;
  };
}

// ---------- Log a service ----------
async function viewLogService(unitId, itemId) {
  const u = unitById(unitId); if (!u) return viewUnits();
  setTitle('Log service', true);
  const { data: items } = await sb.from('service_items').select('id,name,kind').eq('unit_id', u.id).eq('active', true).order('kind').order('sort_order');
  $view.innerHTML = `<form id="f"><p class="muted" style="margin-top:0"><b>${esc(u.name)}</b></p>
    <label for="it">What was done?</label>
    <select id="it"><option value="">Other (describe below)</option>${(items || []).map((i) => `<option value="${i.id}" ${i.id === itemId ? 'selected' : ''}>${esc(i.name)}${i.kind === 'check' ? ' (check)' : ''}</option>`).join('')}</select>
    <label for="dt">Date done</label><input id="dt" type="date" value="${todayISO()}" required>
    ${u.tracks_miles ? `<label for="mi">${isTrailer(u) ? 'Trip miles' : 'Miles'} when done</label><input id="mi" type="number" inputmode="decimal" step="0.1" value="${u.current_miles ?? ''}">` : ''}
    ${u.tracks_hours ? `<label for="hr">Hours when done</label><input id="hr" type="number" inputmode="decimal" step="0.1" value="${u.current_hours ?? ''}">` : ''}
    <label for="ds">Notes / parts used</label><textarea id="ds"></textarea>
    <label for="co">Cost (optional)</label><input id="co" type="number" inputmode="decimal" step="0.01">
    ${filesField('Photos, receipts, invoices')}
    <button class="btn" type="submit">Mark done</button></form>`;
  wireFiles();
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const it = document.getElementById('it').value || null, ds = document.getElementById('ds').value.trim();
    if (!it && !ds) return toast('Pick an item or describe what was done');
    const val = (id) => { const el = document.getElementById(id); return el && el.value !== '' ? Number(el.value) : null; };
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    const { data: log, error } = await sb.from('service_logs').insert({ unit_id: u.id, service_item_id: it, performed_on: document.getElementById('dt').value,
      miles: val('mi'), hours: val('hr'), description: ds || null, cost: val('co') }).select('id').single();
    if (error) { btn.disabled = false; return toast('Error: ' + error.message); }
    const ferrs = await uploadPicked(u.id, log.id, null, btn);
    if (ferrs.length) toast('Service logged, but some files failed: ' + ferrs.join('; '));
    // A higher reading than what's on file also updates the unit's current reading
    const m = val('mi'), h = val('hr');
    if ((m != null && (u.current_miles == null || m > Number(u.current_miles))) || (h != null && (u.current_hours == null || h > Number(u.current_hours))))
      await sb.from('readings').insert({ unit_id: u.id, miles: m != null && (u.current_miles == null || m > Number(u.current_miles)) ? m : null,
        hours: h != null && (u.current_hours == null || h > Number(u.current_hours)) ? h : null, note: 'Reading at service' });
    if (!ferrs.length) toast(pickedFiles.length ? `Logged with ${pickedFiles.length} file(s)` : 'Logged'); history.back();
  };
}

// ---------- Change when a service is due (hand-set; normal schedule resumes once it's logged) ----------
function scheduleText(s) {
  const b = [];
  if (s.interval_miles != null) b.push('every ' + num(s.interval_miles) + ' mi');
  if (s.interval_hours != null) b.push('every ' + num(s.interval_hours) + ' h');
  if (s.interval_days != null) b.push('every ' + num(s.interval_days) + ' days');
  return b.length ? 'Normal schedule: ' + b.join(' or ') : 'No regular schedule (record only)';
}
function viewDue(unitId, itemId) {
  const u = unitById(unitId); if (!u) return viewUnits();
  const items = S.status.filter((s) => s.unit_id === u.id).sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
  if (!itemId) {
    setTitle('When is it due?', true);
    $view.innerHTML = `<p class="muted" style="margin-top:0"><b>${esc(u.name)}</b>: tap an item to set when it's next due.</p>
      <div class="card">${items.map((s) => `<a class="row" href="#/due/${u.id}/${s.service_item_id}"><div class="grow"><div class="t">${esc(s.name)}</div>
        <div class="s">${s.status === 'record' ? 'Record only' : esc(dueText(s))}</div></div><span class="pill ${s.status}">${STATUS_LABEL[s.status]}</span></a>`).join('')}</div>`;
    return;
  }
  const s = items.find((x) => x.service_item_id === itemId); if (!s) { location.hash = '#/due/' + u.id; return; }
  setTitle('Next due', true);
  $view.innerHTML = `<form id="f"><p class="muted" style="margin-top:0"><b>${esc(u.name)}: ${esc(s.name)}</b><br>
      <span class="small">${esc(scheduleText(s))}${s.last_done_on ? ' · last done ' + fmtDate(s.last_done_on) : ''}</span><br>
      <span class="small">Now: ${s.status === 'record' ? 'not scheduled' : esc(dueText(s))}</span></p>
    <p class="small">Set when it's next due. Fill in any of these; whichever comes first counts. Once the service is logged, the normal schedule takes over again.</p>
    <label for="dd">Due by date</label><input id="dd" type="date" value="${s.due_on || ''}">
    ${u.tracks_miles ? `<label for="dm">Due at miles <span class="muted small">(now ${num(u.current_miles)})</span></label><input id="dm" type="number" inputmode="decimal" step="1" value="${s.due_miles ?? ''}">` : ''}
    ${u.tracks_hours ? `<label for="dh">Due at hours <span class="muted small">(now ${num(u.current_hours)})</span></label><input id="dh" type="number" inputmode="decimal" step="0.1" value="${s.due_hours ?? ''}">` : ''}
    <label for="dn">Why? <span class="muted small">(optional)</span></label><input id="dn" placeholder="e.g. mechanic said rotors have 5,000 mi left" value="${esc(s.override_note || '')}">
    <button class="btn" type="submit">Save due date</button>
    ${s.override_active ? '<button class="btn secondary" type="button" id="clr">Go back to the normal schedule</button>' : ''}</form>`;
  const v = (id) => { const el = document.getElementById(id); return el && el.value !== '' ? el.value : null; };
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const on = v('dd'), mi = v('dm'), hr = v('dh');
    if (!on && mi == null && hr == null) return toast('Fill in a date' + (u.tracks_miles ? ', miles' : '') + (u.tracks_hours ? ', hours' : ''));
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    const { error } = await sb.from('service_items').update({ override_due_on: on, override_due_miles: mi == null ? null : Number(mi), override_due_hours: hr == null ? null : Number(hr),
      override_note: v('dn'), override_set_at: new Date().toISOString() }).eq('id', s.service_item_id);
    if (error) { btn.disabled = false; return toast('Error: ' + error.message); }
    toast('Due date saved'); S.loadedAt = 0; location.hash = '#/unit/' + u.id;
  };
  const clr = document.getElementById('clr');
  if (clr) clr.onclick = async () => {
    clr.disabled = true;
    const { error } = await sb.from('service_items').update({ override_due_on: null, override_due_miles: null, override_due_hours: null, override_note: null, override_set_at: null }).eq('id', s.service_item_id);
    if (error) { clr.disabled = false; return toast('Error: ' + error.message); }
    toast('Back on the normal schedule'); S.loadedAt = 0; location.hash = '#/unit/' + u.id;
  };
}

// ---------- History ----------
async function viewHistory(unitId) {
  const u = unitById(unitId); if (!u) return viewUnits();
  setTitle(u.name + ' history', true);
  const [logs, runs, reads, photos, sfiles] = await Promise.all([
    sb.from('service_logs').select('*, service_items(name)').eq('unit_id', u.id).order('performed_on', { ascending: false }).limit(50),
    sb.from('checklist_runs').select('*').eq('unit_id', u.id).order('run_at', { ascending: false }).limit(20),
    sb.from('readings').select('*').eq('unit_id', u.id).order('recorded_at', { ascending: false }).limit(20),
    sb.from('return_photos').select('*').eq('unit_id', u.id).order('taken_at', { ascending: false }).limit(20),
    sb.from('service_files').select('*').eq('unit_id', u.id).order('uploaded_at', { ascending: false }).limit(50)]);
  const sf = await signedFiles(sfiles.data || []);
  const ph = photos.data || [];
  const urls = ph.length ? ((await sb.storage.from('return-photos').createSignedUrls(ph.map((p) => p.path), 3600)).data || []) : [];
  const ev = [
    ...(logs.data || []).map((l) => ({ at: l.performed_on, t: '🔧 ' + (l.service_items?.name || 'Service'), s: [l.description, l.miles != null && num(l.miles) + ' mi', l.hours != null && num(l.hours) + ' h', l.cost != null && '$' + l.cost].filter(Boolean).join(' · ') })),
    ...(runs.data || []).map((r) => ({ at: r.run_at, t: r.failed_count ? `⚠️ Checklist: ${r.failed_count} problem(s)` : '✅ Checklist OK', s: (r.results || []).filter((x) => !x.ok).map((x) => x.item + (x.note ? ': ' + x.note : '')).join('; ') })),
    ...sf.map((f) => ({ at: f.uploaded_at, t: `📎 ${f.title || f.file_name}`, s: '', url: f.url, link: !(f.mime || '').startsWith('image/') })),
    ...ph.map((p, i) => ({ at: p.taken_at, t: (p.note || '').startsWith('DAMAGE:') ? '📷 Damage photo' : (p.note || '').startsWith('CHECK-OUT') ? '📷 Check-out photo' : '📷 Parking photo', s: (p.note || '').startsWith('CHECK-OUT') ? p.note.slice(11) : '', url: urls[i]?.signedUrl })),
    ...(reads.data || []).map((r) => ({ at: r.recorded_at, t: '📍 Reading', s: [r.miles != null && num(r.miles) + ' mi', r.hours != null && num(r.hours) + ' h', r.note].filter(Boolean).join(' · ') }))
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  $view.innerHTML = ev.length ? `<div class="card">${ev.map((e) => `<div class="row"><div class="grow"><div class="t">${esc(e.t)}</div><div class="s">${fmtDate(e.at)}${e.s ? ' · ' + esc(e.s) : ''}</div></div>${e.url && e.link ? `<a href="${esc(e.url)}" target="_blank" rel="noopener" class="small">Open</a>` : e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener"><img src="${esc(e.url)}" alt="" style="width:64px;height:64px;object-fit:cover;border-radius:8px"></a>` : ''}</div>`).join('')}</div>` : '<p class="muted">Nothing logged yet.</p>';
}

// ---------- Shop: see shop.js ----------

// ---------- More / settings ----------
function viewMore() {
  setTitle('More', false);
  const pushOk = 'serviceWorker' in navigator && 'PushManager' in window && cfg.VAPID_PUBLIC_KEY;
  $view.innerHTML = `
    <div class="card"><div class="row"><div class="grow"><div class="t">${esc(S.me.name)}</div><div class="s">${esc(S.user.email)} · ${esc(S.me.role)}</div></div></div></div>
    <h2>Reminders</h2><div class="card" style="padding:14px">
      <p style="margin-top:0" class="small">Get a phone notification when something is overdue or due soon.</p>
      ${pushOk ? `<button class="btn" id="push">Turn on phone reminders</button>` : `<p class="small muted">Phone reminders aren't switched on yet.</p>`}
      <p class="small muted" id="pushmsg">On iPhone, add the app to your Home Screen first.</p></div>
    ${S.me.role === 'owner' ? `<h2>Owner</h2><div class="card"><a class="row" href="#/owner"><div class="grow"><div class="t">Edit units, schedules and checklists</div></div><span class="chev">›</span></a></div>` : ''}
    <h2>Account</h2><div class="card"><a class="row" href="#/password"><div class="grow"><div class="t">Change password</div></div><span class="chev">›</span></a>
      <button class="row" style="width:100%;border:0;background:none;font:inherit;text-align:left" id="so"><div class="grow"><div class="t" style="color:var(--red)">Sign out</div></div></button></div>
    <p class="small muted center">Pink Bird Fleet · v${APP_VERSION}</p>`;
  document.getElementById('so').onclick = async () => { await sb.auth.signOut(); S.me = null; };
  const pb = document.getElementById('push'); if (pb) pb.onclick = enablePush;
}
async function enablePush() {
  const msg = document.getElementById('pushmsg');
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { msg.textContent = 'Notifications are blocked. Allow them in your phone settings for this app.'; return; }
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(cfg.VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - cfg.VAPID_PUBLIC_KEY.length % 4) % 4)), (c) => c.charCodeAt(0));
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const j = sub.toJSON();
    const { error } = await sb.from('push_subscriptions').upsert({ user_id: S.user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: 'endpoint' });
    if (error) throw error;
    msg.textContent = 'Phone reminders are on for this phone.';
  } catch (err) { msg.textContent = 'Could not turn on reminders: ' + (err.message || err); }
}
function viewPassword() {
  setTitle('Change password', true);
  $view.innerHTML = `<form id="f"><label for="p1">New password</label><input id="p1" type="password" autocomplete="new-password" minlength="8" required>
    <label for="p2">Type it again</label><input id="p2" type="password" autocomplete="new-password" minlength="8" required>
    <button class="btn" type="submit">Save password</button></form>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    if (p1.value !== p2.value) return toast("Passwords don't match");
    const { error } = await sb.auth.updateUser({ password: p1.value });
    if (error) return toast('Error: ' + error.message);
    toast('Password changed'); location.hash = '#/more';
  };
}

// ---------- Owner screens ----------
function ownerOnly() { if (S.me.role !== 'owner') { $view.innerHTML = '<p class="muted">Owner only.</p>'; return false; } return true; }
function viewOwner() {
  setTitle('Owner', true); if (!ownerOnly()) return;
  $view.innerHTML = `<a class="btn" href="#/owner-add">Add a unit</a>
    <h2>Edit a unit's schedule</h2><div class="card">${S.units.map((u) => `<a class="row" href="#/owner-unit/${u.id}"><div class="grow"><div class="t">${esc(u.name)}</div><div class="s">${esc(u.code)}</div></div><span class="chev">›</span></a>`).join('')}</div>`;
}
async function viewOwnerUnit(id) {
  const u = unitById(id); if (!u) return viewOwner();
  setTitle('Edit ' + u.name, true); if (!ownerOnly()) return;
  const { data: items, error } = await sb.from('service_items').select('*').eq('unit_id', u.id).eq('active', true).order('kind').order('sort_order');
  if (error) throw error;
  const cell = (i, f, w) => `<input data-id="${i.id}" data-f="${f}" type="number" inputmode="decimal" value="${i[f] ?? ''}" style="width:${w}px">`;
  $view.innerHTML = `
    <label for="nm">Name</label><input id="nm" value="${esc(u.name)}">
    <label for="nt">Notes</label><textarea id="nt">${esc(u.notes || '')}</textarea>
    <h2>Schedule (blank = not used)</h2>
    <div class="card" style="padding:8px;overflow-x:auto"><table class="edit"><tr><th>Item</th><th>Miles</th><th>Hours</th><th>Days</th><th></th></tr>
    ${(items || []).map((i) => `<tr><td><input data-id="${i.id}" data-f="name" value="${esc(i.name)}"></td><td>${cell(i, 'interval_miles', 70)}</td><td>${cell(i, 'interval_hours', 60)}</td><td>${cell(i, 'interval_days', 55)}</td>
      <td><button type="button" class="seg" data-del="${i.id}" style="padding:6px 8px;background:#fff;color:var(--red)">✕</button></td></tr>`).join('')}</table></div>
    <h2>Add an item</h2><div class="card" style="padding:10px"><input id="nn" placeholder="e.g. Rotate tires">
      <div class="grid2" style="grid-template-columns:1fr 1fr 1fr;margin-top:8px"><input id="nmi" type="number" placeholder="Miles"><input id="nhr" type="number" placeholder="Hours"><input id="nd" type="number" placeholder="Days"></div>
      <select id="nk" style="margin-top:8px"><option value="service">Service</option><option value="check">Regular check</option></select></div>
    <button class="btn" id="save">Save changes</button>
    <button class="btn danger" id="retire">Remove this unit from the app</button>`;
  $view.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => { b.closest('tr').dataset.removed = '1'; b.closest('tr').style.opacity = .35; });
  document.getElementById('save').onclick = async () => {
    const btn = document.getElementById('save'); btn.disabled = true;
    const changes = {};
    $view.querySelectorAll('input[data-id]').forEach((el) => { const v = el.dataset.f === 'name' ? el.value.trim() : (el.value === '' ? null : Number(el.value)); (changes[el.dataset.id] ||= {})[el.dataset.f] = v; });
    $view.querySelectorAll('tr[data-removed]').forEach((tr) => { const id = tr.querySelector('[data-del]').dataset.del; (changes[id] ||= {}).active = false; });
    const ops = Object.entries(changes).map(([id, c]) => sb.from('service_items').update(c).eq('id', id));
    ops.push(sb.from('units').update({ name: document.getElementById('nm').value.trim() || u.name, notes: document.getElementById('nt').value.trim() || null }).eq('id', u.id));
    const nn = document.getElementById('nn').value.trim();
    if (nn) {
      const n = (id) => document.getElementById(id).value === '' ? null : Number(document.getElementById(id).value);
      ops.push(sb.from('service_items').insert({ unit_id: u.id, name: nn, kind: document.getElementById('nk').value, interval_miles: n('nmi'), interval_hours: n('nhr'), interval_days: n('nd'),
        baseline_on: todayISO(), baseline_miles: u.current_miles, baseline_hours: u.current_hours }));
    }
    const res = await Promise.all(ops); const bad = res.find((r) => r.error);
    btn.disabled = false;
    if (bad) return toast('Error: ' + bad.error.message);
    toast('Saved'); S.loadedAt = 0; route();
  };
  document.getElementById('retire').onclick = async () => {
    if (!window.confirm(`Remove ${u.name} from the app? Its history is kept and it can be brought back.`)) return;
    const { error } = await sb.from('units').update({ active: false }).eq('id', u.id);
    if (error) return toast('Error: ' + error.message);
    toast('Removed'); location.hash = '#/owner';
  };
}
function viewOwnerAdd() {
  setTitle('Add a unit', true); if (!ownerOnly()) return;
  $view.innerHTML = `<form id="f">
    <label for="nm">Name</label><input id="nm" required placeholder="e.g. GEN 6 – Firman 9400W">
    <label for="cg">Type</label><select id="cg">
      <option value="truck">Truck / van (miles)</option><option value="trailer">Trailer (trip miles)</option>
      <option value="generator">Generator (hours)</option><option value="lift">Lift (hours)</option><option value="cart">Golf cart (by date)</option></select>
    <label for="cd">Short code / label</label><input id="cd" required placeholder="e.g. GEN-6">
    <div class="grid2"><div><label for="yr">Year</label><input id="yr" type="number"></div><div><label for="fu">Fuel</label><select id="fu"><option value="">—</option><option value="gas">Gas</option><option value="diesel">Diesel</option></select></div></div>
    <label for="mk">Make / model</label><input id="mk">
    <label for="rd">Current miles or hours</label><input id="rd" type="number" inputmode="decimal" step="0.1">
    <button class="btn" type="submit">Add unit</button></form>
    <p class="small muted">After adding, open it under Owner to add its schedule.</p>`;
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const g = document.getElementById('cg').value;
    const category = g === 'trailer' ? 'trailer' : (g === 'truck' || g === 'cart') ? 'vehicle' : 'machine';
    const tracks_miles = g === 'truck' || g === 'trailer', tracks_hours = g === 'generator' || g === 'lift';
    const yr = document.getElementById('yr').value, rd = document.getElementById('rd').value;
    const { data, error } = await sb.from('units').insert({ code: document.getElementById('cd').value.trim().toUpperCase(), name: document.getElementById('nm').value.trim(),
      category, checklist_group: g, year: yr ? Number(yr) : null, model: document.getElementById('mk').value.trim() || null,
      fuel: document.getElementById('fu').value || null, tracks_miles, tracks_hours, sort_order: 900 }).select().single();
    if (error) return toast('Error: ' + error.message);
    if (rd !== '' && (tracks_miles || tracks_hours)) await sb.from('readings').insert({ unit_id: data.id, miles: tracks_miles ? Number(rd) : null, hours: tracks_hours ? Number(rd) : null, note: 'Starting reading' });
    else if (g === 'trailer') await sb.from('readings').insert({ unit_id: data.id, miles: 0, note: 'Trip-mile counter started at 0' });
    toast('Added'); S.loadedAt = 0; location.hash = '#/owner-unit/' + data.id;
  };
}

// ---------- start ----------
const APP_VERSION = '1.6.0';
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
boot();
