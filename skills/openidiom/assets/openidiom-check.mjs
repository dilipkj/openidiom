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

// packages/check/src/finder.generated.ts
var FINDER = '"use strict";var openidiomFinder=(()=>{var G=Object.defineProperty;var jt=Object.getOwnPropertyDescriptor;var Pt=Object.getOwnPropertyNames;var _t=Object.prototype.hasOwnProperty;var Ft=(t,e)=>{for(var n in e)G(t,n,{get:e[n],enumerable:!0})},Ut=(t,e,n,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let o of Pt(e))!_t.call(t,o)&&o!==n&&G(t,o,{get:()=>e[o],enumerable:!(r=jt(e,o))||r.enumerable});return t};var Wt=t=>Ut(G({},"__esModule",{value:!0}),t);var be={};Ft(be,{map:()=>he});function Vt(t){return t>=9&&t<=13||t===32||t===160||t===5760||t>=8192&&t<=8202||t===8232||t===8233||t===8239||t===8287||t===12288}var Kt=t=>t>=55296&&t<=56319,Gt=t=>t>=56320&&t<=57343;var xe=new Set("the a an and or of to in is it for on my i me can do does what when how if be are was this that with at by from as have has will about get there any where".split(" "));function $(t,e){let n=typeof t=="string"?t:typeof t=="number"&&Number.isFinite(t)||typeof t=="boolean"||typeof t=="bigint"?String(t):"",r=Number.isFinite(e)?Math.max(0,Math.floor(e)):0;if(!n||!r)return"";let o="",i=!1;for(let s=0;s<n.length&&o.length<r;s++){let a=n.charCodeAt(s);if(Vt(a)||a===65279){i=o.length>0;continue}if(i){if(i=!1,o.length+1>=r)break;o+=" "}if(Kt(a)&&s+1<n.length&&Gt(n.charCodeAt(s+1))){if(o.length+2>r)break;o+=n[s]+n[s+1],s++;continue}o+=n[s]}return o}var gt="csv|tsv|xlsx?|ods|docx?|odt|pptx?|odp|pdf|rtf|zip|gz|tgz|tar|7z|rar|ics|vcf|dmg|exe|msi|pkg|apk|mp3|mp4|mov|wav",Qt=new RegExp(`\\\\.(?:${gt})$`,"i"),zt=new RegExp(`^(?:${gt}|json|xml)$`,"i"),Jt=new Set(["format","export","download","output"]);function Q(t,e){let n=(t.getAttribute("data-openidiom-link")??"").trim().toLowerCase();if(n==="page")return null;if(n==="action")return"action";if(t.hasAttribute("download"))return"file";let r;try{r=new URL(t.getAttribute("href")??"",e??t.ownerDocument.baseURI)}catch{return null}if(r.protocol!=="http:"&&r.protocol!=="https:")return null;let o=r.pathname.split("/").filter(Boolean),i=o.at(-1)??"";if(Qt.test(i)||/^export$/i.test(i)||/^download$/i.test(i)&&/\\d/.test(o.at(-2)??""))return"file";for(let[s,a]of r.searchParams)if(Jt.has(s.toLowerCase())&&(zt.test(a)||/^(?:1|true)$/i.test(a)))return"file";return o.length>1&&/^api$/i.test(o[0])&&!/\\.html?$/i.test(i)?"action":null}var w=t=>typeof t=="string"?t.replace(/<[^>]*>/g," ").replace(/\\s+/g," ").trim():"",z=(t,e)=>t.toLowerCase()===String(e).trim().toLowerCase();function Xt(t,e){let n=t.Ext?.ComponentQuery?.query;if(typeof n=="function"){for(let r of n("button")){let o=r.el?.dom,i=typeof r.tooltip=="object"?r.tooltip?.text:r.tooltip;o&&e.set(o,{name:w(r.text)||w(r.ariaLabel)||w(i)})}for(let r of n("combobox")){let o=r.inputEl?.dom;if(!o)continue;let i=w(r.fieldLabel),s=()=>r.store?.getRange?.()??[],a=d=>w(String(d.get(r.displayField)??"")),u=s().slice(0,100).map(a).filter(Boolean);if(!u.length||r.multiSelect||r.readOnly){e.set(o,{name:i});continue}e.set(o,{name:i,kind:"choice",options:u,get:()=>w(r.getRawValue()),set:d=>{let A=s().find(N=>z(a(N),d));A&&(r.setValue(A.get(r.valueField)),r.fireEvent?.("select",r,A))}})}}}function Yt(t,e){if(!t.dojo&&!t.dojoConfig)return;let n=t.document;if(!n.querySelector("[widgetid]"))return;let r=t.dijit?.registry??t.require?.("dijit/registry");if(typeof r?.byId=="function")for(let o of Array.from(n.querySelectorAll("[widgetid]"))){let i=r.byId(o.getAttribute("widgetid"));if(!(!i||typeof i.set!="function"))if(typeof i.getOptions=="function"&&Array.isArray(i.options)&&!i.multiple){let s=()=>i.options.filter(a=>a?.type!=="separator"&&!a?.disabled);e.set(o,{kind:"choice",options:s().slice(0,100).map(a=>w(a.label)).filter(Boolean),get:()=>w(s().find(a=>a.value===i.get("value"))?.label),set:a=>{let u=s().find(d=>z(w(d.label),a));u&&i.set("value",u.value)}})}else i.textbox&&!/^(checkbox|radio|password)$/.test(i.textbox.type??"")&&e.set(i.textbox,{get:()=>String(i.get("displayedValue")??""),set:s=>i.set("displayedValue",String(s))})}}function Zt(t,e){let n=t.sap?.ui;if(!n)return;let r=n.require?.("sap/ui/core/Element")??n.core?.Element,o=i=>r?.getElementById?.(i)??n.getCore?.().byId?.(i);for(let i of Array.from(t.document.querySelectorAll("[data-sap-ui]"))){let s=o(i.id),a=s?.getFocusDomRef?.();if(typeof s?.onChange=="function"&&a?.localName==="input"&&a.type!=="password"&&s.getEditable?.()!==!1){e.set(a,{get:()=>a.value,set:L=>{a.value=String(L),s.onChange({})}});continue}if(typeof s?.getItems!="function"||typeof s.setSelectedItem!="function"||typeof s.getSelectedItem!="function")continue;let u=()=>s.getItems().filter(L=>typeof L.getText=="function"),d=u().slice(0,100).map(L=>w(L.getText())).filter(Boolean);if(!d.length||s.getEditable?.()===!1)continue;let N=n.require?.("sap/ui/core/LabelEnablement")?.getReferencingLabels?.(s)?.[0];e.set(i,{name:w(N&&o(N)?.getText?.()),kind:"choice",options:d,get:()=>w(s.getSelectedItem()?.getText()),set:L=>{let I=u().find(O=>z(w(O.getText()),L));I&&(s.setSelectedItem(I),s.fireChange?.({selectedItem:I}))}})}}function mt(t){let e=new Map;for(let n of[Xt,Yt,Zt]){let r=new Map;try{n(t,r)}catch{continue}for(let[o,i]of r)e.set(o,i)}return e}var yt=\'[data-openidiom-ui],[data-openidiom-slate-link],[data-openidiom-slate-new],[data-openidiom="off"],[data-private]\',xt=\'input[type=password],[autocomplete^="cc-"],[autocomplete="one-time-code"],[autocomplete$="password"]\',wt=\'[hidden],[inert],[aria-hidden="true"]\',Y=\'button,input[type=button],input[type=submit],input[type=image],[role=button],[role=menuitem],[role=tab],a[href="#"],a[href=""],a[href^="javascript:"]\',Z="input[type=radio],[role=radio],[role=menuitemradio]",F="[role=combobox],[role=listbox]",et="[onclick]",te="html,body,form,label,input,select,textarea,option",Et="input[type=checkbox],[role=switch],[role=checkbox],button[aria-pressed]",At="input,textarea,[role=textbox][contenteditable=true],[role=searchbox]",ee=new Set(["","text","search","email","tel","url","number","date","time","datetime-local","month","week"]),pt="form,fieldset,dialog,[role=dialog],[role=form],[role=group],[role=region],section,article",ne="nav,header,footer,aside,[role=navigation],[role=banner],[role=contentinfo]",oe=[[/\\b(delete|remove|erase|destroy|discard|clear all|deactivate|close account)\\b/i,"delete"],[/\\b(pay|buy|purchase|checkout|check out|place order|order now|subscribe|donate|upgrade)\\b/i,"pay"],[/\\b(send|post|publish|reply|tweet|comment|invite|email|message|submit)\\b/i,"send"],[/\\b(share)\\b/i,"share"],[/\\b(export|download)\\b/i,"export"],[/\\b(save|update|apply|confirm|change|edit|rename|create|add|new|sign up|register|log ?out|sign ?out)\\b/i,"change"],[/\\b(search|find|filter|sort|go)\\b/i,"filter"]],dt=new WeakMap,ht=1,g=(t,e=120)=>$(typeof t=="string"?t.replace(/\\s+/g," ").trim():"",e);function E(t,e){try{return!!t.closest(e)}catch{return!1}}function h(t,e){try{return t.matches(e)}catch{return!1}}function U(t){if(E(t,wt)||t.getClientRects().length===0)return!1;try{let n=t.ownerDocument.defaultView?.getComputedStyle(t);if(n&&(n.visibility==="hidden"||n.visibility==="collapse"))return!1}catch{}return!0}function v(t,e){let n="",r=o=>{if(o===e)return;if(o.nodeType===3){n+=o.nodeValue??"";return}if(o.nodeType!==1)return;let i=o;if(!h(i,\'script,style,select,textarea,svg,[aria-hidden="true"],[hidden]\')){for(let s of Array.from(i.childNodes))r(s);n+=" "}};return r(t),g(n,160)}function nt(t,e){let n=t.ownerDocument,r=(t.getAttribute(e)??"").split(/\\s+/).filter(Boolean);return g(r.map(o=>n.getElementById(o)?.textContent??"").join(" "),160)}var re=t=>g(t.replace(/[\\[\\]_\\-.]+/g," ").replace(/([a-z])([A-Z])/g,"$1 $2")),ie=t=>/[$:%{}<>\\\\]|\\d{2,}|ctl\\d/.test(t)||!/\\p{L}{3}/u.test(t),W=`input:not([type=hidden]),select,textarea,button,a[href],label,[role=button],[role=radio],[role=checkbox],${F},${et}`,se="tr,li,p,dd,form,fieldset,body,html,[role=row]";function R(t,e){let n=t;for(let r=0;n&&r<5;r+=1){let o="";for(let i=e==="before"?n.previousSibling:n.nextSibling;i;i=e==="before"?i.previousSibling:i.nextSibling){let s="";if(i.nodeType===3)s=g(i.nodeValue);else if(i.nodeType===1){let a=i;if(h(a,W)||a.querySelector(W))break;h(a,wt)||(s=v(a))}if(s&&(o=e==="before"?`${s} ${o}`:`${o} ${s}`),s&&i.nodeType===1)break}if(o=g(o.replace(/^[\\s*:]+|[\\s*:]+$/g,"")),o)return/\\p{L}/u.test(o)&&o.length<=50&&o.split(" ").length<=6?o:"";if(n=n.parentElement,!n||h(n,se))return""}return""}function ae(t){let e=t.closest("td"),n=e?.closest("tr"),r=n?.closest("table")?.querySelector("tr");if(!e||!n||!r||r===n||e.colSpan>1)return"";let o=r.children[e.cellIndex];if(o?.localName!=="th"||r.children.length<2)return"";let i=v(o),s=Array.from(n.children).find(a=>a!==e&&!a.querySelector(W)&&v(a));return i&&s?g(`${i}, ${v(s)}`):i}var tt=t=>t.replace(/[\\s*:]+$/,"")||t;function St(t,e,n){let r=n.names.find(([u])=>h(t,u));if(r)return{label:r[1]};let o=g(t.getAttribute("data-openidiom-label"));if(o)return{label:o};let i=kt(t,e);if(i)return{label:e==="button"?i:tt(i)};let s=n.hints.get(t)?.name;if(s)return{label:g(tt(s))};if(e!=="button"){let u=ae(t)||e==="toggle"&&R(t,"after")||R(t,"before");if(u)return{label:u,guess:!0}}let a=re(t.getAttribute("name")??"");return{label:a&&e!=="button"&&!ie(a)?a:""}}function kt(t,e){let n=nt(t,"aria-labelledby");if(n)return n;let r=g(t.getAttribute("aria-label"));if(r)return r;if(e==="button"){let i=t.localName==="input"?g(t.getAttribute("alt"))||(t.type==="image"?"":g(t.value)):v(t);if(i)return i;let s=g(t.getAttribute("alt"))||g(t.querySelector(\'img[alt]:not([alt=""])\')?.getAttribute("alt"));if(s)return s;let a=g(t.querySelector("svg title")?.textContent)||g(t.querySelector("[title]")?.getAttribute("title"));if(a)return a}else{let o=t.getAttribute("id");if(o){for(let a of Array.from(t.ownerDocument.querySelectorAll("label[for]")))if(a.getAttribute("for")===o){let u=v(a,t);if(u)return u}}let i=t.closest("label");if(i){let a=v(i,t);if(a)return a}if(e==="toggle"&&t.localName!=="input"){let a=v(t);if(a)return a}let s=g(t.getAttribute("placeholder")??t.getAttribute("aria-placeholder"));if(s)return s}return g(t.getAttribute("title"))}function Ct(t){let e=t.getAttribute("name");if(t.localName==="input"&&e){let i=t.form;return Array.from((i??t.ownerDocument).querySelectorAll("input[type=radio]")).filter(s=>s.getAttribute("name")===e&&s.form===i)}let n=t.querySelector("input[type=radio][name]")?.getAttribute("name"),r=Array.from(t.ownerDocument.querySelectorAll("[role=radio],[role=menuitemradio]"));if(n)return r.filter(i=>i.querySelector("input[type=radio]")?.getAttribute("name")===n);let o=t.closest("[role=radiogroup],[role=menu]")??t.parentElement;return r.filter(i=>(i.closest("[role=radiogroup],[role=menu]")??i.parentElement)===o)}var bt=t=>t.localName==="input"?t.checked:t.getAttribute("aria-checked")==="true";function ot(t,e){return e.names.find(([r])=>h(t,r))?.[1]??(kt(t,"toggle")||R(t,"after")||R(t,"before"))}function Lt(t,e){let n=t[0],r=n.closest("[role=radiogroup]"),o=r&&(g(r.getAttribute("data-openidiom-label"))||g(r.getAttribute("aria-label"))||nt(r,"aria-labelledby"));if(o)return tt(o);let i=n.closest("fieldset"),s=i&&i.querySelectorAll(Z).length===t.length?g(i.querySelector("legend")?.textContent,80):"";if(s)return s;let a=R(n,"before"),u=t.map(d=>ot(d,e));return a&&!u.includes(a)?a:$(u.filter(Boolean).join(" or "),80)}function J(t){let e=t.parentElement?.closest(pt)??null;for(let n=0;e&&n<4;n+=1){let r=g(e.getAttribute("aria-label"))||nt(e,"aria-labelledby");if(r)return r;let o=e.querySelector("legend,h1,h2,h3,h4,h5,h6,[role=heading]"),i=o?g(o.textContent,80):"";if(i)return i;e=e.parentElement?.closest(pt)??null}return""}function le(t,e){let n=g(t.getAttribute("data-openidiom-intent"),40).toLowerCase();if(n)return n;if(h(t,"a[href]")&&Q(t)==="file")return"export";for(let[o,i]of oe)if(o.test(e))return i;let r=t;return t.localName==="input"&&/^(?:submit|image)$/.test(r.type)||t.localName==="button"&&r.type==="submit"&&r.form?"submit":void 0}var ce=/^(?:\\s*(?:javascript:|event\\.\\w+\\(\\)|event\\.\\w+\\s*=\\s*\\w+|return\\b(?:\\s*(?:false|true)\\b)?|void\\s*\\(?\\s*0\\s*\\)?|;))*\\s*$/;function Tt(t){let e=t.localName;if(e==="select")return t.multiple?null:"choice";if(h(t,Et))return"toggle";if(e==="input"){let n=t.type;return n==="radio"?null:n==="button"||n==="submit"||n==="image"?"button":ee.has(n)?"field":null}return h(t,Y)||h(t,"a[href]")&&Q(t)?"button":h(t,At)?"field":h(t,et)&&!h(t,te)&&!h(t,"a[href]")?ce.test(t.getAttribute("onclick")??"")?null:"button":null}function $t(t){if(t.localName==="select")return g(t.selectedOptions[0]?.textContent,80);let e=t.type;return t.localName==="input"&&(e==="checkbox"||e==="radio")?t.checked?"on":"off":t.localName==="input"||t.localName==="textarea"?g(t.value,80):""}function ue(t,e,n){let r=t.form??t.closest("form,[role=form],dialog,[role=dialog]");if(!r)return[];let o=[],i=(s,a)=>{s&&a&&o.push({label:$(s,60),value:a})};for(let s of Array.from(r.querySelectorAll("input,select,textarea"))){if(o.length>=8)break;if(s===t||h(s,xt)||E(s,yt)||e.some(A=>E(s,A))||!U(s))continue;if(s.type==="radio"){s.checked&&i(Lt(Ct(s),n),ot(s,n));continue}let a=n.hints.get(s);if(s.readOnly===!0&&!a?.get)continue;let u=a?.kind??Tt(s);if(!u||u==="button")continue;let d=a?.get?.()||$t(s);u==="toggle"&&d==="off"||i(St(s,u,n).label,d)}return o}function fe(t){let e=t.ownerDocument.defaultView;if(!e)return!1;let n=t.getBoundingClientRect();return n.bottom>0&&n.right>0&&n.top<e.innerHeight&&n.left<e.innerWidth}function ge(t,e){let n=t.ownerDocument.defaultView;if(n){if(t.localName==="select"){let r=e.trim().toLowerCase(),o=Array.from(t.options).find(i=>g(i.textContent).toLowerCase()===r||i.value.toLowerCase()===r);if(!o)return;t.value=o.value}else t.localName==="input"||t.localName==="textarea"?Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t),"value")?.set?.call(t,e):t.textContent=e;for(let r of["input","change"])t.dispatchEvent(new n.Event(r,{bubbles:!0}))}}var vt="[data-sap-ui]";function X(t){let e=t.ownerDocument.defaultView;if(e&&E(t,vt)){let n=t.getBoundingClientRect(),r={bubbles:!0,cancelable:!0,view:e,button:0,clientX:n.left+n.width/2,clientY:n.top+n.height/2};for(let o of["mousedown","mouseup"])t.dispatchEvent(new e.MouseEvent(o,r))}t.click()}function me(t){let e=t.ownerDocument,n=a=>{try{return e.querySelectorAll(a).length===1}catch{return!1}},r=a=>`"${a.replace(/["\\\\]/g,"\\\\$&")}"`,o=t.localName,i=t.getAttribute("id");if(i&&!/\\d{3,}/.test(i)&&n(`#${CSS.escape(i)}`))return`#${CSS.escape(i)}`;for(let a of["name","data-testid","onclick","src","title"]){let u=t.getAttribute(a);if(u&&u.length<=80&&n(`${o}[${a}=${r(u)}]`))return`${o}[${a}=${r(u)}]`}let s="";for(let a=t;a&&a!==e.documentElement;a=a.parentElement){let u=Array.from(a.parentElement?.children??[]).filter(A=>A.localName===a.localName);s=`${a.localName}${u.length>1?`:nth-of-type(${u.indexOf(a)+1})`:""}${s?` > ${s}`:""}`;let d=a.parentElement?.getAttribute("id");if(d&&!/\\d{3,}/.test(d)&&n(`#${CSS.escape(d)} > ${s}`))return`#${CSS.escape(d)} > ${s}`;if(n(s))return s}return s}function pe(t){let e=(t.getAttribute("src")??t.querySelector("img[src]")?.getAttribute("src")??"").split(/[?#]/)[0];if(e&&!/^data:/i.test(e))return $(e.split("/").pop()??"",60);let n=Array.from(t.querySelectorAll("[class]")).flatMap(r=>Array.from(r.classList)).find(r=>/^(?:fa|icon|glyphicon|mdi|bi)-/.test(r));return $(t.getAttribute("name")||n||g(t.getAttribute("onclick"))||t.getAttribute("id")||"",60)}function Nt(t){let e=[],n=[],r=0,o=0,i=Array.isArray(t.offLimits)?t.offLimits.filter(c=>typeof c=="string"&&c.trim()):[],s=Array.isArray(t.safe)?t.safe.filter(c=>typeof c=="string"&&c.trim()):[],a=Number.isFinite(t.max)?Math.max(0,Math.min(200,Math.floor(t.max))):30,u=Object.entries(t.names??{}).map(([c,f])=>[c,g(f)]).filter(([c,f])=>c.trim()&&f),d=new Map,A=c=>E(c,yt)||h(c,xt)||i.some(f=>E(c,f)),N=(c,f)=>{let S=`${c}:${f.toLowerCase()}`,b=(d.get(S)??0)+1;return d.set(S,b),b>1?$(`${f} (${de(b)})`,120):f},L=c=>{let f=dt.get(c);return f||(f=`c${ht}`,ht+=1,dt.set(c,f)),f},I=(c,f,S)=>{let b=(E(f,\'dialog[open],[role=dialog],[aria-modal="true"]\')?8:0)+(E(f,ne)?0:4)+(fe(f)?2:0)+(E(f,"form,[role=form],main,[role=main]")?1:0);e.push({control:c,guess:S,score:b,order:o})},O=(c,f,S)=>{let b=J(S),M=pe(S);n.push({why:c,kind:f,selector:me(S),el:S,...b?{near:b}:{},...M?{hint:M}:{}})};function rt(c,f){let S=c.ownerDocument.defaultView;if(!S)return;let b={names:u,hints:mt(S)},{hints:M}=b,st=new Set,It=`a[href],${Y},${Et},${At},${Z},${F},${et},select`,j=Array.from(c.querySelectorAll(It)),Ot=new Set(j),at=Array.from(M.keys()).filter(l=>!Ot.has(l)&&c.contains(l));at.length&&(j.push(...at),j.sort((l,x)=>l.compareDocumentPosition(x)&4?-1:1));for(let l of j){let x=M.get(l);if(o+=1,h(l,Z)){if(st.has(l)||l.localName==="input"&&l.parentElement?.closest("[role=radio]"))continue;let m=Ct(l).filter(C=>!A(C)&&U(C));for(let C of m)st.add(C);let k=m.map(C=>ot(C,b));if(!m.length)continue;if(k.some(C=>!C)){O("no-name","choice",m[k.indexOf("")]);continue}let P=J(l),_=Lt(m,b),q=N("choice",_),qt=P&&P.toLowerCase()!==q.toLowerCase()?{about:$(`In "${P}".`,120)}:{},B=m[0];for(;B.parentElement&&!m.every(C=>B.contains(C));)B=B.parentElement;I({id:L(m[0]),page:t.page,kind:"choice",label:q,risk:"runs",el:m[0],ring:f??B,options:k,...qt,get:()=>k[m.findIndex(bt)]??null,set:C=>{let K=k.findIndex(Bt=>Bt.toLowerCase()===String(C).trim().toLowerCase());K>=0&&!bt(m[K])&&X(m[K])}},l,_===R(m[0],"before"));continue}let p=x?.kind??Tt(l);if(A(l)||!U(l))continue;let T=l.parentElement;for(;T&&T!==c&&!M.get(T)?.set;)T=T.parentElement;if(T&&T!==c||p==="toggle"&&l.parentElement&&E(l.parentElement,"[role=checkbox],[role=switch]"))continue;if(!p){h(l,F)&&!l.querySelector("input:not([type=hidden]),select")&&!E(l.parentElement??l,F)&&!Array.from(M).some(([m,k])=>k.set&&(l.contains(m)||m.contains(l)))&&O("dropdown","choice",l);continue}if(l.readOnly===!0&&!x?.set||l.type==="hidden"||p==="button"&&l.parentElement&&E(l.parentElement,"button,[role=button],[role=tab]")||!h(l,`${Y},a[href]`)&&p==="button"&&l.querySelector(W))continue;let{label:ct,guess:Rt}=St(l,p,b);if(!ct){O("no-name",p,l);continue}let H=J(l),D=N(p,ct),ut=(l.getAttribute("data-openidiom-risk")??"").trim(),Ht=ut==="runs"||s.some(m=>h(l,m)),Dt=p==="field"||p==="choice"?"runs":ut==="clickOnly"?"clickOnly":Ht?"runs":"asks",y={id:L(l),page:t.page,kind:p,label:D,risk:Dt,el:l};H&&H.toLowerCase()!==D.toLowerCase()&&(y.about=$(`In "${H}".`,120));let ft=E(l,vt);if(ft&&p==="button"&&(y.run=()=>X(l)),f&&(y.ring=f),f||ft){if(p==="toggle"){let m=()=>l.localName==="input"?l.checked:(l.getAttribute("aria-checked")??l.getAttribute("aria-pressed"))==="true";y.get=m,y.set=k=>{m()!==k&&X(l)}}else f&&p!=="button"&&(y.get=()=>l.localName==="select"||!("value"in l)?$t(l)||g(l.textContent):l.value,y.set=m=>ge(l,String(m)));f&&l.localName==="select"&&(y.options=Array.from(l.options).map(m=>g(m.textContent)).filter(Boolean))}x?.options&&(y.options=x.options),x?.get&&(y.get=x.get),x?.set&&(y.set=x.set);let V=p==="button"||p==="toggle"?le(l,D):void 0;if(V&&(y.intent=V),p==="button"||p==="toggle"){let m=p==="toggle"?"Switch":V==="export"&&h(l,"a[href]")?"Download":"Press";y.describe=()=>{let k=ue(l,i,b),_=`${H?`In "${H}". `:""}${k.map(q=>`${q.label}: ${q.value}.`).join(" ")}`.trim();return{title:`${m} "${$(D,120)}"?`,detail:_||"This control was found on the page. Nobody has marked it as safe, so it waits for you.",snap:JSON.stringify([D,k])}}}I(y,l,!!Rt)}for(let l of Array.from(c.querySelectorAll("iframe,frame"))){if(A(l)||!U(l))continue;let x=l.getBoundingClientRect(),p=null;try{p=l.contentDocument}catch{}let T=p?.body;if(T){let lt=o;rt(T,f??l),o>lt&&(r+=1)}else!p&&x.width>=200&&x.height>=100&&O("frame","frame",l)}}try{let c=t.root??(typeof document>"u"?null:document.body);c&&rt(c,null)}catch{}e.sort((c,f)=>f.score-c.score||c.order-f.order);let it=e.slice(0,a).sort((c,f)=>c.order-f.order);return{controls:it.map(c=>c.control),guessed:it.filter(c=>c.guess).map(c=>c.control),gaps:n,frames:r}}function de(t){return["","first","second","third","fourth","fifth","sixth","seventh","eighth","ninth","tenth"][t]??`number ${t}`}function Mt(t){let e=t.getBoundingClientRect(),n=e.left,r=e.top,o=t.ownerDocument.defaultView;for(;o&&o!==window;){let i=o.frameElement;if(!i)break;let s=i.getBoundingClientRect();n+=s.left+i.clientLeft,r+=s.top+i.clientTop,o=i.ownerDocument.defaultView}return{x:Math.round(n+scrollX),y:Math.round(r+scrollY),width:Math.round(e.width),height:Math.round(e.height)}}function he(){let t={offLimits:[],els:[],names:{}};document.dispatchEvent(new CustomEvent("openidiom:map",{detail:t}));let e=Nt({page:"here",max:200,offLimits:t.offLimits,names:t.names}),n=e.gaps.filter(o=>!t.els.includes(o.el)),r=e.controls.length+e.gaps.length-n.length;return{usable:r,total:r+n.length,named:e.controls.map(o=>({kind:o.kind,label:o.label,box:Mt(o.el),...e.guessed.includes(o)?{guess:!0}:{}})),gaps:n.map(({el:o,...i})=>({...i,box:Mt(o)})),frames:e.frames}}return Wt(be);})();';

// packages/check/src/map.ts
var PER_ASK = 30;
var KINDS = { button: "button", field: "field", choice: "choice", toggle: "switch", frame: "frame" };
var headline = (m) => m.total ? `Open Idiom can use ${m.usable} of ${m.total} controls on this page.` : "There are no controls on this page.";
function gapText(g) {
  if (g.why === "frame") return "A frame from another site. Nothing on this page can see inside it.";
  if (g.why === "dropdown") return "A dropdown that draws its own list. Declare it in controls, with a set of your own.";
  return `A ${KINDS[g.kind]} with no name.`;
}
function mapNotes(m) {
  const out = [];
  if (m.usable > PER_ASK) out.push(`Only ${PER_ASK} controls go with one ask, what is on screen first. This page has ${m.usable}.`);
  if (m.frames) out.push(`${m.frames === 1 ? "One frame" : `${m.frames} frames`} on this page: the controls inside can be used, but the words inside are not read or marked. Add Open Idiom to the page in the frame for that.`);
  return out;
}
function formatMap(m) {
  const out = [headline(m)];
  m.gaps.forEach((g, i) => out.push(`  ${i + 1}. ${gapText(g)}`, `     ${g.selector}${g.near ? `, in "${g.near}"` : ""}${g.hint && !g.selector.includes(g.hint) ? `, called ${g.hint} in the code` : ""}`));
  if (m.gaps.some((g) => g.why === "no-name")) out.push("  Name one with aria-label in the markup, or with names in OpenIdiom.auto() when the markup is not yours.");
  const guessed = m.named.filter((c) => c.guess).map((c) => c.label);
  if (guessed.length) out.push(`  Named from the words beside them, worth a look: ${guessed.join(", ")}`);
  for (const n of mapNotes(m)) out.push(`  ${n}`);
  return out;
}
var esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function mapPage(m, opts) {
  const { width, height } = opts;
  const inside = (b) => b.x < width && b.y < height && b.x + b.width > 0 && b.y + b.height > 0;
  const at = (b) => `left:${(b.x / width * 100).toFixed(2)}%;top:${(b.y / height * 100).toFixed(2)}%;width:${(b.width / width * 100).toFixed(2)}%;height:${(b.height / height * 100).toFixed(2)}%`;
  const guessed = m.named.filter((c) => c.guess);
  const pins = opts.picture ? `<figure><img alt="The page that was checked" src="data:image/png;base64,${opts.picture}">${m.named.filter((c) => inside(c.box)).map((c) => `<i class="ok" style="${at(c.box)}" title="${esc(c.label)}"></i>`).join("")}${m.gaps.map((g, i) => inside(g.box) ? `<a class="gap" href="#g${i + 1}" style="${at(g.box)}"><b>${i + 1}</b></a>` : "").join("")}</figure>
<p class="key"><span class="k ok"></span>Can be used<span class="k gap"></span>Needs you</p>` : "";
  const gaps = m.gaps.map((g, i) => `<li id="g${i + 1}"><b class="n">${i + 1}</b><div><p>${esc(gapText(g))}${g.near ? ` In "${esc(g.near)}".` : ""}</p>
<code>${esc(g.selector)}</code>${g.hint && !g.selector.includes(g.hint) ? `<p class="dim">The code calls it <code>${esc(g.hint)}</code></p>` : ""}
${g.why === "no-name" ? `<label>What do people call it?<input data-sel="${esc(g.selector)}" autocomplete="off"></label>` : ""}</div></li>`).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Open Idiom: what it can use on this page</title>
<style>
:root{color-scheme:light;--ink:#14161f;--dim:#5b6070;--line:#dfe2ea;--accent:#c2356f}
*{box-sizing:border-box}
body{margin:0 auto;max-width:1120px;padding:40px 24px 80px;font:16px/1.5 system-ui,sans-serif;color:var(--ink);background:#fff}
h1{font-size:30px;line-height:1.2;margin:0 0 6px;letter-spacing:-.01em}h2{font-size:20px;margin:40px 0 10px}p{margin:0 0 8px}
.dim,.key{color:var(--dim)}code{font:13px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
figure{position:relative;margin:24px 0 10px;border:1px solid var(--line);border-radius:8px;overflow:hidden}img{display:block;width:100%}
figure>i,figure>a{position:absolute;border-radius:3px}i.ok{border:1px solid #1e8e5a}a.gap{border:2px solid var(--accent)}
a.gap b,.n{display:grid;place-items:center;min-width:24px;height:24px;border-radius:12px;background:var(--accent);color:#fff;font-size:13px}
a.gap b{position:absolute;left:0;bottom:100%;min-width:17px;height:17px;font-size:11px}
.key{font-size:14px}.k{display:inline-block;width:14px;height:14px;border-radius:3px;margin:0 6px 0 18px;vertical-align:-2px}.k.ok{border:1px solid #1e8e5a;margin-left:0}.k.gap{border:2px solid var(--accent)}
ol{list-style:none;margin:0;padding:0}ol li{display:flex;gap:14px;padding:16px 0;border-top:1px solid var(--line)}ol li:target{background:#fdf1f6}li>div{flex:1;min-width:0}
label{display:block;margin-top:10px;font-size:14px;color:var(--dim)}input{display:block;width:100%;max-width:340px;margin-top:4px;padding:9px 11px;font:inherit;color:var(--ink);border:1px solid #a9afbd;border-radius:6px}
pre{margin:0 0 10px;padding:16px;background:#f5f6f9;border-radius:8px;overflow:auto;font:13px/1.6 ui-monospace,monospace}
button{font:inherit;padding:9px 16px;border:0;border-radius:6px;background:var(--ink);color:#fff;cursor:pointer}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style></head><body>
<h1>${esc(headline(m))}</h1>
<p class="dim">${esc(opts.url)}</p>
${pins}
${m.gaps.length ? `<h2>What needs you</h2>
<ol>${gaps}</ol>` : ""}
${m.gaps.some((g) => g.why === "no-name") ? `<h2>Add this to your OpenIdiom.auto() call</h2>
<p>Type the names above first. This works when you cannot change the app's own markup. If you can, an <code>aria-label</code> on each one also helps people who use a screen reader.</p>
<pre id="out"></pre><button id="copy" type="button">Copy</button>` : ""}
${guessed.length ? `<h2>Worth a look</h2><p>These names come from the words beside each control: ${guessed.map((c) => esc(c.label)).join(", ")}.</p>` : ""}
${mapNotes(m).map((n) => `<p>${esc(n)}</p>`).join("")}
<script>
const out = document.getElementById('out');
if (out) {
  const fields = [...document.querySelectorAll('input[data-sel]')];
  const show = () => {
    const lines = fields.filter((f) => f.value.trim()).map((f) => '  ' + JSON.stringify(f.dataset.sel) + ': ' + JSON.stringify(f.value.trim()) + ',');
    out.textContent = lines.length ? 'names: {\\n' + lines.join('\\n') + '\\n},' : 'Nothing named yet.';
  };
  fields.forEach((f) => f.addEventListener('input', show));
  document.getElementById('copy').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    try { await navigator.clipboard.writeText(out.textContent); button.textContent = 'Copied'; }
    catch { getSelection().selectAllChildren(out); button.textContent = 'Selected. Press Ctrl or Cmd and C'; }
  });
  show();
}
</script></body></html>
`;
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
  const report = { url: opts.url, browser: chrome.version, ok: false, sizes: [], answeredBy: "", hosts: [], keys: [], map: null, notes: [] };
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
  async function readMap(tab) {
    let last = "";
    for (let i = 0; i < 12; i++) {
      const res = await tab.send("Runtime.evaluate", { expression: `(() => { ${FINDER}; return openidiomFinder.map(); })()`, returnByValue: true });
      report.map = res.result.value ?? report.map;
      const now = JSON.stringify(report.map?.named.map((c) => c.label));
      if (now === last && report.map?.total) break;
      last = now;
      await wait(300);
    }
    if (!report.map?.total || !opts.pictures) return;
    const { cssContentSize: all } = await tab.send("Page.getLayoutMetrics");
    const width = Math.min(Math.ceil(all.width), 2400);
    const height = Math.min(Math.ceil(all.height), 4e3);
    const { data } = await tab.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
    report.mapPage = join2(opts.pictures, "report.html");
    writeFileSync(report.mapPage, mapPage(report.map, { url: opts.url, picture: data, width, height }));
  }
  try {
    if (opts.pictures) {
      mkdirSync(opts.pictures, { recursive: true });
      writeFileSync(join2(opts.pictures, ".gitignore"), "*\n");
    }
    let asks = opts.asks;
    let kept = null;
    for (const name of opts.phone === false || opts.mapOnly ? ["desktop"] : ["desktop", "phone"]) {
      const tab = kept ?? await open(name);
      if (kept) {
        await size(tab, name);
        await tab.send("Page.navigate", { url: opts.url });
      }
      if (opts.signIn && !kept) {
        tell(`Sign in in the window that opened. The check goes on by itself once ${opts.mapOnly ? "you are in" : "Open Idiom shows"}.`);
        let asked = false;
        await until(tab, SIGN_IN_MS, (s2) => {
          asked ||= s2.password;
          return !s2.password && (s2.bar || !!opts.mapOnly && asked);
        });
        await tab.send("Page.navigate", { url: opts.url });
      }
      if (opts.mapOnly) {
        await readMap(tab);
        break;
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
        if (name === "desktop") {
          report.keys = await inPage(tab, keysInPage);
          await readMap(tab);
        }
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
It also lists the controls Open Idiom cannot use, and what to do about each.

  --ask <words>       What to ask. Give it as often as you like.
  --expect <words>    For the ask before it: these words must be marked or said.
  --expect-approval   For the ask before it: it must stop at an approval card.
  --expect-nothing    For the ask before it: the app cannot answer, so nothing may be marked.
  --map               Only list the controls. Open Idiom does not have to be in the app yet.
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
  const flags = { url: "", asks: [], mapOnly: false, signIn: false, phone: true, timeoutMs: 3e4, out: ".openidiom-check", json: false, help: false };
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
      case "--map":
        flags.mapOnly = true;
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
  if (flags.mapOnly && flags.asks.length) throw new SetupError("--map asks nothing, so leave out --ask.");
  if (!flags.url) throw new SetupError("Give it the address of your app, such as openidiom-check http://localhost:5173. See --help.");
  if (!/^[a-z]+:\/\//i.test(flags.url)) flags.url = `http://${flags.url}`;
  if (!/^(?:https?|file):\/\//i.test(flags.url) || !URL.canParse(flags.url)) throw new SetupError(`${flags.url} is not an address a browser opens.`);
  return flags;
}
function formatReport(r) {
  const short = (file) => relative(process.cwd(), file) || file;
  const out = [`Open Idiom check of ${r.url}`, r.browser, ""];
  const mapped = r.map ? [...formatMap(r.map), ...r.mapPage ? [`  See them on a picture of the page: ${short(r.mapPage)}`] : [], ""] : [];
  if (!r.sizes.length) return `${[...out, ...mapped].join("\n").trimEnd()}
`;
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
  out.push(...mapped);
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
