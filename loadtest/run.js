// Store HQ load test: places test orders on your own product page through its COD form.
// Started by .github/workflows/storehq-loadtest.yml. Reads phones.txt, names.txt and addresses.csv from
// this folder, and writes results.json after every step so a stopped run still reports what it did.
const fs = require("fs"), path = require("path");
const { launch, openAndFill, valueFor, submit, formErrors, orderServerProblem, serverAnswers, sleep, StopError } = require("./cod_form");

const MAX_ORDERS = 200, MAX_HOURS = 5, MAX_PHONES = 30, MAX_FAILS_IN_A_ROW = 3;
const JITTER = 0.4; // an order moves by up to 40% of the even gap, so the gaps differ but orders never swap places
const env = process.env, out = env.LT_OUT;
const read = (f) => { try { return fs.readFileSync(path.join(env.LT_DATA || __dirname, f), "utf8").replace(/^\uFEFF/, ""); } catch { throw new Error(`loadtest/${f} is missing from the data repo`); } };
const lines = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function number(text, label, low, high) {
  const v = Number(text);
  if (!String(text).trim() || !(v >= low && v <= high)) throw new Error(`${label} must be between ${low} and ${high}`);
  return v;
}

function phones(text) {
  const list = [];
  for (const part of lines(text).join(",").split(/[,;]+/).map((p) => p.trim()).filter(Boolean)) {
    const n = part.replace(/[\s()-]/g, "").replace(/^(\+?91|0)(?=\d{10}$)/, "");
    // not printed in full: this ends up in the run's log
    if (!/^[6-9]\d{9}$/.test(n)) throw new Error(`phones.txt: number ${list.length + 1} (…${part.slice(-3)}) is not a 10-digit Indian mobile number`);
    if (!list.includes(n)) list.push(n);
  }
  if (!list.length) throw new Error("phones.txt has no numbers yet. Add yours, separated by commas");
  if (list.length > MAX_PHONES) throw new Error(`phones.txt has ${list.length} numbers; the limit is ${MAX_PHONES}`);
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

// Phone numbers and addresses take turns, addresses starting at a random row; names are picked at random.
function buildOrders(count, hours) {
  const own = phones(read("phones.txt")), names = lines(read("names.txt")), places = addresses(read("addresses.csv"));
  if (!names.length) throw new Error("names.txt has no names");
  const from = Math.floor(Math.random() * places.length), gap = (hours * 3600) / count;
  return Array.from({ length: count }, (_, i) => {
    const place = places[(from + i) % places.length], name = pick(names), [first, ...rest] = name.split(/\s+/);
    return {
      n: i + 1, due_s: i ? Math.round(gap * (i + 0.5 + (Math.random() * 2 - 1) * JITTER)) : 0,
      name, first_name: first, last_name: rest.join(" ") || first, phone: own[i % own.length], email: `loadtest-${env.LT_ID}-${i + 1}@example.com`,
      address: place.address, address2: place.city, city: place.city, state: place.state, pincode: place.pincode,
    };
  });
}

const result = { id: env.LT_ID, mode: env.LT_MODE, product_url: env.LT_URL, started: Date.now(), finished: null, asked: 0, stopped: "", check: null, orders: [] };
const save = () => fs.writeFileSync(path.join(out, "results.json"), JSON.stringify(result, null, 1) + "\n");
const shot = (page, name) => page.screenshot({ path: path.join(out, name) }).catch(() => {});

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => {
  if (stopping) return;
  stopping = true;
  const last = result.orders.at(-1);
  if (last && last.status === "submitting") Object.assign(last, { status: "unconfirmed", detail: "stopped just after the order button was pressed, so check Shopify for it" });
  result.stopped = "you stopped it"; result.finished = Date.now(); save();
  process.exit(143);
});

// Fills in the form and reports what it saw, without pressing the order button.
async function check(plan, order) {
  const browser = await launch();
  const page = await browser.newPage();
  try {
    const { form, timing } = await openAndFill(page, plan, order, {});
    const warnings = (await formErrors(page)).map((e) => `The form shows: “${e}”`);
    const problem = await orderServerProblem(page);
    if (problem) warnings.unshift(`EasySell's order server: ${problem}`);
    for (const u of form.unknown) if (u.required) warnings.push(`Required field not recognised: “${u.title}”`);
    for (const k of ["phone", "address"]) if (!form.fields[k]) warnings.push(`No ${k} field found`);
    result.check = { ...timing, button: form.submit, warnings, server: serverAnswers(page),
      fields: Object.entries(form.fields).map(([k, title]) => [title, valueFor(form, k, order)]) };
  } finally {
    await shot(page, "form.png");
    await browser.close().catch(() => {});
  }
}

async function placeOne(plan, order, first) {
  const { name, phone, address, city, state, pincode } = order;
  const row = { n: order.n, at: Date.now(), status: "filling", shopify_order: "", name, phone, address, city, state, pincode, detail: "" };
  let browser, page, stop = false;
  try {
    browser = await launch();
    page = await browser.newPage();
    const { timing } = await openAndFill(page, plan, order, {});
    const problem = first && await orderServerProblem(page);
    if (problem) throw new StopError(`EasySell's order server: ${problem}`);
    Object.assign(row, timing, { status: "submitting", at: Date.now() });
    result.orders.push(row); save(); // noted before the button is pressed, so no order goes unreported
    Object.assign(row, await submit(page));
  } catch (e) {
    stop = e instanceof StopError;
    Object.assign(row, { status: row.status === "submitting" && !stop ? "unconfirmed" : "failed", detail: e.message });
    if (!result.orders.includes(row)) result.orders.push(row);
  } finally {
    if (page && row.status !== "placed") await shot(page, `problem-${order.n}.png`);
    if (browser) await browser.close().catch(() => {});
  }
  save();
  return { row, stop };
}

async function place(plan, orders) {
  let fails = 0;
  for (const [i, order] of orders.entries()) {
    const due = result.started + order.due_s * 1000;
    if (due > Date.now()) await sleep(due - Date.now());
    const { row, stop } = await placeOne(plan, order, i === 0);
    console.log(`Order ${order.n} of ${orders.length}: ${row.status} ${row.shopify_order} ${row.detail}`);
    fails = row.status === "placed" ? 0 : fails + 1;
    if (stop || (i === 0 && fails) || fails >= MAX_FAILS_IN_A_ROW) {
      throw new Error(`${i === 0 ? "the first order" : fails === 1 ? "an order" : `${fails} orders in a row`} did not go through: ${row.detail}`);
    }
  }
}

(async () => {
  save();
  if (Number(env.GITHUB_RUN_ATTEMPT || 1) > 1) throw new Error("re-running would place the same orders again. Start a new test from Store HQ");
  const place_ = env.LT_MODE === "place";
  if (!place_ && env.LT_MODE !== "check") throw new Error("mode must be check or place");
  const count = place_ ? number(env.LT_ORDERS, "Number of orders", 1, MAX_ORDERS) : 1;
  if (!Number.isInteger(count)) throw new Error("Number of orders must be a whole number");
  const hours = place_ ? number(env.LT_HOURS, "Hours", 0, MAX_HOURS) : 0;
  const url = new URL(env.LT_URL);
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("the product link must start with https://");
  if (!/\/products\/[^/]+/.test(url.pathname)) throw new Error("the link must be a product page: https://your-store/products/your-product");
  const orders = buildOrders(count, hours), plan = { product_url: env.LT_URL };
  result.asked = place_ ? count : 0;
  if (place_) await place(plan, orders);
  else {
    await check(plan, orders[0]);
    console.log(result.check.warnings.length ? "Needs a look: " + result.check.warnings.join("; ") : "The form filled in cleanly. Nothing was ordered.");
  }
})().catch((e) => { result.stopped = e.message; console.error(`Stopped: ${e.message}`); process.exitCode = 1; })
  .finally(() => { result.finished = Date.now(); save(); });
