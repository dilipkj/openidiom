// The Open Idiom browser check. Run it with: node openidiom-check.mjs --help

// packages/check/src/cli.ts
import { relative, resolve } from "node:path";

// packages/check/src/check.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join as join2 } from "node:path";

// packages/check/src/chrome.ts
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
var SetupError = class extends Error {
};
function runs(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function fromPlaywright(env, platform) {
  const home = env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0" ? env.PLAYWRIGHT_BROWSERS_PATH : platform === "darwin" ? join(homedir(), "Library/Caches/ms-playwright") : platform === "win32" ? join(env.LOCALAPPDATA ?? homedir(), "ms-playwright") : join(homedir(), ".cache/ms-playwright");
  let found;
  try {
    found = readdirSync(home).filter((n) => /^chromium-\d+$/.test(n)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  } catch {
    return [];
  }
  const inside = [
    "chrome-linux64/chrome",
    "chrome-linux/chrome",
    "chrome-win64/chrome.exe",
    "chrome-win/chrome.exe",
    ...["chrome-mac-arm64", "chrome-mac-x64", "chrome-mac"].flatMap((d) => [`${d}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, `${d}/Chromium.app/Contents/MacOS/Chromium`])
  ];
  return found.flatMap((n) => inside.map((f) => join(home, n, f)));
}
function findChrome(env = process.env, platform = process.platform) {
  const named = env.CHROME_PATH;
  if (named) {
    if (!runs(named)) throw new SetupError(`CHROME_PATH is ${named}, and there is no program there.`);
    return named;
  }
  const places = [];
  if (platform === "darwin") {
    for (const app of ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser", "Google Chrome Canary"]) {
      for (const at of ["/Applications", join(homedir(), "Applications")]) places.push(`${at}/${app}.app/Contents/MacOS/${app}`);
    }
  } else if (platform === "win32") {
    for (const at of [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]) {
      if (at) places.push(join(at, "Google/Chrome/Application/chrome.exe"), join(at, "Microsoft/Edge/Application/msedge.exe"), join(at, "Chromium/Application/chrome.exe"));
    }
  } else {
    for (const dir of (env.PATH ?? "").split(":").filter(Boolean)) {
      for (const name of ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]) places.push(join(dir, name));
    }
  }
  return [...places, ...fromPlaywright(env, platform)].find(runs) ?? null;
}
var CALL_MS = 3e4;
async function openChrome(file, opts = {}) {
  const profile = mkdtempSync(join(tmpdir(), "openidiom-check-"));
  const args = [
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--mute-audio",
    "--password-store=basic",
    "--use-mock-keychain",
    ...opts.visible ? [] : ["--headless=new", "--hide-scrollbars"],
    // Chrome refuses to start its sandbox for the root user, which is who runs things in most containers.
    ...process.getuid?.() === 0 ? ["--no-sandbox"] : [],
    "about:blank"
  ];
  const child = spawn(file, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const to = child.stdio[3];
  const from = child.stdio[4];
  const waiting = /* @__PURE__ */ new Map();
  const listeners = /* @__PURE__ */ new Map();
  let next = 1;
  let gone = false;
  const over = (why) => {
    gone = true;
    for (const w of waiting.values()) w.no(new SetupError(why));
    waiting.clear();
  };
  child.once("error", (e) => over(`The browser did not start: ${e.message}`));
  const exited = new Promise((done) => child.once("close", () => {
    over("The browser closed before the check was done.");
    done();
  }));
  to.on("error", () => void 0);
  from.on("error", () => void 0);
  let parts = [];
  from.on("data", (chunk) => {
    let at = 0;
    for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, at)) {
      const text = Buffer.concat([...parts, chunk.subarray(at, end)]).toString("utf8");
      parts = [];
      at = end + 1;
      const msg = JSON.parse(text);
      if (msg.id !== void 0) {
        const w = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) w?.no(new Error(msg.error.message));
        else w?.ok(msg.result);
      } else if (msg.method) {
        for (const fn of listeners.get(msg.sessionId ?? "")?.get(msg.method) ?? []) fn(msg.params ?? {});
      }
    }
    if (at < chunk.length) parts.push(chunk.subarray(at));
  });
  function call(method, params = {}, sessionId) {
    if (gone) return Promise.reject(new SetupError("The browser is closed."));
    const id = next++;
    return new Promise((ok, no) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        no(new Error(`The browser did not answer ${method}.`));
      }, CALL_MS);
      waiting.set(id, {
        ok: (v) => {
          clearTimeout(timer);
          ok(v);
        },
        no: (e) => {
          clearTimeout(timer);
          no(e);
        }
      });
      to.write(`${JSON.stringify({ id, method, params, ...sessionId ? { sessionId } : {} })}\0`);
    });
  }
  async function close() {
    if (!gone) await Promise.race([call("Browser.close").catch(() => void 0), new Promise((r) => setTimeout(r, 2e3).unref())]);
    const late = setTimeout(() => child.kill("SIGKILL"), 2e3);
    if (child.pid !== void 0) await exited;
    clearTimeout(late);
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
  let version;
  try {
    version = (await call("Browser.getVersion")).product.replace(/^Headless/, "").replace("/", " ");
  } catch (e) {
    await close();
    throw e;
  }
  return {
    version,
    close,
    async tab() {
      const { browserContextId } = await call("Target.createBrowserContext");
      const { targetId } = await call("Target.createTarget", { url: "about:blank", browserContextId });
      const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
      const mine = /* @__PURE__ */ new Map();
      listeners.set(sessionId, mine);
      return {
        send: (method, params) => call(method, params, sessionId),
        on: (method, fn) => {
          mine.set(method, [...mine.get(method) ?? [], fn]);
        },
        close: async () => {
          listeners.delete(sessionId);
          await call("Target.disposeBrowserContext", { browserContextId }).catch(() => void 0);
        }
      };
    }
  };
}

// packages/check/src/page.ts
function look() {
  const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  let root = null;
  for (const host of document.querySelectorAll("[data-openidiom-ui]")) {
    if (host.shadowRoot?.querySelector('.dock input[aria-label="Ask Open Idiom"]')) root = host.shadowRoot;
  }
  const dock = root?.querySelector(".dock") ?? null;
  const orb = [...root?.querySelectorAll("button") ?? []].find((b) => /^(Ask|Close) (Open Idiom|OpenIdiom)$/.test(b.getAttribute("aria-label") ?? "")) ?? null;
  const card = root?.querySelector("[role=alertdialog]") ?? null;
  const marked = [];
  const all = globalThis.CSS?.highlights?.get("openidiom-hl");
  for (const range of all ?? []) {
    const r = range.getBoundingClientRect();
    const shown = r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    marked.push({ text: clean(range.toString()), onScreen: shown });
  }
  const view = document.querySelector("[data-openidiom-slate]");
  const heading = [...document.querySelectorAll('h1,[role=heading][aria-level="1"]')].find((h) => h.getClientRects().length && !h.closest("[data-openidiom-ui]"));
  return {
    bar: !!root,
    orb: orb ? box(orb) : null,
    open: /^Close /.test(orb?.getAttribute("aria-label") ?? ""),
    busy: dock?.dataset.busy === "true",
    by: clean(root?.querySelector("#mode")?.textContent).replace(/^Answering: /, ""),
    said: clean([...root?.querySelectorAll(".cap .m .w") ?? []].map((w) => w.textContent).join("")),
    marked,
    card: card && !card.hidden ? clean((card.querySelector(".title") ?? card).textContent).slice(0, 200) : "",
    view: view ? clean(view.shadowRoot?.querySelector("h1")?.textContent ?? "A custom view") : "",
    place: `${location.pathname}${location.hash.replace(/=.*/, "")} ${clean(heading?.textContent).slice(0, 80)}`.trim(),
    password: !![...document.querySelectorAll("input[type=password]")].find((i) => i.getClientRects().length),
    width: innerWidth,
    height: innerHeight
  };
}
function focusField() {
  for (const host of document.querySelectorAll("[data-openidiom-ui]")) {
    const field = host.shadowRoot?.querySelector('.dock input[aria-label="Ask Open Idiom"]');
    if (!field || field.closest("[inert]")) continue;
    field.focus({ preventScroll: true });
    field.select();
    return host.shadowRoot.activeElement === field;
  }
  return false;
}
function pickSentence() {
  const clean = (s) => s.replace(/\s+/g, " ").trim();
  const off = "nav,header,footer,aside,button,a,label,select,textarea,script,style,noscript,template,[hidden],[inert],[aria-hidden=true],[data-private],[data-openidiom=off],[data-openidiom-ui],[contenteditable=true]";
  const from = document.querySelector("main,[role=main],[data-openidiom-read]") ?? document.body;
  const whole = clean(from.innerText ?? "").toLowerCase();
  const found = [];
  for (const el of from.querySelectorAll("p,li,td,dd,blockquote,[data-openidiom-passage],div,span")) {
    if (found.length > 200) break;
    if (el.closest(off) || el.querySelector(off) || el.querySelector("p,li,td,dd,div,table,ul") || !el.getClientRects().length) continue;
    const text = clean(el.innerText).split(new RegExp("(?<=[.!?])\\s+(?=\\p{Lu})", "u"))[0];
    const words = text.split(" ").length;
    if (words < 4 || words > 30 || text.length > 220 || whole.split(text.toLowerCase()).length !== 2) continue;
    found.push({ text, score: (/\d/.test(text) ? 2 : 0) + (words >= 6 && words <= 18 ? 1 : 0) });
  }
  return found.sort((a, b) => b.score - a.score)[0]?.text ?? "";
}
async function keysInPage() {
  const shaped = /\b(?:sk-ant-[\w-]{20,}|sk-proj-[\w-]{20,}|sk-[A-Za-z0-9]{40,}|AIza[\w-]{35}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,})/;
  const hits = [];
  if (shaped.test(document.documentElement.outerHTML)) hits.push("the page itself");
  const files = [...new Set(performance.getEntriesByType("resource").map((e) => e.name))].filter((u) => u.startsWith(`${location.origin}/`) && /\.(?:[cm]?[jt]sx?|json)(?:$|\?)|\/@/.test(u)).slice(0, 300);
  await Promise.all(files.map(async (u) => {
    try {
      const text = await (await fetch(u, { cache: "force-cache" })).text();
      if (shaped.test(text)) hits.push(new URL(u).pathname);
    } catch {
    }
  }));
  return hits;
}

// packages/check/src/check.ts
var SIZES = {
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
  phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
};
var BAR_MS = 15e3;
var SIGN_IN_MS = 5 * 6e4;
var DEMO_SERVER = /^openidiom-production-[a-z0-9]+\.up\.railway\.app$/;
var wait = (ms) => new Promise((r) => setTimeout(r, ms));
function sameWords(all, part) {
  const plain = (s) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const want = plain(part);
  return !!want && ` ${plain(all)} `.includes(` ${want} `);
}
async function inPage(tab, fn) {
  const res = await tab.send("Runtime.evaluate", { expression: `(${String(fn)})()`, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  return res.result.value;
}
async function see(tab) {
  for (let i = 0; ; i++) {
    try {
      return await inPage(tab, look);
    } catch (e) {
      if (i >= 20 || e instanceof SetupError) throw e;
      await wait(100);
    }
  }
}
async function until(tab, ms, ok) {
  const end = Date.now() + ms;
  for (; ; ) {
    const s = await see(tab);
    if (ok(s) || Date.now() > end) return s;
    await wait(80);
  }
}
async function click(tab, x, y) {
  await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (const type of ["mousePressed", "mouseReleased"]) await tab.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
}
async function key(tab, name) {
  const code = name === "Enter" ? 13 : 27;
  const base = { key: name, code: name, windowsVirtualKeyCode: code };
  await tab.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...name === "Enter" ? { text: "\r" } : {} });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
function judge(before, after, expect, timedOut) {
  const lost = after.marked.find((m) => !m.onScreen);
  const moved = after.place !== before.place;
  if (expect.kind === "nothing") {
    if (after.marked.length) return `It marked "${after.marked[0].text}", and nothing here should answer this.`;
    return after.said ? void 0 : "It said nothing. It should say that it cannot find an answer.";
  }
  if (expect.kind === "card") return after.card ? void 0 : "No approval card opened.";
  if (lost) return `It marked "${lost.text}", which is not on screen.`;
  if (expect.kind === "words") {
    const all = [...after.marked.map((m) => m.text), after.said, after.view, after.card, moved ? after.place : ""];
    if (all.some((t) => sameWords(t, expect.text))) return void 0;
    return `"${expect.text}" is not in what it marked or said.`;
  }
  if (after.marked.length || after.view || after.card || moved) return void 0;
  return timedOut && !after.said ? "No answer came in time." : "It marked nothing on the page.";
}
async function ask(tab, one, timeoutMs) {
  let s = await see(tab);
  let ready = await inPage(tab, focusField);
  for (let clicks = 0; !ready && clicks < 3; clicks++) {
    s = await see(tab);
    if (s.orb) await click(tab, s.orb.x + s.orb.width / 2, s.orb.y + s.orb.height / 2);
    for (let i = 0; i < 10 && !(ready = await inPage(tab, focusField)); i++) await wait(80);
  }
  if (!ready) return { ask: one.ask, ok: false, why: "The bar did not open when it was clicked.", marked: [], said: "", place: s.place, ms: 0 };
  const before = await see(tab);
  await tab.send("Input.insertText", { text: one.ask });
  const start = Date.now();
  await key(tab, "Enter");
  await wait(60);
  const end = start + timeoutMs;
  let last = "";
  let still = Date.now();
  let ms = 0;
  let after = before;
  let timedOut = false;
  for (; ; ) {
    after = await see(tab);
    const state = JSON.stringify([after.marked, after.said, after.place, after.view, after.card]);
    if (state !== last) {
      last = state;
      still = Date.now();
    }
    const something = !!after.said || !!after.card || !!after.view || after.marked.length > 0 || after.place !== before.place;
    if (!ms && (after.marked.length || after.view || after.card || after.place !== before.place)) ms = Date.now() - start;
    if (something && Date.now() - still > (after.busy ? 2500 : 700)) break;
    if (Date.now() > end) {
      timedOut = true;
      break;
    }
    await wait(80);
  }
  const why = judge(before, after, one.expect, timedOut);
  return {
    ask: one.ask,
    ok: !why,
    ...why ? { why } : {},
    marked: after.marked.map((m) => m.text),
    said: after.said,
    place: after.place,
    ...after.view ? { view: after.view } : {},
    ...after.card ? { card: after.card } : {},
    ms: ms || Date.now() - start
  };
}
async function runCheck(opts) {
  const tell = opts.progress ?? (() => void 0);
  const page = new URL(opts.url);
  const chrome = await openChrome(opts.chrome, { visible: opts.signIn });
  const hosts = /* @__PURE__ */ new Set();
  const notes = /* @__PURE__ */ new Set();
  const report = { url: opts.url, browser: chrome.version, ok: false, sizes: [], answeredBy: "", hosts: [], keys: [], notes: [] };
  let asking = false;
  async function picture(tab, name) {
    if (!opts.pictures) return void 0;
    const { data } = await tab.send("Page.captureScreenshot", { format: "png" });
    const file = join2(opts.pictures, `${name}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    return file;
  }
  async function open(name) {
    const tab = await chrome.tab();
    await Promise.all(["Page.enable", "Runtime.enable", "Network.enable"].map((m) => tab.send(m)));
    await size(tab, name);
    tab.on("Network.requestWillBeSent", (p) => {
      const { url } = p.request;
      if (asking && /^https?:/.test(url) && new URL(url).host !== page.host) hosts.add(new URL(url).host);
    });
    tab.on("Runtime.exceptionThrown", (p) => {
      const d = p.exceptionDetails;
      notes.add(`The page had an error: ${(d.exception?.description ?? d.text).split("\n")[0].slice(0, 200)}`);
    });
    const { errorText } = await tab.send("Page.navigate", { url: opts.url });
    if (errorText && errorText !== "net::ERR_ABORTED") throw new SetupError(`${opts.url} did not open (${errorText}). Start your app first, then run this again.`);
    return tab;
  }
  async function size(tab, name) {
    await tab.send("Emulation.setDeviceMetricsOverride", SIZES[name]);
    await tab.send("Emulation.setTouchEmulationEnabled", { enabled: name === "phone" });
  }
  try {
    if (opts.pictures) {
      mkdirSync(opts.pictures, { recursive: true });
      writeFileSync(join2(opts.pictures, ".gitignore"), "*\n");
    }
    let asks = opts.asks;
    let kept = null;
    for (const name of opts.phone === false ? ["desktop"] : ["desktop", "phone"]) {
      const tab = kept ?? await open(name);
      if (kept) {
        await size(tab, name);
        await tab.send("Page.navigate", { url: opts.url });
      }
      if (opts.signIn && !kept) {
        tell(`Sign in in the window that opened. The check goes on by itself once Open Idiom shows.`);
        await until(tab, SIGN_IN_MS, (s2) => s2.bar && !s2.password);
        await tab.send("Page.navigate", { url: opts.url });
      }
      const { width, height } = SIZES[name];
      const at = { name, width, height, ok: true, asks: [] };
      report.sizes.push(at);
      const s = await until(tab, Math.min(BAR_MS, opts.timeoutMs), (n) => n.bar && !!n.orb?.width);
      if (!s.bar || !s.orb) {
        at.ok = false;
        at.why = s.password ? "This is a sign-in page, and Open Idiom is not on it. Run it again with --sign-in." : "Open Idiom is not on this page.";
      } else if (s.orb.x < 0 || s.orb.y < 0 || s.orb.x + s.orb.width > s.width + 1 || s.orb.y + s.orb.height > s.height + 1 || !s.orb.width) {
        at.ok = false;
        at.why = "The Open Idiom button is outside the screen.";
      }
      if (at.ok && !asks.length) {
        let text = "";
        for (let i = 0; i < 20 && !text; i++) {
          text = await inPage(tab, pickSentence);
          if (!text) await wait(150);
        }
        if (text) asks = [{ ask: `Where does it say "${text.split(" ").slice(0, 10).join(" ").replace(/["“”]/g, "")}"?`, expect: { kind: "shown" } }];
        else {
          at.ok = false;
          at.why = "There is no sentence on this page to ask about. Give it an ask with --ask.";
        }
      }
      if (at.ok) {
        if (name === "desktop") report.keys = await inPage(tab, keysInPage);
        for (const [i, one] of (name === "desktop" ? asks : asks.slice(0, 1)).entries()) {
          asking = true;
          const r = await ask(tab, one, opts.timeoutMs);
          asking = false;
          const file = await picture(tab, `${name}-${i + 1}`);
          if (file) r.picture = file;
          if (!r.ok) at.ok = false;
          at.asks.push(r);
          report.answeredBy ||= (await see(tab)).by;
          if (r.card) {
            await key(tab, "Escape");
            await until(tab, 3e3, (n) => !n.card);
          }
        }
      } else {
        const file = await picture(tab, name);
        if (file) at.picture = file;
      }
      if (opts.signIn) kept = tab;
      else await tab.close();
    }
  } finally {
    await chrome.close();
  }
  report.hosts = [...hosts].sort();
  if (report.hosts.some((h) => DEMO_SERVER.test(h)) && !DEMO_SERVER.test(page.host)) notes.add("The asks went to Open Idiom's own demo server. That is for trying it only: run your own server before real people use this.");
  report.notes = [...notes].slice(0, 5);
  report.ok = report.sizes.every((s) => s.ok) && !report.keys.length;
  return report;
}

// packages/check/src/cli.ts
var HELP = `openidiom-check: open your app in a real browser, ask Open Idiom something and see that the answer lands.

Usage: openidiom-check <address> [flags]        such as openidiom-check http://localhost:5173

It opens the address at a desktop and a phone size, clicks the Open Idiom button, types an ask and
checks that words on the page were marked and are on screen. It saves a picture of each step.
With no --ask it asks about a sentence it finds on the page.

  --ask <words>       What to ask. Give it as often as you like.
  --expect <words>    For the ask before it: these words must be marked or said.
  --expect-approval   For the ask before it: it must stop at an approval card.
  --expect-nothing    For the ask before it: the app cannot answer, so nothing may be marked.
  --sign-in           Opens a window and waits for you to sign in to your app first.
  --no-phone          Only the desktop size.
  --timeout <s>       How long one answer may take (default 30).
  --out <folder>      Where the pictures go (default .openidiom-check). It keeps itself out of git.
  --no-pictures       Take none.
  --json              Print the result as JSON.
  -h, --help          This help.

It never approves anything: a card that opens is declined. Your asks go to whatever model your app
uses, so use a test copy with made-up data. It uses the Chrome, Edge or Chromium that is already
here; set CHROME_PATH to name one. Nothing is downloaded.

Exit codes: 0 all good, 1 something did not land, 2 it could not run.
`;
function parseArgs(argv) {
  const flags = { url: "", asks: [], signIn: false, phone: true, timeoutMs: 3e4, out: ".openidiom-check", json: false, help: false };
  const last = (flag) => {
    const one = flags.asks.at(-1);
    if (!one) throw new SetupError(`${flag} goes after the --ask it is for.`);
    return one;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const value = () => {
      const v = eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (!v?.trim()) throw new SetupError(`${name} needs a value.`);
      return v.trim();
    };
    switch (name) {
      case "-h":
      case "--help":
        flags.help = true;
        break;
      case "--ask":
        flags.asks.push({ ask: value(), expect: { kind: "shown" } });
        break;
      case "--expect":
        last(name).expect = { kind: "words", text: value() };
        break;
      case "--expect-approval":
        last(name).expect = { kind: "card" };
        break;
      case "--expect-nothing":
        last(name).expect = { kind: "nothing" };
        break;
      case "--sign-in":
        flags.signIn = true;
        break;
      case "--no-phone":
        flags.phone = false;
        break;
      case "--no-pictures":
        flags.out = null;
        break;
      case "--out":
        flags.out = value();
        break;
      case "--json":
        flags.json = true;
        break;
      case "--timeout": {
        const n = Number(value());
        if (!(n > 0 && n <= 600)) throw new SetupError("--timeout takes a number of seconds, up to 600.");
        flags.timeoutMs = n * 1e3;
        break;
      }
      default:
        if (arg.startsWith("-")) throw new SetupError(`Unknown flag ${name}. See --help.`);
        if (flags.url) throw new SetupError(`One address at a time: ${flags.url} or ${arg}.`);
        flags.url = arg;
    }
  }
  if (flags.help) return flags;
  if (!flags.url) throw new SetupError("Give it the address of your app, such as openidiom-check http://localhost:5173. See --help.");
  if (!/^[a-z]+:\/\//i.test(flags.url)) flags.url = `http://${flags.url}`;
  if (!/^(?:https?|file):\/\//i.test(flags.url) || !URL.canParse(flags.url)) throw new SetupError(`${flags.url} is not an address a browser opens.`);
  return flags;
}
function formatReport(r) {
  const short = (file) => relative(process.cwd(), file) || file;
  const out = [`Open Idiom check of ${r.url}`, r.browser, ""];
  let done = 0;
  let good = 0;
  const pictures = [];
  for (const s of r.sizes) {
    out.push(`${s.name === "phone" ? "Phone" : "Desktop"}, ${s.width} by ${s.height}`);
    out.push(s.why ? `  \u2717 ${s.why}` : "  \u2713 Open Idiom is on the page");
    done++;
    if (!s.why) good++;
    if (s.picture) pictures.push(s.picture);
    for (const a of s.asks) {
      done++;
      if (a.ok) good++;
      out.push(`  ${a.ok ? "\u2713" : "\u2717"} ${a.ask}`);
      if (a.why) out.push(`      ${a.why}`);
      if (a.marked.length) out.push(`      Marked: ${a.marked.map((m) => `"${m}"`).join(", ")}`);
      if (a.view) out.push(`      Opened a custom view: ${a.view}`);
      if (a.card) out.push(`      Stopped at the card: ${a.card} (declined)`);
      if (a.said) out.push(`      Said: ${a.said}`);
      if (a.ok) out.push(`      On ${a.place}, after ${(a.ms / 1e3).toFixed(1)} s`);
      if (a.picture) pictures.push(a.picture);
    }
    out.push("");
  }
  if (r.keys.length) {
    done++;
    out.push(`\u2717 Something shaped like a model key is in ${r.keys.join(", ")}. Anyone who opens the page can read it. Move it to your server, and make a new key.`, "");
  }
  if (r.answeredBy) out.push(`Answered by: ${r.answeredBy}`);
  out.push(`Other hosts reached during the asks: ${r.hosts.join(", ") || "none"}`);
  for (const n of r.notes) out.push(`Note: ${n}`);
  if (pictures.length) out.push(`Pictures: ${pictures.map(short).join(", ")}`);
  out.push("", r.ok ? `All ${done} passed. Look at the pictures too: a check cannot tell whether it looks right.` : `${done - good} of ${done} did not pass.`);
  return `${out.join("\n")}
`;
}
async function main(argv, io = {}) {
  const out = io.out ?? ((s) => void process.stdout.write(s));
  const err = io.err ?? ((s) => void process.stderr.write(s));
  try {
    const flags = parseArgs(argv);
    if (flags.help) {
      out(HELP);
      return 0;
    }
    const chrome = findChrome(io.env ?? process.env);
    if (!chrome) throw new SetupError("No Chrome, Edge or Chromium was found. Install one, or set CHROME_PATH to where it is.");
    const report = await runCheck({ ...flags, chrome, pictures: flags.out === null ? null : resolve(flags.out), progress: (line) => err(`${line}
`) });
    out(flags.json ? `${JSON.stringify(report, null, 2)}
` : formatReport(report));
    return report.ok ? 0 : 1;
  } catch (e) {
    err(`${e instanceof SetupError ? "" : "The check stopped: "}${e.message}
`);
    return 2;
  }
}

// packages/check/src/standalone.ts
process.exitCode = await main(process.argv.slice(2));
