// Store HQ load test: places test orders through product pages' own COD forms, a small batch at a time.
// Started by .github/workflows/storehq-loadtest.yml, which wakes every few hours while tests are pending.
//   tests/<id>.json    a pending test, written by Store HQ. Deleting it stops the test.
//   results/<id>.json  what a test has done so far, written only by this script.
// Commands: pending (is there anything to do?), run, finish (save what happened, tidy up; also after a crash or Stop).
const fs = require("fs"), path = require("path");

const MAX_ORDERS = 5000, MAX_FAILS_IN_A_ROW = 3;
const MIN_BETWEEN_RUNS = 3600e3;  // a scheduled run skips a test that already had a batch in the last hour
const MAX_RUN = 330 * 60e3;       // GitHub ends the job at 350 minutes: leave the rest for the next run
const env = process.env, out = env.LT_OUT, data = env.LT_DATA || __dirname;
const MINUTE = Number(env.LT_MINUTE_MS) || 60e3; // shortened by tests only
const read = (f) => { try { return fs.readFileSync(path.join(data, f), "utf8").replace(/^\uFEFF/, ""); } catch { throw new Error(`loadtest/${f} is missing from the data repo`); } };
const lines = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const landmarks = () => { try { return lines(read("landmarks.txt")); } catch { return []; } }; // optional: without it the landmark stays empty
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

function phones(text) {
  const list = [];
  for (const part of lines(text).join(",").split(/[,;]+/).map((p) => p.trim()).filter(Boolean)) {
    const n = part.replace(/[\s()-]/g, "").replace(/^(\+?91|0)(?=\d{10}$)/, "");
    // not printed in full: this ends up in the run's log
    if (!/^[6-9]\d{9}$/.test(n)) throw new Error(`phones.txt: number ${list.length + 1} (…${part.slice(-3)}) is not a 10-digit Indian mobile number`);
    if (!list.includes(n)) list.push(n);
  }
  if (!list.length) throw new Error("phones.txt has no numbers yet. Add yours, separated by commas");
  return list;
}

function csvRow(line) {
  return [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1].trim().replace(/^"([\s\S]*)"$/, "$1").replace(/""/g, '"').trim());
}
function addresses(text) {
  const [head, ...rows] = lines(text);
  const cols = csvRow(head || "").map((c) => c.toLowerCase());
  for (const c of ["address", "pincode", "city", "state"]) if (!cols.includes(c)) throw new Error(`addresses.csv: the first line must be address,pincode,city,state`);
  const list = rows.map((row, i) => {
    const cells = csvRow(row), a = Object.fromEntries(cols.map((c, k) => [c, cells[k] || ""]));
    if (!a.address || !a.city || !a.state || !/^\d{6}$/.test(a.pincode)) throw new Error(`addresses.csv: address ${i + 1} needs an address, a 6-digit pincode, a city and a state. Put quotes around an address that has commas`);
    return a;
  });
  if (!list.length) throw new Error("addresses.csv has no addresses");
  return list;
}

/* ---------- the data repo, through GitHub's API ---------- */
async function api(method, sub, body) {
  for (let attempt = 1; ; attempt++) {
    let r, error;
    try {
      r = await fetch(`${env.GITHUB_API_URL || "https://api.github.com"}/repos/${env.GITHUB_REPOSITORY}${sub}`, {
        method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000),
        headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "storehq" } });
      if (r.ok) return r.status === 204 ? {} : await r.json();
      if (r.status === 404) return null;
      error = new Error(`GitHub answered HTTP ${r.status} to ${method} ${sub.split("?")[0]}`);
      if (r.status < 500 && ![409, 429].includes(r.status)) throw Object.assign(error, { final: true });
    } catch (e) { if (e.final) throw e; error = e; }
    if (attempt === 5) throw error;
    await new Promise((ok) => setTimeout(ok, attempt * 1000));
  }
}
const branch = env.GITHUB_REF_NAME || "main", ref = `?ref=${encodeURIComponent(branch)}`;
const file = (p) => `/contents/loadtest/${p}`;
async function put(p, text, message) {
  const old = await api("GET", file(p) + ref);
  await api("PUT", file(p), { message: `${message} [skip ci]`, branch, content: Buffer.from(text).toString("base64"), ...(old ? { sha: old.sha } : {}) });
}
async function remove(p, message) {
  const old = await api("GET", file(p) + ref);
  if (old) await api("DELETE", file(p), { message: `${message} [skip ci]`, branch, sha: old.sha });
}

/* ---------- tests and their results ---------- */
const FAILED = ["failed", "rejected", "unconfirmed"];
const statePath = (id) => path.join(out, "state", `${id}.json`);
const save = (r) => { fs.mkdirSync(path.join(out, "state"), { recursive: true }); fs.writeFileSync(statePath(r.id), JSON.stringify(r, null, 1) + "\n"); };
const rowsOf = (r, url) => r.orders.filter((o) => o.url === url);
const isDone = (r) => r.pages.every((p) => p.stopped || rowsOf(r, p.url).length >= p.total);

function checkUrl(text) {
  let u; try { u = new URL(text); } catch { throw new Error(`“${text}” is not a link`); }
  if (u.protocol !== "https:" && u.hostname !== "localhost") throw new Error(`the link must start with https:// (${text})`);
  if (!/\/products\/[^/]+/.test(u.pathname)) throw new Error(`not a product page: ${text}`);
  return text;
}
function range(v, label, low, high, whole) {
  if (typeof v !== "number" || !(v >= low && v <= high) || (whole && !Number.isInteger(v))) throw new Error(`${label} must be ${whole ? "a whole number " : ""}from ${low} to ${high}`);
  return v;
}

// The tests this run should send a batch for, joined with what they did before.
function pendingTests() {
  const dir = path.join(data, "tests"), only = env.LT_ID;
  const ids = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{13}-[a-z0-9]{4,12}\.json$/.test(f)).map((f) => f.slice(0, -5)).sort() : [];
  const list = [];
  for (const id of ids) {
    if (only && id !== only) continue; // started from Store HQ: leave the other tests to their own schedule
    const old = path.join(data, "results", `${id}.json`);
    const r = fs.existsSync(old) ? json(old) : { id, mode: "place", started: Date.now(), last_run: 0, finished: null, stopped: "", from: null, pages: [], orders: [] };
    if (!only && Date.now() - r.last_run < MIN_BETWEEN_RUNS) continue;
    try {
      const t = json(path.join(dir, `${id}.json`));
      if (!Array.isArray(t.pages) || !t.pages.length) throw new Error("the test has no product pages");
      const urls = [...new Set(t.pages.map(checkUrl))];
      range(t.total, "Orders per page", 1, MAX_ORDERS, true); range(t.batch, "Orders per page in each run", 1, 100, true); range(t.gap, "Wait", 0.5, 10);
      if (urls.length * t.total > MAX_ORDERS) throw new Error(`a test can have at most ${MAX_ORDERS} orders in all`);
      r.batch = t.batch; r.gap = t.gap; r.asked = urls.length * t.total;
      if (!r.pages.length) r.pages = urls.map((url) => ({ url, total: t.total, stopped: "" }));
    } catch (e) { r.stopped = e.message; }
    list.push(r);
  }
  return list;
}

/* ---------- commands ---------- */
let stopping = false;
const shot = (page, name) => page.screenshot({ path: path.join(out, name) }).catch(() => {});

function pending() {
  const go = env.LT_MODE === "check" || pendingTests().length > 0;
  console.log(go ? "There is something to do." : "Nothing to send now.");
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `go=${go}\n`);
}

// Fills in each page's form and reports what it saw, without pressing the order button.
async function check() {
  const result = { id: env.LT_ID, mode: "check", started: Date.now(), finished: null, stopped: "", checks: [], orders: [] };
  save(result);
  try { await checkPages(result); } catch (e) { result.stopped = e.message; save(result); throw e; }
}
async function checkPages(result) {
  const form_ = require("./cod_form");
  const urls = [...new Set(String(env.LT_PAGES || "").split(/\s+/).filter(Boolean))];
  const own = phones(read("phones.txt")), place = pick(addresses(read("addresses.csv"))), names = lines(read("names.txt"));
  if (!urls.length) throw new Error("no product pages to check");
  for (const url of urls) {
    const c = { url, warnings: [], fields: [] };
    let browser, page;
    try {
      checkUrl(url);
      const order = person(place, own[0], pick(names), pick(landmarks()), `${env.LT_ID}-0`);
      browser = await form_.launch(); page = await browser.newPage();
      const { form, timing } = await form_.openAndFill(page, { product_url: url }, order, {});
      c.warnings = (await form_.formErrors(page)).map((e) => `The form shows: “${e}”`);
      const problem = await form_.orderServerProblem(page);
      if (problem) c.warnings.unshift(`EasySell's order server: ${problem}`);
      for (const u of form.unknown) if (u.required) c.warnings.push(`Required field not recognised: “${u.title}”`);
      for (const k of ["phone", "address"]) if (!form.fields[k]) c.warnings.push(`No ${k} field found`);
      Object.assign(c, timing, { button: form.submit, fields: Object.entries(form.fields).map(([k, title]) => [title, form_.valueFor(form, k, order)]) });
    } catch (e) { c.warnings.push(e.message); }
    if (page) await shot(page, `form-${urls.indexOf(url) + 1}.png`);
    if (browser) await browser.close().catch(() => {});
    result.checks.push(c); save(result);
    console.log(`${url}: ${c.warnings.join("; ") || "the form filled in cleanly, nothing was ordered"}`);
  }
}

function person(place, phone, name, landmark, ref) {
  const [first, ...rest] = name.split(/\s+/);
  return { name, first_name: first, last_name: rest.join(" ") || first, phone, email: `loadtest-${ref}@example.com`,
    address: place.address, address2: landmark || "", city: place.city, state: place.state, pincode: place.pincode };
}

// Reserves this run's batch in the results file before any order is placed. If this run dies without reporting,
// the next one counts these as used, so a crash can never lead to more orders than you asked for.
function reserve(r) {
  for (const o of r.orders) {
    if (["planned", "submitting"].includes(o.status)) Object.assign(o, { status: "unconfirmed", at: o.at || r.last_run, detail: "the run ended before it could report on this order, so check Shopify for it" });
  }
  r.last_run = Date.now();
  const open = r.pages.filter((p) => !p.stopped).map((p) => ({ p, left: Math.min(r.batch, p.total - rowsOf(r, p.url).length) }));
  let n = Math.max(0, ...r.orders.map((o) => o.n));
  const plan = [];
  for (let i = 0; i < r.batch; i++) for (const { p, left } of open) if (i < left) { // pages take turns
    const row = { n: ++n, url: p.url, status: "planned", at: 0 };
    r.orders.push(row); plan.push({ r, p, row });
  }
  return plan;
}

async function placeOne(form_, { r, p, row }, lists) {
  const { own, names, places, landmarks: marks } = lists, i = row.n - 1; // carries on through the lists from run to run
  const order = person(places[(r.from + i) % places.length], own[i % own.length], pick(names), pick(marks), `${r.id}-${row.n}`);
  const { name, phone, address, address2: landmark, city, state, pincode } = order;
  Object.assign(row, { at: Date.now(), status: "filling", shopify_order: "", name, phone, address, landmark, city, state, pincode, detail: "" });
  let browser, page, stop = false;
  try {
    browser = await form_.launch(); // a new Chrome for every order, closed before the next one
    page = await browser.newPage();
    const { timing } = await form_.openAndFill(page, { product_url: p.url }, order, {});
    const problem = rowsOf(r, p.url)[0] === row && await form_.orderServerProblem(page);
    if (problem) throw new form_.StopError(`EasySell's order server: ${problem}`);
    Object.assign(row, timing, { status: "submitting", at: Date.now() });
    save(r); // noted before the button is pressed, so no order goes unreported
    Object.assign(row, await form_.submit(page));
  } catch (e) {
    stop = e instanceof form_.StopError;
    Object.assign(row, { status: row.status === "submitting" && !stop ? "unconfirmed" : "failed", detail: e.message });
  }
  if (page && row.status !== "placed") await shot(page, `problem-${r.id}-${row.n}.png`);
  if (browser) await browser.close().catch(() => {});
  console.log(`Order ${row.n}, ${p.url}: ${row.status} ${row.shopify_order || ""} ${row.detail || ""}`);
  // A page that doesn't work is dropped from the test; the other pages carry on
  const sent = rowsOf(r, p.url).filter((o) => o.status !== "planned"), tail = sent.slice(-MAX_FAILS_IN_A_ROW);
  if (row.status !== "placed" && (stop || sent.length === 1 || (tail.length === MAX_FAILS_IN_A_ROW && tail.every((o) => FAILED.includes(o.status))))) {
    p.stopped = `${sent.length === 1 ? "the first order" : stop ? "an order" : `${MAX_FAILS_IN_A_ROW} orders in a row`} did not go through: ${row.detail}`;
  }
  save(r);
}

async function run() {
  const t0 = Date.now(), tests = pendingTests();
  let plan = [];
  for (const r of tests) { if (!r.stopped) plan.push(...reserve(r)); save(r); }
  if (!plan.length) return;
  let lists;
  try {
    lists = { own: phones(read("phones.txt")), names: lines(read("names.txt")), places: addresses(read("addresses.csv")), landmarks: landmarks() };
    if (!lists.names.length) throw new Error("names.txt has no names");
  } catch (e) { for (const r of tests) { r.stopped = r.stopped || e.message; save(r); } throw e; } // shown in Store HQ; ends these tests
  for (const r of tests) {
    if (r.from === null) r.from = Math.floor(Math.random() * lists.places.length);
    save(r);
    await put(`results/${r.id}.json`, fs.readFileSync(statePath(r.id), "utf8"), `Load test ${r.id}: sending a batch`);
  }
  // In rounds: one order on each page, then the wait, then the next round. A page never gets two orders in a row
  const form_ = require("./cod_form"), sent = new Set(); // pages that had their order this round
  while (plan.length && !stopping) {
    let next = plan.find((x) => !sent.has(x.p.url)), wait = 0;
    if (!next) { // round complete
      next = plan[0]; sent.clear();
      wait = next.r.gap * MINUTE * (0.9 + Math.random() * 0.2); // waits vary a little
    }
    if (Date.now() + wait - t0 > MAX_RUN) { console.log("Out of time. The rest go out in the next run."); break; }
    if (wait) await form_.sleep(wait);
    // Stop in Store HQ deletes the test's file
    const gone = await api("GET", file(`tests/${next.r.id}.json`) + ref).then((f) => f === null, () => false);
    if (gone) { console.log(`Test ${next.r.id} was stopped.`); plan = plan.filter((x) => x.r !== next.r); continue; }
    plan.splice(plan.indexOf(next), 1);
    sent.add(next.p.url);
    await placeOne(form_, next, lists);
    if (next.p.stopped) plan = plan.filter((x) => x.p !== next.p);
  }
}

// Saves the results, removes finished tests, and turns the schedule off when nothing is left, so it costs nothing.
async function finish() {
  const dir = path.join(out, "state");
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const r = json(path.join(dir, f));
    r.orders = r.orders.filter((o) => !["planned", "filling"].includes(o.status)); // never tried: they stay in the queue
    for (const o of r.orders) if (o.status === "submitting") Object.assign(o, { status: "unconfirmed", detail: "stopped just after the order button was pressed, so check Shopify for it" });
    const done = r.mode === "check" || r.stopped || isDone(r);
    if (done) r.finished = Date.now();
    await put(`results/${r.id}.json`, JSON.stringify(r, null, 1) + "\n", `Load test ${r.id}: ${done ? "finished" : "batch sent"}`);
    if (done && r.mode !== "check") await remove(`tests/${r.id}.json`, `Load test ${r.id}: finished`);
  }
  const left = async () => ((await api("GET", file("tests") + ref)) || []).filter((f) => f.name.endsWith(".json")).length;
  if (await left()) return console.log("Tests are still pending, so the schedule stays on.");
  await api("PUT", "/actions/workflows/storehq-loadtest.yml/disable");
  if (await left()) await api("PUT", "/actions/workflows/storehq-loadtest.yml/enable"); // one was added just now
  else console.log("Nothing is pending. The schedule is off until you start another test.");
}

// Cancelled on GitHub: what happened is on disk already, and "finish" saves it.
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => { stopping = true; process.exit(143); });

(async () => {
  const command = { pending, finish, run: env.LT_MODE === "check" ? check : run }[process.argv[2]];
  if (!command) throw new Error("use: run.js pending | run | finish");
  await command();
})().catch((e) => { console.error(`Stopped: ${e.message}`); process.exitCode = 1; });
