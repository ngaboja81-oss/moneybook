(() => {
const $ = id => document.getElementById(id);
const CATS = {
  expense: ['Food','Transport','Rent','Bills','Airtime & Internet','Health','Education','Clothes','Family','Savings','Other'],
  income: ['Salary','Allowance','Business','Gift','Loan','Other']
};
const KEY = 'moneybook.v1';
let data = { currency: 'RWF', records: [], del: [] }, type = 'expense', editing = null, armed = null, stored = true;
let recCol = null, bookDoc = null, synced = false;
const pushing = new Set();
const CURS = [...document.querySelectorAll('#cur option')].map(o => o.value);

const valid = r => r && typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(r.id) && CATS[r.type] && Number.isSafeInteger(r.cents) && r.cents > 0
  && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && typeof r.cat === 'string' && typeof r.note === 'string';
try {
  const s = JSON.parse(localStorage.getItem(KEY));
  if (s && Array.isArray(s.records)) data = { currency: CURS.includes(s.currency) ? s.currency : 'RWF', curDirty: s.curDirty, uid: s.uid,
    records: s.records.filter(valid).map(r => r.s || r.d ? r : { ...r, d: 1 }),
    del: Array.isArray(s.del) ? s.del.filter(x => typeof x === 'string') : [] };
} catch (e) { stored = false; }
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); stored = true; } catch (e) { stored = false; }
}
const money = c => new Intl.NumberFormat('en', { style: 'currency', currency: data.currency }).format(c / 100);
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const sum = (list, t) => list.reduce((a, r) => a + (r.type === t ? r.cents : 0), 0);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };

function setType(t, cat) {
  type = t;
  document.querySelectorAll('.type').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  $('cat').replaceChildren(...CATS[t].map(c => new Option(c)));
  if (cat) $('cat').value = cat;
}
function reset() {
  editing = null;
  $('amount').value = $('note').value = $('msg').textContent = '';
  $('date').value = today();
  $('formTitle').textContent = 'Add record';
  $('cancel').hidden = true;
}
function render() {
  const month = $('month').value;
  const inMonth = data.records.filter(r => r.date.startsWith(month));
  const i = sum(inMonth, 'income'), o = sum(inMonth, 'expense');
  $('sIn').textContent = money(i);
  $('sOut').textContent = money(o);
  $('sBal').textContent = money(i - o);
  $('sAll').textContent = 'All-time balance: ' + money(sum(data.records, 'income') - sum(data.records, 'expense'));

  const byCat = {};
  inMonth.filter(r => r.type === 'expense').forEach(r => byCat[r.cat] = (byCat[r.cat] || 0) + r.cents);
  const chart = Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => {
    const box = el('div'), line = el('div', '', 'line'), bar = el('div', '', 'bar'), fill = el('i');
    line.append(el('span', c), el('span', money(v) + ' · ' + Math.round(v / o * 100) + '%'));
    fill.style.width = v / o * 100 + '%';
    bar.append(fill); box.append(line, bar);
    return box;
  });
  $('chart').replaceChildren(...(chart.length ? chart : [el('small', 'No expenses this month.')]));

  const q = $('search').value.trim().toLowerCase();
  const rows = inMonth.filter(r => (r.cat + ' ' + r.note).toLowerCase().includes(q))
    .sort((a, b) => b.date.localeCompare(a.date)).map(r => {
    const box = el('div', '', 'tx'), line = el('div', '', 'line'), actions = el('div', '', 'actions');
    line.append(el('span', r.cat), el('b', (r.type === 'income' ? '+' : '−') + money(r.cents), r.type === 'income' ? 'in' : 'out'));
    const edit = el('button', 'Edit'), del = el('button', armed === r.id ? 'Tap again to delete' : 'Delete');
    edit.onclick = () => {
      reset(); editing = r.id; setType(r.type, r.cat);
      $('amount').value = r.cents / 100; $('date').value = r.date; $('note').value = r.note;
      $('formTitle').textContent = 'Edit record'; $('cancel').hidden = false;
      $('formTitle').scrollIntoView({ behavior: 'smooth' });
    };
    del.onclick = () => {
      if (armed !== r.id) { armed = r.id; return render(); }
      data.records = data.records.filter(x => x.id !== r.id);
      if (r.s) data.del.push(r.id);
      if (editing === r.id) reset();
      persist(); render(); flushDel();
    };
    actions.append(edit, del);
    box.append(line, el('small', r.date + (r.note ? ' · ' + r.note : '')), actions);
    return box;
  });
  $('list').replaceChildren(...(rows.length ? rows : [el('small', 'No records to show.')]));
  if (!stored) $('info').textContent = 'This browser is blocking storage, so records will be lost when you close the page.';
}
$('save').onclick = () => {
  const raw = $('amount').value.replace(/\s/g, '').replace(',', '.');
  const cents = Math.round(Number(raw) * 100);
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || !(cents > 0) || !Number.isSafeInteger(cents))
    return $('msg').textContent = 'Enter an amount above zero, for example 2500 or 12.50.';
  if (!$('date').value) return $('msg').textContent = 'Choose a date.';
  const r = { id: editing || Date.now().toString(36) + Math.random().toString(36).slice(2), type, cents, cat: $('cat').value, date: $('date').value, note: $('note').value.trim(), d: 1 };
  data.records = data.records.filter(x => x.id !== r.id).concat(r);
  $('month').value = r.date.slice(0, 7);
  persist(); reset(); render(); push(r);
};
function shift(n) {
  const [y, m] = $('month').value.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  $('month').value = d.toISOString().slice(0, 7); render();
}
async function download(filename, text, mime) {
  try {
    const d = window.claude && await window.claude.use('downloads');
    if (d) return await d.save({ filename, data: text });
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([text], { type: mime }));
    a.download = filename; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) { $('info').textContent = 'The file was not saved.'; }
}
$('csv').onclick = () => {
  const cell = v => { v = String(v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const rows = [['Date','Type','Category','Amount','Currency','Note']].concat(
    [...data.records].sort((a, b) => a.date.localeCompare(b.date)).map(r => [r.date, r.type, r.cat, (r.cents / 100).toFixed(2), data.currency, r.note]));
  download('moneybook.csv', '\ufeff' + rows.map(x => x.map(cell).join(',')).join('\r\n'), 'text/csv');
};
$('backup').onclick = () => download('moneybook-backup-' + today() + '.json', JSON.stringify({ currency: data.currency, records: data.records.map(clean) }), 'application/json');
$('restoreBtn').onclick = () => $('restore').click();
$('restore').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const s = JSON.parse(await file.text());
    const good = s.records.filter(valid).map(r => ({ ...clean(r), d: 1 }));
    if (!good.length) throw 0;
    const all = new Map(data.records.concat(good).map(r => [r.id, r]));
    if (!data.records.length && s.currency) { data.currency = s.currency; $('cur').value = s.currency; }
    data.records = [...all.values()];
    persist(); render(); good.forEach(push);
    $('info').textContent = good.length + ' records restored.';
  } catch (err) { $('info').textContent = 'That file is not a MoneyBook backup.'; }
  e.target.value = '';
};
document.querySelectorAll('.type').forEach(b => b.onclick = () => setType(b.dataset.t));
$('cancel').onclick = () => { reset(); render(); };
$('prev').onclick = () => shift(-1);
$('next').onclick = () => shift(1);
$('month').onchange = () => { if (!$('month').value) $('month').value = today().slice(0, 7); render(); };
$('search').oninput = render;
$('cur').onchange = () => { data.currency = $('cur').value; data.curDirty = 1; persist(); render(); pushCur(); };


// ---- Sync through the viewer's Claude account (only when opened from Claude) ----
function clean(r) { return { id: r.id, type: r.type, cents: r.cents, cat: r.cat, date: r.date, note: r.note }; }
function status(t) { $('sync').textContent = t; }
async function push(r) {
  if (gh) return ghSchedule();
  if (!recCol || !synced || pushing.has(r.id)) return;
  pushing.add(r.id);
  try {
    const { id, ...body } = clean(r);
    await recCol.doc(id).set(body);
    if (data.records.includes(r)) { delete r.d; r.s = 1; persist(); }
  } catch (e) {
    syncError(e);
  } finally {
    pushing.delete(r.id);
    const cur = data.records.find(x => x.id === r.id);
    if (cur && cur !== r && cur.d) push(cur);
  }
}
let deleting = false;
async function flushDel() {
  if (gh) return ghSchedule();
  if (!recCol || !synced || deleting) return;
  deleting = true;
  try {
    while (data.del.length) { await recCol.doc(data.del[0]).delete(); data.del.shift(); persist(); }
  } catch (e) { syncError(e); }
  deleting = false;
}
async function pushCur() {
  if (gh) return ghSchedule();
  if (!bookDoc || !synced || !data.curDirty) return;
  const c = data.currency;
  try { await bookDoc.set({ currency: c }); if (data.currency === c) { delete data.curDirty; persist(); } } catch (e) { syncError(e); }
}
function syncError(e) {
  if (e && e.code === 'quota_exceeded') status('The sync database is full. New records are kept on this device only.');
  else status('Offline. Your changes are saved on this device and will sync when you are back online.');
}
function retry() { if (!synced) return; data.records.filter(r => r.d).forEach(push); flushDel(); pushCur(); }
function onRecords(snap) {
  const sure = !snap.metadata.fromCache;
  const cloud = new Map();
  snap.docs.forEach(d => { const r = { ...d.data(), id: d.id }; if (valid(r)) cloud.set(d.id, clean(r)); });
  const del = new Set(data.del), seen = new Set(), next = [];
  for (const r of data.records) {
    seen.add(r.id);
    const c = cloud.get(r.id);
    if (r.d || pushing.has(r.id)) next.push(r);
    else if (c) next.push({ ...c, s: 1 });
    else if (!sure) next.push(r);
  }
  for (const [id, c] of cloud) if (!seen.has(id) && !del.has(id)) next.push({ ...c, s: 1 });
  data.records = next;
  if (editing && !next.some(r => r.id === editing)) reset();
  persist(); render();
  if (sure) {
    synced = true;
    status('Synced with your Claude account. Open MoneyBook from Claude on your other devices to see the same records.');
    retry();
  }
}
function onBook(snap) {
  const c = snap.exists && snap.data().currency;
  if (c && CURS.includes(c) && !data.curDirty && c !== data.currency) { data.currency = c; $('cur').value = c; persist(); render(); }
  else if (!snap.exists && !snap.metadata.fromCache) { data.curDirty = 1; pushCur(); }
}

// ---- Sync through a private GitHub repository (used outside Claude, e.g. on GitHub Pages) ----
const GH_KEY = 'moneybook.github', FILE = 'moneybook.json';
let gh = null, ghTimer = null, ghBusy = false, ghAgain = false;
try { const g = JSON.parse(localStorage.getItem(GH_KEY)); if (g && g.repo && g.token) gh = g; } catch (e) {}
const b64 = t => { let b = ''; new TextEncoder().encode(t).forEach(c => b += String.fromCharCode(c)); return btoa(b); };
const unb64 = t => new TextDecoder().decode(Uint8Array.from(atob(t.replace(/\s/g, '')), c => c.charCodeAt(0)));
async function api(method, body) {
  const res = await fetch('https://api.github.com/repos/' + gh.repo + '/contents/' + FILE + (method === 'GET' ? '?t=' + Date.now() : ''), {
    method, cache: 'no-store',
    headers: { Authorization: 'Bearer ' + gh.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body && JSON.stringify(body)
  });
  return res;
}
function ghSchedule() { if (!gh) return; clearTimeout(ghTimer); ghTimer = setTimeout(ghSync, 1500); }
async function ghSync() {
  if (!gh) return;
  if (ghBusy) { ghAgain = true; return; }
  ghBusy = true;
  try {
    let done = false;
    for (let attempt = 0; attempt < 4 && !done; attempt++) {
      const res = await api('GET');
      if (res.status === 401) throw new Error('auth');
      if (res.status === 403 || res.status === 404 && attempt === 0 && !(await repoExists())) throw new Error('repo');
      let remote = { currency: null, records: [], deleted: {} }, sha;
      if (res.ok) {
        const j = await res.json(); sha = j.sha;
        try { const r = JSON.parse(unb64(j.content)); if (r && Array.isArray(r.records)) remote = { currency: r.currency, records: r.records, deleted: r.deleted || {} }; } catch (e) {}
      } else if (res.status !== 404) throw new Error('net');
      // Merge remote state into local state.
      const now = Date.now(), deleted = { ...remote.deleted };
      data.del.forEach(id => deleted[id] = deleted[id] || now);
      for (const id in deleted) if (now - deleted[id] > 400 * 864e5) delete deleted[id];
      const cloud = new Map();
      remote.records.forEach(r => { if (valid(r) && !deleted[r.id]) cloud.set(r.id, clean(r)); });
      const sent = new Map(), seen = new Set(), next = [];
      for (const r of data.records) {
        seen.add(r.id);
        if (deleted[r.id] && !r.d) continue;           // deleted on another device
        const c = cloud.get(r.id);
        if (r.d) { next.push(r); sent.set(r.id, r); cloud.set(r.id, clean(r)); delete deleted[r.id]; }
        else if (c) next.push({ ...c, s: 1 });
        else { next.push(r); cloud.set(r.id, clean(r)); }  // missing online: upload again
      }
      for (const [id, c] of cloud) if (!seen.has(id)) next.push({ ...c, s: 1 });
      const sentDel = [...data.del];
      const curSent = data.currency;
      if (!data.curDirty && CURS.includes(remote.currency)) data.currency = remote.currency;
      const out = { app: 'MoneyBook', version: 1, currency: data.curDirty || !CURS.includes(remote.currency) ? data.currency : remote.currency,
        records: [...cloud.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)), deleted };
      const changed = !res.ok || JSON.stringify(out.records) !== JSON.stringify(remote.records.filter(valid).map(clean).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)))
        || out.currency !== remote.currency || JSON.stringify(deleted) !== JSON.stringify(remote.deleted);
      if (changed) {
        const put = await api('PUT', { message: 'MoneyBook sync ' + new Date().toISOString(), content: b64(JSON.stringify(out, null, 1)), ...(sha ? { sha } : {}) });
        if (put.status === 409 || put.status === 422) continue;   // changed meanwhile on another device: merge again
        if (put.status === 401) throw new Error('auth');
        if (put.status === 403 || put.status === 404) throw new Error('repo');
        if (!put.ok) throw new Error('net');
      }
      // Success: apply merged state, keep anything edited while syncing.
      data.records = next.map(r => {
        const live = data.records.find(x => x.id === r.id);
        if (live && live.d && live !== sent.get(r.id)) return live;
        if (sent.get(r.id) === r) { const { d, ...rest } = r; return { ...rest, s: 1 }; }
        return r;
      }).concat(data.records.filter(x => x.d && !next.some(r => r.id === x.id)))
        .filter(r => !data.del.includes(r.id) || r.d);
      data.del = data.del.filter(id => !sentDel.includes(id));
      if (data.curDirty && data.currency === curSent) delete data.curDirty;
      $('cur').value = data.currency;
      if (editing && !data.records.some(r => r.id === editing)) reset();
      persist(); render();
      status('Synced with GitHub (' + gh.repo + ') at ' + new Date().toLocaleTimeString() + '.');
      done = true;
    }
    if (!done) { status('Another device was saving at the same time. Trying again shortly\u2026'); ghAgain = true; }
  } catch (e) {
    status(e.message === 'auth' ? 'GitHub refused the access key. It may have expired: connect again with a new key.'
      : e.message === 'repo' ? 'Can\u2019t open ' + gh.repo + '. Check the repository name and that the key can read and write its contents.'
      : 'Offline. Your changes are saved on this device and will sync when you are back online.');
  }
  ghBusy = false;
  if (ghAgain) { ghAgain = false; ghSchedule(); }
}
async function repoExists() {
  const r = await fetch('https://api.github.com/repos/' + gh.repo, { cache: 'no-store', headers: { Authorization: 'Bearer ' + gh.token } });
  return r.ok;
}
function ghStart() {
  $('ghBox').hidden = false;
  $('ghForm').hidden = !!gh; $('ghOn').hidden = !gh;
  if (!gh) return status('Sync is off. Connect a private GitHub repository to sync your records between devices.');
  $('ghName').textContent = gh.repo;
  data.records.forEach(r => { if (!r.s && !r.d) r.d = 1; });
  status('Syncing with GitHub\u2026'); ghSync();
}
$('ghConnect').onclick = () => {
  const repo = $('ghRepo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, ''), token = $('ghToken').value.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return status('Enter the repository as owner/name, for example myname/moneybook-data.');
  if (!token) return status('Paste your GitHub access key.');
  gh = { repo, token };
  try { localStorage.setItem(GH_KEY, JSON.stringify(gh)); } catch (e) {}
  $('ghToken').value = '';
  ghStart();
};
$('ghOff').onclick = () => { gh = null; localStorage.removeItem(GH_KEY); ghStart(); };
$('ghNow').onclick = () => { status('Syncing with GitHub\u2026'); ghSync(); };
addEventListener('online', () => ghSchedule());
document.addEventListener('visibilitychange', () => { if (!document.hidden) ghSchedule(); });
setInterval(() => { if (gh && !document.hidden) ghSync(); }, 60000);

async function startSync() {
  if (!window.claude) return ghStart();
  status('Connecting to sync…');
  const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
  const uid = user && await user.id().catch(() => null);
  if (!db || !uid) return status('Sync is off. Sign in to Claude to sync your records between devices.');
  if (data.uid && data.uid !== uid) return status('Sync is off: the records on this device belong to a different Claude account.');
  data.uid = uid; persist();
  bookDoc = db.doc('data/users/' + uid + '/book');
  recCol = bookDoc.collection('records');
  let timer = setTimeout(() => status('Can\u2019t reach the sync server yet. Your changes are saved on this device and will sync later.'), 10000);
  const stop = e => { clearTimeout(timer); status('Sync stopped. Close and reopen MoneyBook to sync again. Your records are still saved on this device.'); };
  recCol.onSnapshot(snap => { if (!snap.metadata.fromCache) clearTimeout(timer); onRecords(snap); if (synced) pushCur(); }, stop);
  bookDoc.onSnapshot(snap => { if (synced || !snap.metadata.fromCache) onBook(snap); }, () => {});
  addEventListener('online', retry);
  setInterval(() => { if (data.records.some(r => r.d) || data.del.length) retry(); }, 30000);
}

$('cur').value = data.currency;
$('month').value = today().slice(0, 7);
setType('expense'); reset(); render(); startSync();
if (!window.claude && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
