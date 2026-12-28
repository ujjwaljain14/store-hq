// Opens a product page, finds its COD form, fills it in and (only when asked) places the order.
// Knows EasySell's form, and works out others from their field names and labels.
const { createRequire } = require("module");
const puppeteer = createRequire(process.env.LOADTEST_PUPPETEER_DIR)("puppeteer-core");

const OPEN = "#es-popup-button, .es-popup-button";
const CONTAINER = "#easysell-modal, .es-form-container, .es-form";
const SUBMIT = "#es-form-button";
// ad and analytics tags: test orders must not count as sales in your ad accounts
const TRACKERS = ["facebook.com", "facebook.net", "google-analytics.com", "googletagmanager.com", "googleadservices.com",
  "doubleclick.net", "analytics.tiktok.com", "clarity.ms", "sc-static.net", "snapchat.com", "ct.pinterest.com", "bat.bing.com"];
const EASYSELL_SERVER = "https://load.tyslo.com/"; // where EasySell's form sends its orders
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class FormError extends Error {}   // this order didn't work
class StopError extends FormError {} // no order can work: stop the test

async function until(fn, ms, every = 250) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);  // the page may be navigating
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}

// Runs in the page: marks the parts of the form with data-lt so they can be clicked and typed into.
function scan(cfg) {
  const visible = (el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none";
  };
  const find = (sel, root = document) => (sel ? [...root.querySelectorAll(sel)].find(visible) : null);
  const KINDS = [
    ["email", /e-?mail/], ["pincode", /pin ?code|\bpin\b|\bzip|postal|post ?code/],
    ["phone", /phone|mobile|whats ?app|\btel\b/], ["state", /\bstate|province/],
    ["address2", /address ?(line)? ?2|landmark|apartment|locality/], ["address", /address|street|house|flat/],
    ["city", /city|town|district/], ["last_name", /last ?name|surname/], ["first_name", /first ?name/],
    ["name", /name/],
  ];
  const kindOf = (text) => (KINDS.find(([, re]) => re.test(text)) || [])[0];
  const words = (s) => String(s || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-[\].]+/g, " ").toLowerCase();
  const fieldSel = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=radio]):not([type=checkbox]), select, textarea';

  document.querySelectorAll("[data-lt]").forEach((e) => e.removeAttribute("data-lt"));
  let box = find(cfg.container) || find(cfg.containerDefault);
  if (!box) { // another COD app: the smallest visible block with a phone and an address field
    const phone = [...document.querySelectorAll("input")].filter(visible)
      .find((i) => kindOf(words(`${i.name} ${i.id} ${i.placeholder} ${i.type}`)) === "phone");
    for (let el = phone && phone.parentElement; el && el !== document.body; el = el.parentElement) {
      if ([...el.querySelectorAll(fieldSel)].some((i) => /address|pin/.test(words(`${i.name} ${i.id} ${i.placeholder}`)))) { box = el; break; }
    }
  }
  if (!box) return null;
  const fields = {}, unknown = [];
  for (const el of [...box.querySelectorAll(fieldSel)].filter(visible)) {
    const label = (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute("aria-label") ||
      (el.closest(".es-form-group, .form-group, .field, div") || el).innerText || "";
    const custom = Object.keys(cfg.fields).find((k) => cfg.fields[k] && el.matches(cfg.fields[k]));
    const kind = custom || kindOf(words(`${el.name} ${el.id}`)) || kindOf(words(el.placeholder)) || kindOf(words(label.slice(0, 80)));
    const title = (label.trim().split("\n")[0] || el.placeholder || el.name || el.id || "?").trim().slice(0, 60);
    const must = el.required || el.getAttribute("aria-required") === "true" || /\*/.test(label.slice(0, 80) + (el.placeholder || ""));
    if (kind && !(kind in fields)) { fields[kind] = title; el.setAttribute("data-lt", kind); }
    else if (!kind && !el.value && !/quantity|qty|coupon|discount/.test(words(`${el.name} ${el.id}`))) {
      unknown.push({ title, required: must });
    }
  }
  const submit = find(cfg.submit, box) || find(cfg.submitDefault, box) || find("button[type=submit], input[type=submit]", box) ||
    [...box.querySelectorAll("button, [role=button]")].filter(visible)
      .find((b) => /order|buy|confirm|complete|cash on delivery/i.test(b.innerText));
  if (submit) submit.setAttribute("data-lt", "submit");
  return { fields, unknown, submit: submit ? (submit.innerText || submit.value || "").trim().slice(0, 60) : "" };
}

const formErrors = (page) => page.evaluate(() =>
  [...new Set([...document.querySelectorAll('[class*="error" i], [class*="invalid" i], .text-danger, [role=alert]')]
    .filter((e) => e.getBoundingClientRect().height > 1 && !/^(input|select|textarea)$/i.test(e.tagName))
    .map((e) => (e.innerText || "").trim()).filter((t) => t.length > 2 && t.length < 200))].slice(0, 5)).catch(() => []);

async function fill(page, kind, value) {
  const el = await page.$(`[data-lt="${kind}"]`);
  if (!el) return;
  const attempt = () => el.evaluate((e, v) => {
    if (e.tagName !== "SELECT") { // empty it the way typing would, so the form's own code notices
      const proto = e.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(e, "");
      e.dispatchEvent(new Event("input", { bubbles: true }));
      return false;
    }
    const norm = (s) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
    const opt = [...e.options].find((o) => norm(o.text) === norm(v)) || [...e.options].find((o) => norm(o.value) === norm(v));
    if (!opt) return e.value ? "kept" : "no option";
    e.value = opt.value;
    e.dispatchEvent(new Event("input", { bubbles: true }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }, value);
  let done = await attempt();
  // a city list can load late, after the state is picked. If the city still isn't in it, keep what the form
  // chose from the pincode
  for (let i = 0; i < 12 && (done === "no option" || done === "kept"); i++) { await sleep(250); done = await attempt(); }
  if (done === "no option") throw new FormError(`the ${kind} list has no option "${value}"`);
  if (done) return;
  await el.type(value, { delay: 15 });
}

// Without a separate last name field (EasySell often has just one, named first_name) the full name goes
// into the only name field, including the surname "Loadtest" that some tests are found by.
const valueFor = ({ fields }, kind, order) =>
  (kind === "name" || kind === "first_name") ? (fields.last_name ? order.first_name : order.name) : order[kind];

// Keeps a record of what the page sends (POST requests only, without their contents), to explain a failure.
function watch(page) {
  const log = { posts: [], order: null, refused: "", server: [] };
  const byReq = new Map();
  const isTracker = (host) => TRACKERS.some((h) => host === h || host.endsWith("." + h));
  page.on("request", (r) => {
    let u;
    try { u = new URL(r.url()); } catch { return; }
    if (r.method() !== "POST" || isTracker(u.hostname)) return;
    const e = { at: Date.now(), where: u.hostname + u.pathname, result: "no answer" };
    byReq.set(r, e);
    log.posts.push(e);
  });
  page.on("requestfailed", (r) => { const e = byReq.get(r); if (e) e.result = `failed: ${(r.failure() || {}).errorText || "unknown"}`; });
  page.on("response", async (res) => {
    const e = byReq.get(res.request());
    if (!e) return;
    e.result = `HTTP ${res.status()}`;
    if (!/\/order\/new$/.test(e.where)) return;
    const body = await res.json().catch(() => null); // EasySell's own answer to the order
    if (body && body.success === true) log.order = body.order || {};
    else if (body) log.refused = JSON.stringify(body.errors || body.message || "no reason given").slice(0, 300);
  });
  return log;
}

// What EasySell's server really answered. A page isn't told this when the server turns a request away.
function watchOrderServer(cdp, log) {
  const host = new URL(EASYSELL_SERVER).hostname, seen = new Map();
  const get = (id) => seen.get(id) || seen.set(id, {}).get(id);
  cdp.on("Network.requestWillBeSent", (e) => {
    const u = new URL(e.request.url);
    if (u.hostname !== host) return;
    const x = Object.assign(get(e.requestId), { what: `${e.request.method} ${u.pathname}` });
    if (!log.server.includes(x)) log.server.push(x);
  });
  cdp.on("Network.responseReceivedExtraInfo", (e) => {
    const h = Object.fromEntries(Object.entries(e.headers).map(([k, v]) => [k.toLowerCase(), v]));
    Object.assign(get(e.requestId), { status: e.statusCode, by: h.server, challenge: h["cf-mitigated"] });
  });
  cdp.on("Network.loadingFailed", (e) => {
    get(e.requestId).error = [e.errorText, e.blockedReason, e.corsErrorStatus && e.corsErrorStatus.corsError].filter(Boolean).join(" ");
  });
}
const serverAnswers = (page) => page.lt.server.map((x) => `${x.what}: ${[x.status && `HTTP ${x.status}`, x.by && `from ${x.by}`,
  x.challenge && `bot check: ${x.challenge}`, x.error].filter(Boolean).join(", ") || "no answer"}`);

// A fresh, visible Chrome each time, like a new shopper. EasySell's server turns headless Chrome away (HTTP 429),
// so on GitHub's servers, which have no screen, the workflow gives it a virtual one with xvfb.
async function launch() {
  return puppeteer.launch({
    executablePath: process.env.LOADTEST_CHROME || "/usr/bin/google-chrome",
    headless: false, handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false, // run.js handles Stop itself
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check"],
  });
}

// Some themes carry a "speed booster" that switches off all other scripts when the browser runs on Linux, to
// score better in Google's speed test. GitHub's servers run Linux, so the COD app would never start there.
// Finds those scripts, so the page can be loaded again without them.
const speedScripts = new Set(); // kept for the next orders of this run
async function findSpeedScripts(page, scripts) {
  const parked = await page.evaluate(() => document.querySelectorAll('script[type="text/lazyload"]').length);
  if (!parked) return false;
  const before = speedScripts.size;
  for (const res of scripts) {
    const code = await res.text().catch(() => "");
    if (code.length < 20000 && /navigator/.test(code) && /platform/.test(code) && /Linux/.test(code) && /x86_64/.test(code)) {
      speedScripts.add(res.url().split("?")[0] + "*");
    }
  }
  return speedScripts.size > before;
}

// Loads the product page, opens the COD form and fills it in.
async function openAndFill(page, plan, order, cfg) {
  const t = {};
  await page.setViewport({ width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.setUserAgent((await page.browser().userAgent()) + " storehq-load-test");
  // Blocked inside the browser, not by intercepting requests: that can leave a form's order request hanging
  const cdp = await page.target().createCDPSession();
  await cdp.send("Network.enable");
  const block = () => cdp.send("Network.setBlockedURLs", { urls: [...TRACKERS.flatMap((h) => [`*://${h}/*`, `*://*.${h}/*`]), ...speedScripts] });
  await block();
  let scripts = [];
  page.on("response", (r) => { if (r.request().resourceType() === "script" && r.ok()) scripts.push(r); });
  page.lt = watch(page);
  watchOrderServer(cdp, page.lt);
  let res;
  for (let attempt = 1; ; attempt++) {
    const t0 = Date.now();
    scripts = [];
    res = await page.goto(plan.product_url, { waitUntil: "load", timeout: 60000 });
    t.page_ms = Date.now() - t0;
    if (!res || ![429, 430, 503].includes(res.status())) {
      if (attempt < 3 && await findSpeedScripts(page, scripts)) { await block(); continue; }
      break;
    }
    if (attempt === 3) throw new FormError(`Shopify is turning this browser away (HTTP ${res.status()}, too many requests)`);
    await sleep(Math.min(Math.max(Number(res.headers()["retry-after"]) || 30, 5), 120) * 1000); // wait as long as it asks
  }
  if (res && res.status() >= 400) throw new FormError(`the product page answered HTTP ${res.status()}`);

  const scanCfg = { container: cfg.container, submit: cfg.submit_button, fields: cfg.fields || {}, containerDefault: CONTAINER, submitDefault: SUBMIT };
  const t1 = Date.now();
  const ready = async () => { const s = await page.evaluate(scan, scanCfg); return s && s.submit && Object.keys(s.fields).length >= 3 ? s : null; };
  let form = null;
  const button = await until(async () => {
    form = await ready(); // some forms sit on the page itself, with nothing to open
    if (form) return true;
    const h = await page.evaluateHandle((sels) => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== "hidden"; };
      for (const s of sels) { const e = s && [...document.querySelectorAll(s)].find(vis); if (e) return e; }
      return [...document.querySelectorAll("button, a, [role=button]")].filter(vis)
        .find((e) => /cash on delivery|\bcod\b|order now/i.test(e.innerText)) || null;
    }, [cfg.open_button, OPEN]);
    return h.asElement();
  }, 20000);
  if (!button) {
    const parked = await page.evaluate(() => document.querySelectorAll('script[type="text/lazyload"]').length).catch(() => 0);
    throw new FormError(parked ? "the theme's speed booster script switches the COD form off on GitHub's servers" : "no COD button found on the product page");
  }
  if (!form) {
    await sleep(500); // let the app attach its click handler
    await button.evaluate((e) => { e.scrollIntoView({ block: "center" }); e.click(); });
    form = await until(ready, 15000);
    if (!form) throw new FormError("the COD form didn't open, or its fields weren't recognised");
  }
  t.form_ms = Date.now() - t1;

  // pincode first: many forms fill in city and state from it, and we then overwrite those
  if (form.fields.pincode) { await fill(page, "pincode", order.pincode); await sleep(1500); }
  for (const kind of Object.keys(form.fields)) {
    if (kind === "pincode") continue;
    const value = valueFor(form, kind, order);
    if (value) await fill(page, kind, value);
  }
  await page.evaluate(() => {
    if (document.activeElement) document.activeElement.blur();
    document.querySelectorAll('input[type=checkbox][required]:not(:checked)').forEach((c) => c.click());
  });
  await sleep(500);
  return { form, timing: t };
}

// Presses the form's order button once and waits for Shopify's confirmation.
async function submit(page) {
  const startUrl = page.url(), t0 = Date.now();
  await page.$eval('[data-lt="submit"]', (b) => { b.scrollIntoView({ block: "center" }); b.click(); });
  const log = page.lt;
  const result = await until(async () => {
    if (log.refused) return { errors: [`EasySell refused the order: ${log.refused}`] };
    const text = await page.evaluate(() => document.body.innerText);
    const url = page.url();
    if (/thank[-_ ]?you|\/orders\//i.test(url.slice(new URL(url).origin.length)) ||
        /thank you for your (order|purchase)|order (is |has been )?(confirmed|placed)|your order is confirmed/i.test(text)) {
      return { ok: true, order: (text.match(/(?:order|confirmation)\s*(?:number|no\.?|id)?\s*:?\s*#\s?([A-Z0-9-]{3,})/i) || [])[1] || "" };
    }
    if (url === startUrl && /enter (the )?otp|verification code|verify your (phone|number)/i.test(text)) return { otp: true };
    if (url === startUrl && Date.now() - t0 > 3000) {
      const errors = await formErrors(page);
      if (errors.length) return { errors };
      // decline one-click upsells some COD apps show before confirming
      await page.evaluate(() => {
        const b = [...document.querySelectorAll("button, a")].find((e) => e.getBoundingClientRect().height > 1 && /^no,? thank/i.test((e.innerText || "").trim()));
        if (b) b.click();
      });
    }
    return null;
  }, 60000, 500);
  if (!result && log.order) return { status: "placed", shopify_order: String(log.order.name || log.order.order_name || ""), confirm_ms: Date.now() - t0 };
  if (!result) {
    const stuck = log.posts.filter((p) => p.at >= t0).map((p) => `${p.where} (${p.result})`);
    return { status: "unconfirmed", detail: `no confirmation within 60 seconds, so check Shopify for it. After the order button the page sent: ${stuck.slice(0, 8).join(", ") || "nothing"}` +
      (log.server.length ? `. EasySell's server: ${serverAnswers(page).join("; ")}` : "") };
  }
  if (result.otp) throw new StopError("the form asks for an OTP, which a test number can't receive");
  if (result.errors) return { status: "rejected", detail: result.errors.join(" | ") };
  return { status: "placed", shopify_order: result.order ? `#${result.order}` : "", confirm_ms: Date.now() - t0 };
}

// Can this browser reach the server that EasySell sends orders to? A plain read, so it sends no order.
async function orderServerProblem(page) {
  const unreachable = await askOrderServer(page);
  if (unreachable) return unreachable;
  const turnedAway = page.lt.server.find((x) => [403, 429, 503].includes(x.status));
  return turnedAway ? `it turns this automated browser away (HTTP ${turnedAway.status}). Ask EasySell support to allow browsers that identify as "storehq-load-test" on your store` : "";
}
const askOrderServer = (page) => page.evaluate(async (url) => {
  if (!window.EASYSELL_CONFIG) return "";
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 15000);
  try { await fetch(`${url}order/new`, { mode: "no-cors", signal: stop.signal }); return ""; }
  catch (e) { return stop.signal.aborted ? `${url} didn't answer within 15 seconds` : `${url} can't be reached (${e.message})`; }
  finally { clearTimeout(timer); }
}, EASYSELL_SERVER);

module.exports = { serverAnswers, orderServerProblem, launch, valueFor, openAndFill, submit, formErrors, sleep, FormError, StopError };
