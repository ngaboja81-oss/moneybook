// MoneyBook load test: 100 people press "Create account" in the same second,
// then everyone who got in saves records and reads them back at the same time.
// Usage: node tests/load-test.mjs [people] [tag]
// Test accounts use the reserved .invalid domain, so no real person gets an email.
// Delete them afterwards in the SQL editor:
//   delete from auth.users where email like 'loadtest+%@example.invalid';
const URL_ = 'https://kbtbisatrsjqkjqccezp.supabase.co';
const KEY = 'sb_publishable_DfqApAp2qmg4bRS6zWzmvQ_cxEisC8Q';
const N = Number(process.argv[2] || 100);
const TAG = process.argv[3] || Date.now().toString(36);
const H = { apikey: KEY, 'Content-Type': 'application/json' };

async function req(path, body, token) {
  const t = performance.now();
  try {
    const r = await fetch(URL_ + path, { method: 'POST', headers: token ? { ...H, Authorization: 'Bearer ' + token } : H, body: JSON.stringify(body) });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    return { status: r.status, ms: performance.now() - t, j, err: r.ok ? null : (j && (j.error_code || j.code || j.error)) + (j && (j.msg || j.message) ? ': ' + (j.msg || j.message) : '') };
  } catch (e) { return { status: 0, ms: performance.now() - t, err: 'network: ' + e.message }; }
}
const pct = (a, p) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(0) : '-';
function table(title, results) {
  const groups = {};
  for (const r of results) { const k = r.status + ' ' + (r.err || 'OK'); groups[k] = (groups[k] || 0) + 1; }
  const ms = results.map(r => r.ms);
  console.log('\n' + title);
  for (const [k, n] of Object.entries(groups).sort((a, b) => b[1] - a[1])) console.log('  ' + String(n).padStart(4) + ' x  HTTP ' + k.slice(0, 150));
  console.log('  time: median ' + pct(ms, .5) + ' ms, 95% ' + pct(ms, .95) + ' ms, slowest ' + pct(ms, 1) + ' ms');
}

console.log(`MoneyBook load test - ${N} sign-ups in the same second (tag ${TAG})`);
const people = Array.from({ length: N }, (_, i) => ({ email: `loadtest+${TAG}-${i}@example.invalid`, password: `Lt${TAG}x${i}Q9a` }));

// 1. Everyone presses "Create account" at the same moment.
const signups = await Promise.all(people.map(p => req('/auth/v1/signup', { email: p.email, password: p.password })));
table(`1) ${N} simultaneous sign-ups`, signups);
const inside = people.map((p, i) => ({ ...p, token: signups[i].j && signups[i].j.access_token })).filter(p => p.token);
console.log(`  -> ${inside.length} got straight into the app` + (inside.length < N ? ' (the rest must confirm their email first, or were refused)' : ''));

if (inside.length) {
  // 2. Everyone who got in saves 20 records at the same moment.
  const saves = await Promise.all(inside.map((p, i) => req('/rest/v1/rpc/save_records', {
    p_records: Array.from({ length: 20 }, (_, k) => ({ id: `r${k}`, type: k % 4 ? 'expense' : 'income', cents: (i + 1) * 100 + k, cat: k % 4 ? 'Food' : 'Salary', date: '2026-12-28', note: p.email }))
  }, p.token)));
  table(`2) ${inside.length} users each save 20 records at once`, saves);

  // 3. Everyone reads their book back at the same moment, and we check nobody sees anyone else's records.
  const reads = await Promise.all(inside.map(p => req('/rest/v1/rpc/get_book', {}, p.token)));
  table(`3) ${inside.length} users read their records at once`, reads);
  let right = 0, leaks = 0;
  reads.forEach((r, i) => {
    const recs = r.j && r.j.records || [];
    if (recs.length === 20 && recs.every(x => x.note === inside[i].email)) right++;
    if (recs.some(x => x.note !== inside[i].email)) leaks++;
  });
  console.log(`  -> ${right}/${inside.length} got exactly their own 20 records back; ${leaks} saw someone else's data`);

  // 4. One user hammers the server: 100 reads in the same second.
  const p = inside[0];
  const burst = await Promise.all(Array.from({ length: 100 }, () => req('/rest/v1/rpc/get_book', {}, p.token)));
  table('4) one user sends 100 reads in the same second (limit: 60 at once, then 1 per second)', burst);
}

// 5. Nobody can read the tables directly, even signed in.
const direct = await fetch(URL_ + '/rest/v1/records?select=*', { headers: inside[0] ? { ...H, Authorization: 'Bearer ' + inside[0].token } : H });
console.log(`\n5) direct table read: HTTP ${direct.status} (${direct.status === 401 || direct.status === 403 ? 'blocked, as it should be' : 'NOT BLOCKED'})`);
