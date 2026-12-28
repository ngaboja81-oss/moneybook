(() => {
'use strict';
// The publishable key is meant to be public. It only lets the app call the sign-in
// service and the database functions; the database checks the signed-in user on every call.
// The secret key never leaves Supabase.
const SB_URL = 'https://kbtbisatrsjqkjqccezp.supabase.co';
const SB_KEY = 'sb_publishable_DfqApAp2qmg4bRS6zWzmvQ_cxEisC8Q';

const $ = id => document.getElementById(id);
const CATS = {
  expense: ['Food','Transport','Rent','Bills','Airtime & Internet','Health','Education','Clothes','Family','Savings','Other'],
  income: ['Salary','Allowance','Business','Gift','Loan','Other']
};
const CURS = [...document.querySelectorAll('#cur option')].map(o => o.value);
const SESSION_KEY = 'moneybook.session', OLD_KEY = 'moneybook.v1', BOOK = uid => 'moneybook.v2.' + uid;
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_CENTS = 1e14;
// The old GitHub sync kept an access key in the browser. It is no longer used: remove it.
try { localStorage.removeItem('moneybook.github'); } catch (e) {}

const empty = () => ({ currency: 'RWF', curDirty: false, records: [], del: [] });
let data = empty(), session = null, type = 'expense', editing = null, armed = null, stored = true;

const realDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= '1900-01-01' && d <= '2200-12-31'
  && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
// Same rules the database enforces, so nothing is sent that it would refuse.
const valid = r => r && typeof r.id === 'string' && ID_RE.test(r.id) && CATS[r.type] && CATS[r.type].includes(r.cat)
  && Number.isSafeInteger(r.cents) && r.cents > 0 && r.cents <= MAX_CENTS && realDate(r.date)
  && typeof r.note === 'string' && r.note.length <= 120;
const clean = r => ({ id: r.id, type: r.type, cents: r.cents, cat: r.cat, date: r.date, note: r.note });

function loadBook(uid) {
  const d = empty();
  try {
    const s = JSON.parse(localStorage.getItem(BOOK(uid)));
    if (s && Array.isArray(s.records)) {
      d.currency = CURS.includes(s.currency) ? s.currency : 'RWF';
      d.curDirty = !!s.curDirty;
      d.records = s.records.filter(valid).map(r => r.s || r.d || r.bad ? r : { ...r, d: 1 });
      d.del = Array.isArray(s.del) ? s.del.filter(x => typeof x === 'string' && ID_RE.test(x)) : [];
      return d;
    }
    // First sign-in on this device: move records made before accounts existed into this account.
    const old = JSON.parse(localStorage.getItem(OLD_KEY));
    if (old && Array.isArray(old.records)) {
      d.records = old.records.filter(valid).map(r => ({ ...clean(r), d: 1 }));
      if (CURS.includes(old.currency)) { d.currency = old.currency; d.curDirty = true; }
      localStorage.setItem(BOOK(uid), JSON.stringify(d));
      localStorage.setItem(OLD_KEY + '.moved', localStorage.getItem(OLD_KEY));
      localStorage.removeItem(OLD_KEY);
    }
  } catch (e) { stored = false; }
  return d;
}
function persist() {
  if (!session) return;
  try { localStorage.setItem(BOOK(session.user.id), JSON.stringify(data)); stored = true; } catch (e) { stored = false; }
}

// ---------------------------------------------------------------- server calls
class ApiError extends Error { constructor(kind, message, code) { super(message); this.kind = kind; this.code = code || ''; } }
async function call(path, { method = 'POST', body, token } = {}) {
  let res;
  try {
    res = await fetch(SB_URL + path, {
      method, cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { apikey: SB_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (e) { throw new ApiError('offline', 'Can\u2019t reach the server. Check your internet connection and try again.'); }
  const text = await res.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch (e) {}
  if (res.ok) return j;
  const code = String(j && (j.error_code || j.code || j.error) || res.status);
  const msg = String(j && (j.msg || j.message || j.error_description) || '');
  const hint = j && j.hint;
  if (res.status === 429 || hint === 'rate_limited' || /rate_limit/.test(code))
    throw new ApiError('rate', 'Too many attempts right now. Please wait a minute and try again.', code);
  if (hint === 'not_signed_in' || res.status === 401 || /^(bad_jwt|session_not_found|PGRST30\d)$/.test(code))
    throw new ApiError('auth', 'Please sign in again.', code);
  if (res.status >= 500) throw new ApiError('server', 'The server had a problem. Please try again in a moment.', code + ' ' + msg);
  throw new ApiError('bad', msg || 'The request was refused.', code);
}

// Unexpected problems are reported to the database, where the health check sees them and alerts the owner.
let reports = 0;
function report(message) {
  if (reports++ >= 5) return;
  call('/rest/v1/rpc/report_error', { body: { p_message: String(message).slice(0, 500), p_page: location.pathname.slice(0, 200) } }).catch(() => {});
}
addEventListener('error', e => { if (/app\.js$/.test(e.filename || '')) report('js: ' + e.message + ' at line ' + e.lineno); });
addEventListener('unhandledrejection', e => report('promise: ' + (e.reason && e.reason.message || e.reason)));

// ---------------------------------------------------------------- session
function setSession(s, user) {
  const u = user || s.user;
  if (!s || !s.access_token || !s.refresh_token || !u || !u.id) throw new ApiError('server', 'The sign-in service sent an incomplete answer.', 'bad_session');
  session = { access_token: s.access_token, refresh_token: s.refresh_token,
    expires_at: Number(s.expires_at) || Math.floor(Date.now() / 1000) + (Number(s.expires_in) || 3600),
    user: { id: u.id, email: u.email || '' } };
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (e) {}
}
let refreshing = null;
async function accessToken() {
  if (!session) throw new ApiError('auth', 'Please sign in again.');
  if (session.expires_at * 1000 - Date.now() > 60000) return session.access_token;
  if (!refreshing) {
    const mine = session;
    refreshing = call('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: mine.refresh_token } })
      .then(s => { if (session === mine) setSession(s); })
      .catch(e => { if (e.kind === 'bad' || e.kind === 'auth') throw new ApiError('auth', 'Please sign in again.', e.code); throw e; })
      .finally(() => { refreshing = null; });
  }
  await refreshing;
  if (!session) throw new ApiError('auth', 'Please sign in again.');
  return session.access_token;
}
async function rpc(name, args = {}) {
  const token = await accessToken();
  try { return await call('/rest/v1/rpc/' + name, { body: args, token }); }
  catch (e) {
    if (e.kind !== 'auth' || !session) throw e;
    if (session.access_token === token) session.expires_at = 0;   // token refused: get a fresh one and try once more
    return call('/rest/v1/rpc/' + name, { body: args, token: await accessToken() });
  }
}

// ---------------------------------------------------------------- sync
let syncing = false, again = false, timer = null, backoff = 0;
const status = t => { $('sync').textContent = t; };
function schedule(ms = 1500) { if (!session) return; clearTimeout(timer); timer = setTimeout(sync, ms); }
async function sync() {
  if (!session) return;
  if (syncing) { again = true; return; }
  syncing = true; again = false;
  const book = data, current = () => session && data === book;
  try {
    while (book.del.length) {                                     // deletions
      const ids = book.del.slice(0, 500);
      await rpc('delete_records', { p_ids: ids });
      if (!current()) return;
      book.del = book.del.filter(id => !ids.includes(id)); persist();
    }
    for (let list; (list = book.records.filter(r => r.d && !r.bad).slice(0, 500)).length;) {   // new and changed records
      await saveBatch(list);
      if (!current()) return;
    }
    if (book.curDirty) {                                          // currency
      const c = book.currency;
      await rpc('set_currency', { p_currency: c });
      if (!current()) return;
      if (book.currency === c) { book.curDirty = false; persist(); }
    }
    const cloud = await rpc('get_book');                          // everything saved online
    if (!current()) return;
    merge(cloud);
    backoff = 0;
    const bad = book.records.filter(r => r.bad).length;
    status((bad ? bad + ' record(s) could not be saved online and are kept on this device only. ' : '') + 'Synced at ' + new Date().toLocaleTimeString() + '.');
  } catch (e) {
    if (!current()) return;
    if (e.kind === 'auth') return endSession('Please sign in again to keep syncing. Your records are still saved on this device.');
    if (e.kind === 'rate') {
      backoff = Math.min(backoff ? backoff * 2 : 15000, 300000); again = false;
      status('The server asked us to slow down. Trying again in ' + Math.round(backoff / 1000) + ' seconds. Your changes are saved on this device.');
      return schedule(backoff);
    }
    if (e.kind === 'offline') return status('Offline. Your changes are saved on this device and will sync when you are back online.');
    report('sync ' + e.kind + ': ' + e.code + ' ' + e.message);
    status('Sync problem: ' + e.message + ' Your changes are saved on this device. Trying again in a minute.');
    again = false; schedule(60000);
  } finally {
    syncing = false;
    if (again && session) schedule();
  }
}
async function saveBatch(list) {
  const book = data;
  try {
    await rpc('save_records', { p_records: list.map(clean) });
    list.forEach(r => { if (book.records.includes(r)) { delete r.d; r.s = 1; } });
    persist();
  } catch (e) {
    if (e.kind !== 'bad') throw e;
    if (e.code === '54000') throw new ApiError('limit', e.message, e.code);
    if (list.length > 1) { for (const r of list) await saveBatch([r]); return; }   // find the one the server refused
    list[0].bad = 1; persist();
    report('record refused: ' + e.code + ' ' + e.message);
  }
}
function merge(cloud) {
  const online = new Map();
  (cloud && Array.isArray(cloud.records) ? cloud.records : []).forEach(r => { if (valid(r)) online.set(r.id, clean(r)); });
  const del = new Set(data.del), seen = new Set(), next = [];
  for (const r of data.records) {
    seen.add(r.id);
    if (r.d || r.bad) next.push(r);                                // not sent yet: keep this device's version
    else if (online.has(r.id)) next.push({ ...online.get(r.id), s: 1 });
    // otherwise it was deleted on another device
  }
  for (const [id, r] of online) if (!seen.has(id) && !del.has(id)) next.push({ ...r, s: 1 });
  data.records = next;
  if (!data.curDirty && cloud && CURS.includes(cloud.currency)) data.currency = cloud.currency;
  $('cur').value = data.currency;
  if (editing && !next.some(r => r.id === editing)) reset();
  persist(); render();
}
const unsynced = () => data.records.filter(r => r.d || r.bad).length + data.del.length + (data.curDirty ? 1 : 0);

// ---------------------------------------------------------------- sign in, sign up, email codes
const PW_RULE = 'Use at least 8 characters with a lowercase letter, a capital letter and a number.';
const strong = p => p.length >= 8 && p.length <= 72 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);
const MODES = {
  signin:  { title: 'Sign in', text: () => 'Sign in to see your records on all your devices.', show: ['aEmail', 'aPass', 'aAlt', 'aForgot'], go: 'Sign in' },
  signup:  { title: 'Create an account', text: () => PW_RULE, show: ['aEmail', 'aPass', 'aBack'], go: 'Create account' },
  confirm: { title: 'Check your email', text: e => 'We sent a 6-digit code to ' + e + '. Enter it below, or tap the link in the email. If you already have an account, go back and sign in.', show: ['aCode', 'aResend', 'aBack'], go: 'Confirm email' },
  forgot:  { title: 'Reset your password', text: () => 'Enter your email and we\u2019ll send you a 6-digit code.', show: ['aEmail', 'aBack'], go: 'Send code' },
  recover: { title: 'Check your email', text: e => 'If ' + e + ' has an account, we sent it a 6-digit code. Enter it and choose a new password. ' + PW_RULE, show: ['aCode', 'aNew', 'aResend', 'aBack'], go: 'Set new password' },
  newpass: { title: 'Choose a new password', text: () => PW_RULE, show: ['aNew'], go: 'Save password' }
};
const FIELDS = ['aEmail', 'aPass', 'aCode', 'aNew', 'aAlt', 'aForgot', 'aResend', 'aBack'];
let mode = 'signin', email = '', busy = false, resendAt = 0;
function showAuth(m, message) {
  mode = m;
  const c = MODES[m];
  $('aTitle').textContent = c.title;
  $('aText').textContent = c.text(email);
  FIELDS.forEach(id => { $(id).hidden = !c.show.includes(id); });
  $('aPass').autocomplete = m === 'signup' ? 'new-password' : 'current-password';
  $('aGo').textContent = c.go;
  $('aMsg').textContent = message || '';
  $('aCode').value = $('aNew').value = '';
  if (m === 'signin' || m === 'signup' || m === 'forgot') $('aEmail').value = email;
  $('app').hidden = true; $('auth').hidden = false; $('cur').hidden = true;
}
function setBusy(on) {
  busy = on;
  ['aGo', ...FIELDS.slice(4)].forEach(id => { $(id).disabled = on; });
  $('aGo').textContent = on ? 'Please wait\u2026' : MODES[mode].go;
}
const AUTH_MESSAGES = {
  invalid_credentials: 'Wrong email or password.',
  user_already_exists: 'An account with this email already exists. Sign in instead.',
  email_exists: 'An account with this email already exists. Sign in instead.',
  weak_password: 'That password is too weak. ' + PW_RULE,
  otp_expired: 'That code is wrong or has expired. Check the latest email, or send a new code.',
  email_address_invalid: 'Enter a valid email address.',
  validation_failed: 'Check the email address and try again.',
  same_password: 'Choose a password that is different from your old one.',
  signup_disabled: 'New accounts are switched off right now.',
  user_banned: 'This account is blocked.',
  email_address_not_authorized: 'The app can\u2019t send emails right now. The owner has been alerted. Please try again later.',
  over_email_send_rate_limit: 'Too many emails are being sent right now. Please try again in a few minutes.'
};
function friendly(e) {
  if (e.code === 'email_address_not_authorized' || e.code === 'over_email_send_rate_limit' || e.kind === 'server') report('auth ' + e.code + ': ' + e.message);
  return AUTH_MESSAGES[e.code] || e.message;
}
$('aForm').onsubmit = async ev => {
  ev.preventDefault();
  if (busy) return;
  if (mode === 'signin' || mode === 'signup' || mode === 'forgot') email = $('aEmail').value.trim().toLowerCase();
  const pass = $('aPass').value, code = $('aCode').value.replace(/\D/g, ''), np = $('aNew').value;
  const fail = t => { $('aMsg').textContent = t; };
  if ((mode === 'signin' || mode === 'signup' || mode === 'forgot') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Enter a valid email address.');
  if (mode === 'signin' && !pass) return fail('Enter your password.');
  if (mode === 'signup' && !strong(pass)) return fail(PW_RULE);
  if ((mode === 'confirm' || mode === 'recover') && !/^\d{6,10}$/.test(code)) return fail('Enter the 6-digit code from the email.');
  if ((mode === 'recover' || mode === 'newpass') && !strong(np)) return fail(PW_RULE);
  setBusy(true); fail('');
  try {
    if (mode === 'signin') {
      try { await enterApp(await call('/auth/v1/token?grant_type=password', { body: { email, password: pass } })); }
      catch (e) {
        if (e.code !== 'email_not_confirmed') throw e;
        await call('/auth/v1/resend', { body: { type: 'signup', email } }).catch(() => {});
        resendAt = Date.now() + 60000;
        showAuth('confirm', 'Confirm your email first. We sent you a new code.');
      }
    } else if (mode === 'signup') {
      const r = await call('/auth/v1/signup', { body: { email, password: pass } });
      if (r && r.access_token) await enterApp(r);            // only when email confirmation is switched off
      else { resendAt = Date.now() + 60000; showAuth('confirm'); }
    } else if (mode === 'confirm') {
      await enterApp(await call('/auth/v1/verify', { body: { type: 'signup', email, token: code } }));
    } else if (mode === 'forgot') {
      await call('/auth/v1/recover', { body: { email } });
      resendAt = Date.now() + 60000; showAuth('recover');
    } else if (mode === 'recover') {
      const s = await call('/auth/v1/verify', { body: { type: 'recovery', email, token: code } });
      setSession(s);
      try { await call('/auth/v1/user', { method: 'PUT', body: { password: np }, token: s.access_token }); }
      catch (e) { showAuth('newpass', friendly(e)); return; }
      await enterApp(s);
      status('Your password was changed.');
    } else if (mode === 'newpass') {
      await call('/auth/v1/user', { method: 'PUT', body: { password: np }, token: await accessToken() });
      await enterApp(null);
      status('Your password was changed.');
    }
  } catch (e) {
    $('aMsg').textContent = friendly(e);
  } finally { setBusy(false); }
};
$('aAlt').onclick = () => { email = $('aEmail').value.trim().toLowerCase(); showAuth('signup'); };
$('aForgot').onclick = () => { email = $('aEmail').value.trim().toLowerCase(); showAuth('forgot'); };
$('aBack').onclick = () => showAuth('signin');
$('aResend').onclick = async () => {
  if (busy) return;
  const wait = Math.ceil((resendAt - Date.now()) / 1000);
  if (wait > 0) return void ($('aMsg').textContent = 'You can ask for a new code in ' + wait + ' seconds.');
  setBusy(true);
  try {
    if (mode === 'confirm') await call('/auth/v1/resend', { body: { type: 'signup', email } });
    else await call('/auth/v1/recover', { body: { email } });
    resendAt = Date.now() + 60000;
    $('aMsg').textContent = 'We sent a new code. Use the newest email.';
  } catch (e) { $('aMsg').textContent = friendly(e); }
  finally { setBusy(false); }
};

async function enterApp(s) {
  if (s) setSession(s);
  if (!session) return showAuth('signin');
  $('aPass').value = $('aNew').value = $('aCode').value = '';
  stored = true;
  data = loadBook(session.user.id);
  editing = armed = null;
  $('who').textContent = session.user.email;
  $('cur').value = data.currency; $('cur').hidden = false;
  $('month').value = today().slice(0, 7);
  setType('expense'); reset(); render();
  $('auth').hidden = true; $('app').hidden = false;
  status('Syncing\u2026');
  sync();
}
function endSession(message) {
  session = null; clearTimeout(timer); data = empty();
  try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  showAuth('signin', message);
}
let outArmed = false;
$('signOut').onclick = () => {
  const n = unsynced();
  if (n && !outArmed) {
    outArmed = true;
    $('signOut').textContent = 'Tap again to sign out';
    status(n + ' change(s) have not reached the server yet and will be lost if you sign out now. Connect to the internet and tap Sync now first.');
    return;
  }
  outArmed = false; $('signOut').textContent = 'Sign out';
  const s = session;
  if (s) call('/auth/v1/logout', { token: s.access_token }).catch(() => {});
  try { if (s) localStorage.removeItem(BOOK(s.user.id)); } catch (e) {}   // nothing of this account stays on the device
  email = s ? s.user.email : email;
  endSession('You are signed out.');
};
$('syncNow').onclick = () => { backoff = 0; status('Syncing\u2026'); sync(); };

// Links in the default Supabase emails come back here with the session in the address.
async function readLink() {
  if (!location.hash || location.hash.length < 2) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  if (!p.has('access_token') && !p.has('error')) return false;
  history.replaceState(null, '', location.pathname + location.search);
  if (p.has('error')) { showAuth('signin', 'That email link is invalid or has expired. Sign in, or ask for a new code.'); return true; }
  try {
    const token = p.get('access_token');
    const user = await call('/auth/v1/user', { method: 'GET', token });
    setSession({ access_token: token, refresh_token: p.get('refresh_token'), expires_at: p.get('expires_at'), expires_in: p.get('expires_in') }, user);
    email = session.user.email;
    if (p.get('type') === 'recovery') showAuth('newpass');
    else await enterApp(null);
  } catch (e) { showAuth('signin', friendly(e)); }
  return true;
}

// ---------------------------------------------------------------- the book itself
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
    line.append(el('span', c), el('span', money(v) + ' \u00b7 ' + Math.round(v / o * 100) + '%'));
    fill.style.width = v / o * 100 + '%';
    bar.append(fill); box.append(line, bar);
    return box;
  });
  $('chart').replaceChildren(...(chart.length ? chart : [el('small', 'No expenses this month.')]));

  const q = $('search').value.trim().toLowerCase();
  const rows = inMonth.filter(r => (r.cat + ' ' + r.note).toLowerCase().includes(q))
    .sort((a, b) => b.date.localeCompare(a.date)).map(r => {
    const box = el('div', '', 'tx'), line = el('div', '', 'line'), actions = el('div', '', 'actions');
    line.append(el('span', r.cat), el('b', (r.type === 'income' ? '+' : '\u2212') + money(r.cents), r.type === 'income' ? 'in' : 'out'));
    const edit = el('button', 'Edit'), del = el('button', armed === r.id ? 'Tap again to delete' : 'Delete');
    edit.onclick = () => {
      reset(); editing = r.id; setType(r.type, r.cat);
      $('amount').value = r.cents / 100; $('date').value = r.date; $('note').value = r.note;
      $('formTitle').textContent = 'Edit record'; $('cancel').hidden = false;
      $('formTitle').scrollIntoView({ behavior: 'smooth' });
    };
    del.onclick = () => {
      if (armed !== r.id) { armed = r.id; return render(); }
      armed = null;
      data.records = data.records.filter(x => x.id !== r.id);
      if (!data.del.includes(r.id)) data.del.push(r.id);   // also covers a record whose upload is still on its way
      if (editing === r.id) reset();
      persist(); render(); schedule();
    };
    actions.append(edit, del);
    box.append(line, el('small', r.date + (r.note ? ' \u00b7 ' + r.note : '')), actions);
    return box;
  });
  $('list').replaceChildren(...(rows.length ? rows : [el('small', 'No records to show.')]));
  if (!stored) $('info').textContent = 'This browser is blocking storage, so changes that have not synced will be lost when you close the page.';
}
$('save').onclick = () => {
  const raw = $('amount').value.replace(/\s/g, '').replace(',', '.');
  const cents = Math.round(Number(raw) * 100);
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || !(cents > 0) || !Number.isSafeInteger(cents) || cents > MAX_CENTS)
    return $('msg').textContent = 'Enter an amount above zero, for example 2500 or 12.50.';
  if (!realDate($('date').value)) return $('msg').textContent = 'Choose a date between 1900 and 2200.';
  const r = { id: editing || Date.now().toString(36) + Math.random().toString(36).slice(2), type, cents, cat: $('cat').value, date: $('date').value, note: $('note').value.trim().slice(0, 120), d: 1 };
  if (!valid(r)) return $('msg').textContent = 'Check the record and try again.';
  data.records = data.records.filter(x => x.id !== r.id).concat(r);
  data.del = data.del.filter(id => id !== r.id);
  $('month').value = r.date.slice(0, 7);
  persist(); reset(); render(); schedule();
};
function shift(n) {
  const [y, m] = $('month').value.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  $('month').value = d.toISOString().slice(0, 7); render();
}
function download(filename, text, mime) {
  try {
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
  e.target.value = '';
  if (!file) return;
  try {
    if (file.size > 20e6) throw 0;
    const s = JSON.parse(await file.text());
    const good = s.records.filter(valid).map(r => ({ ...clean(r), d: 1 }));
    if (!good.length) throw 0;
    const all = new Map(data.records.concat(good).map(r => [r.id, r]));
    if (!data.records.length && CURS.includes(s.currency)) { data.currency = s.currency; data.curDirty = true; $('cur').value = s.currency; }
    const ids = new Set(good.map(r => r.id));
    data.del = data.del.filter(id => !ids.has(id));
    data.records = [...all.values()];
    persist(); render(); schedule();
    $('info').textContent = good.length + ' records restored.';
  } catch (err) { $('info').textContent = 'That file is not a MoneyBook backup.'; }
};
document.querySelectorAll('.type').forEach(b => b.onclick = () => setType(b.dataset.t));
$('cancel').onclick = () => { reset(); render(); };
$('prev').onclick = () => shift(-1);
$('next').onclick = () => shift(1);
$('month').onchange = () => { if (!$('month').value) $('month').value = today().slice(0, 7); render(); };
$('search').oninput = render;
$('cur').onchange = () => { data.currency = $('cur').value; data.curDirty = true; persist(); render(); schedule(); };

addEventListener('online', () => schedule(500));
document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(500); });
setInterval(() => { if (session && !document.hidden && !backoff) sync(); }, 60000);

// ---------------------------------------------------------------- start
(async () => {
  if (await readLink()) return;
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY));
    if (s && s.user && s.user.id && s.refresh_token) session = s;
  } catch (e) {}
  if (session) { email = session.user.email; enterApp(null); }   // works offline too: the records are on this device
  else showAuth('signin');
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
