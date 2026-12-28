import { randomBytes } from "node:crypto";
import { announce } from "../../core/changes.ts";
import { InvalidInputError, NotFoundError } from "../../core/errors.ts";
import { safeRelativePath } from "../../core/shell.ts";
import { outputLinkPath } from "../../core/outputs.ts";
import { getPageState, getPageTitle, notePage, putPageState } from "../../db/pages.ts";
import { getSessionRecord } from "../../db/sessions.ts";
import { outputReader, readCurrentOutput, saveToLibrary } from "./files.ts";
import { inlineAssets } from "./page-assets.ts";
import { WEBMCP_BOOTSTRAP } from "../apps/webmcp-bootstrap.ts";

/*
 * Pages from `save_page` (and any HTML file in the Library) never reach the network themselves: a CSP sandboxes them (unique origin, no requests), and they
 * sit in a frame page of Anton's own whose CSP lets its frame load only this origin. A page's fetch() goes through the frame
 * page to Anton (`browser/page-fetch.ts`). State is kept on Anton's side so every copy of a page shows the same.
 */

export const RENDER_DIR = "renders";
export const MAX_RENDER_BYTES = 512 * 1024;
export const MAX_STATE_BYTES = 256 * 1024;

export const PAGE_CSP = [
  "sandbox allow-scripts allow-forms",
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");

export const frameCsp = (nonce: string) =>
  [
    "default-src 'none'",
    "frame-src 'self'",
    // Its own requests, for the page's state: the page inside has none of its own.
    "connect-src 'self'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; ");

const NETWORK_GUIDE = {
  on: "No CDN assets (use inline SVG/<canvas>, data: URLs). It can call web APIs with fetch() via Anton's proxy (no CORS; no localhost/private IPs/cookies/XHR/WS/SSE); prefer keyless APIs and show errors.",
  off: "It has no network (no CDN assets or fetch); use inline SVG/<canvas> and data: URLs.",
};

export const pageGuide = (network: boolean) => [
  "Self-contained HTML document with inline <style> and <script>.",
  network ? NETWORK_GUIDE.on : NETWORK_GUIDE.off,
  "It opens beside the chat (~480-960px wide) or in a browser tab, never inside a reply: fluid width from 360px up, its own page padding, transparent html/body.",
  "Use :root CSS vars: --text-primary, --text-secondary, --text-tertiary, --accent, --accent-text, --border, --surface, --surface-inset, --success, --warning, --danger, --data-1..--data-5, --radius, --font-sans, --font-mono.",
  'External links confirm in new tab. window.anton.send("text") prefills input. Share state via window.anton.setState(json) (read window.anton.state ?? null; subscribe window.anton.onStateChange(fn)) or localStorage; form inputs auto-sync.',
  'Register app capabilities via WebMCP: document.modelContext.registerTool({ name, description, inputSchema, outputSchema?, annotations: { readOnlyHint, consequentialHint, untrustedContentHint }, execute }) (or declarative <form toolname tooldescription toolautosubmit>); include at least one readOnlyHint: true state/summary tool plus action tools that update the UI visibly, persist via window.anton.setState, and forward { signal } to fetch() (names <= 30 chars snake_case, tool descriptions <= 500 chars, param descriptions <= 150 chars).',
].join(" ");

export type PageTheme = "dark" | "light";

const FALLBACK_THEME: Record<string, string> = {
  "--text-primary": "#ededef",
  "--text-secondary": "#a1a1aa",
  "--text-tertiary": "#71717a",
  "--accent": "#6e72f7",
  "--accent-text": "#a5a8ff",
  "--border": "rgba(255,255,255,0.11)",
  "--surface": "#111113",
  "--surface-inset": "#0a0a0b",
  "--success": "#3dd68c",
  "--warning": "#f5b544",
  "--danger": "#f2555a",
  "--data-1": "#6e72f7",
  "--data-2": "#d4d4d8",
  "--data-3": "#4547b8",
  "--data-4": "#71717a",
  "--data-5": "#c7c9ff",
  "--radius": "8px",
  "--font-sans":
    "'Inter Variable', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  "--font-mono":
    "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
};

const LIGHT_FALLBACK_THEME: Record<string, string> = {
  "--text-primary": "#18181b",
  "--text-secondary": "#52525b",
  "--text-tertiary": "#61616a",
  "--accent": "#5a5de0",
  "--accent-text": "#4547b8",
  "--border": "rgba(0,0,0,0.12)",
  "--surface": "#fafafa",
  "--surface-inset": "#f4f4f5",
  "--success": "#16a36a",
  "--warning": "#9a6200",
  "--danger": "#dc3a40",
  "--data-1": "#5a5de0",
  "--data-2": "#3f3f46",
  "--data-3": "#4547b8",
  "--data-4": "#71717a",
  "--data-5": "#8a8eff",
  "--radius": "8px",
  "--font-sans":
    "'Inter Variable', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  "--font-mono":
    "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
};

// Both documents match the color-scheme of the frames that hold them: a browser paints a frame whose document's
// color scheme differs from its <iframe>'s on an opaque canvas under the page.
function baseCss(mode: PageTheme): string {
  const vars = mode === "light" ? LIGHT_FALLBACK_THEME : FALLBACK_THEME;
  return (
    `:root{color-scheme:${mode}!important;${Object.entries(vars)
      .map(([key, value]) => `${key}:${value}`)
      .join(
        ";",
      )}}html,body{margin:0;background:transparent;color:var(--text-primary);font:13px/1.55 var(--font-sans)}` +
    // Plain controls look like Anton's until the page styles them; :where keeps these weaker than any rule of its own.
    ":where(button,input,select,textarea){font:inherit;color:inherit}" +
    ":where(button){background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:5px 11px;cursor:pointer}:where(button:hover){border-color:var(--text-tertiary)}" +
    ":where(input:not([type=range],[type=checkbox],[type=radio]),select,textarea){background:var(--surface-inset);border:1px solid var(--border);border-radius:6px;padding:5px 8px}" +
    ":where(input,progress){accent-color:var(--accent)}:where(a){color:var(--accent-text)}" +
    ":where(table){border-collapse:collapse}:where(th,td){padding:6px 10px;border-bottom:1px solid var(--border);text-align:left}:where(th){color:var(--text-secondary);font-weight:500}" +
    "[data-anton-tool-active]{outline:1px dashed var(--accent);outline-offset:2px}[data-anton-tool-submit-active]{outline:2px solid var(--accent);outline-offset:2px}"
  );
}

const BOOTSTRAP = `(function(){var p=window.parent,s=document.getElementById("anton-theme"),n=0,h=-1;function post(m,q){p.postMessage({jsonrpc:"2.0",method:m,params:q},"*")}function theme(v,mode){var c=":root{";if(mode==="light"||mode==="dark")c+="color-scheme:"+mode+"!important;";if(v&&typeof v==="object"){for(var k in v){if(/^--[a-z0-9-]+$/.test(k))c+=k+":"+String(v[k]).replace(/[;{}<>]/g,"")+";"}}s.textContent=c+"}"}window.addEventListener("message",function(e){if(e.source!==p)return;var d=e.data;if(d&&d.jsonrpc==="2.0"&&d.method==="ui/notifications/host-context-changed"&&d.params)theme(d.params.styles&&d.params.styles.variables,d.params.theme)});function size(){var r=document.documentElement,v=Math.ceil(Math.max(r.scrollHeight,document.body?document.body.scrollHeight:0));if(v===h)return;h=v;post("ui/notifications/size-changed",{height:v})}if(window.ResizeObserver){var o=new ResizeObserver(size);o.observe(document.documentElement);document.addEventListener("DOMContentLoaded",function(){if(document.body)o.observe(document.body)})}window.addEventListener("load",size);document.addEventListener("DOMContentLoaded",size);document.addEventListener("click",function(e){if(!e.isTrusted)return;var a=e.target&&e.target.closest?e.target.closest("a[href]"):null,u;if(!a)return;try{u=new URL(a.getAttribute("href"),document.baseURI)}catch(x){return}if(u.href.split("#")[0]===location.href.split("#")[0])return;e.preventDefault();if(/^https?:$/.test(u.protocol))post("ui/open-link",{url:u.href})},true);window.anton={send:function(t){if(typeof t==="string"&&t.trim())post("ui/message",{role:"user",content:[{type:"text",text:t.slice(0,4000)}]})}};post("ui/notifications/initialized",{})})();`;

/** A page that never uses `window.anton.state` has its form fields kept instead. A sandboxed page's localStorage throws, so it gets one kept with its state. */
const STATE_BOOTSTRAP = `(function(){
var p=window.parent,a=window.anton,seed=window.__antonPage||{},state=seed.state===undefined?null:seed.state,fields=seed.fields||{},own=false,applying=false,listeners=[],timer=0;
try{delete window.__antonPage}catch(x){}
function post(m,q){p.postMessage({jsonrpc:"2.0",method:m,params:q},"*")}
function same(x,y){return JSON.stringify(x)===JSON.stringify(y)}
var SKIP=/^(password|file|hidden|button|submit|reset|image)$/;
function box(el){return el.type==="checkbox"||el.type==="radio"}
function controls(){var all=document.querySelectorAll("input,select,textarea"),seen={},out=[];for(var i=0;i<all.length;i++){var el=all[i];if(SKIP.test(String(el.type||"").toLowerCase())||(el.closest&&el.closest("[data-anton-sync=off]")))continue;var base=el.id?"#"+el.id:el.name?"@"+el.name:el.tagName.toLowerCase(),n=seen[base]||0;seen[base]=n+1;out.push([n?base+"~"+n:base,el])}return out}
function read(){var out={},list=controls();for(var i=0;i<list.length;i++){var el=list[i][1];out[list[i][0]]=box(el)?el.checked:String(el.value).slice(0,20000)}return out}
function fire(el){el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}))}
function apply(next){applying=true;try{var list=controls();for(var i=0;i<list.length;i++){var k=list[i][0],el=list[i][1];if(!Object.prototype.hasOwnProperty.call(next,k))continue;var v=next[k];if(box(el)){if(el.checked!==!!v){el.checked=!!v;fire(el)}}else if(typeof v==="string"&&el.value!==v){el.value=v;fire(el)}}}finally{applying=false}}
function noteFields(){if(own||applying)return;clearTimeout(timer);timer=setTimeout(function(){timer=0;if(own)return;var now=read();if(same(now,fields))return;fields=now;post("anton/state/set",{fields:now})},250)}
["input","change","click","keyup"].forEach(function(t){document.addEventListener(t,function(e){if(e.isTrusted)noteFields()},true)});
Object.defineProperty(a,"state",{get:function(){return state},enumerable:true});
a.setState=function(v){own=true;var c=JSON.parse(JSON.stringify(v===undefined?null:v));state=c;if(!applying)post("anton/state/set",{state:c})};
a.onStateChange=function(f){own=true;if(typeof f==="function")listeners.push(f);return function(){listeners=listeners.filter(function(g){return g!==f})}};
var store=seed.storage&&typeof seed.storage==="object"?seed.storage:{},stimer=0,LIMIT=200000,has=function(o,k){return Object.prototype.hasOwnProperty.call(o,k)};
function saveStore(){clearTimeout(stimer);stimer=setTimeout(function(){stimer=0;post("anton/state/set",{storage:JSON.parse(JSON.stringify(store))})},50)}
function storage(data,save){function use(){if(save)own=true}var api={getItem:function(k){use();k=String(k);return has(data,k)?data[k]:null},setItem:function(k,v){use();k=String(k);v=String(v);var old=has(data,k)?data[k]:null;data[k]=v;if(save&&JSON.stringify(data).length>LIMIT){if(old===null)delete data[k];else data[k]=old;throw new DOMException("This page keeps up to 200 KB in localStorage.","QuotaExceededError")}if(save&&old!==v)save()},removeItem:function(k){use();k=String(k);if(has(data,k)){delete data[k];if(save)save()}},clear:function(){use();var any=false;for(var k in data)if(has(data,k)){delete data[k];any=true}if(any&&save)save()},key:function(i){use();var l=Object.keys(data);return i>=0&&i<l.length?l[i]:null}};Object.defineProperty(api,"length",{get:function(){use();return Object.keys(data).length},configurable:true});if(!window.Proxy)return api;return new Proxy(api,{get:function(t,k){if(typeof k==="symbol"||k in t)return t[k];use();return has(data,k)?data[k]:undefined},set:function(t,k,v){if(typeof k!=="symbol"&&!(k in t))api.setItem(k,v);return true},deleteProperty:function(t,k){if(typeof k!=="symbol"&&!(k in t))api.removeItem(k);return true},has:function(t,k){return k in t||(typeof k!=="symbol"&&has(data,k))},ownKeys:function(){return Object.keys(data)},getOwnPropertyDescriptor:function(t,k){if(typeof k!=="symbol"&&has(data,k))return{value:data[k],writable:true,enumerable:true,configurable:true}}})}
function install(name,value){try{Object.defineProperty(window,name,{value:value,configurable:true,enumerable:true})}catch(x){}}
install("localStorage",storage(store,saveStore));install("sessionStorage",storage({},null));
function takeStore(next){var before={},seen={},k;for(k in store)if(has(store,k)){before[k]=store[k];delete store[k]}for(k in next)if(has(next,k)&&typeof next[k]==="string")store[k]=next[k];var all=Object.keys(before).concat(Object.keys(store));for(var i=0;i<all.length;i++){k=all[i];if(seen[k])continue;seen[k]=1;var o=has(before,k)?before[k]:null,n=has(store,k)?store[k]:null;if(o!==n)try{window.dispatchEvent(new StorageEvent("storage",{key:k,oldValue:o,newValue:n,url:location.href}))}catch(x){}}}
window.addEventListener("message",function(e){if(e.source!==p)return;var d=e.data;if(!d||d.jsonrpc!=="2.0"||d.method!=="anton/state/changed"||!d.params)return;var q=d.params;if(q.storage&&typeof q.storage==="object"&&!stimer&&!same(q.storage,store))takeStore(q.storage);if(Object.prototype.hasOwnProperty.call(q,"state")&&!same(q.state,state)){state=q.state;applying=true;try{for(var i=0;i<listeners.length;i++){try{listeners[i](state)}catch(x){setTimeout(function(){throw x})}}}finally{applying=false}}if(q.fields&&!own&&!timer&&!same(q.fields,fields)){fields=q.fields;apply(fields)}});
window.addEventListener("load",function(){setTimeout(function(){if(!own&&Object.keys(fields).length)apply(fields);post("anton/state/ready",{version:Number(seed.version)||0})},0)});
})();`.replace(/\n/g, "");

/** Other addresses (data:, blob:) still go to the browser's own fetch, which the page's CSP refuses. */
const NET_BOOTSTRAP = `(function(){
var p=window.parent,own=window.fetch,Native=window.Response,n=0,waiting={};
function post(m,q){p.postMessage({jsonrpc:"2.0",method:m,params:q},"*")}
function aborted(s){return s&&s.reason!==undefined?s.reason:new DOMException("The operation was aborted.","AbortError")}
window.addEventListener("message",function(e){if(e.source!==p)return;var d=e.data;if(!d||d.jsonrpc!=="2.0"||d.method!=="anton/fetch/result"||!d.params)return;var q=d.params,w=waiting[q.id];if(!w)return;delete waiting[q.id];w.off();if(q.error){w.reject(new TypeError("Failed to fetch "+w.url+": "+q.error));return}var s=Number(q.status)||0,st=s>=200&&s<=599?s:502,body=w.head||st===204||st===205||st===304?null:q.body,r;try{r=new Native(body,{status:st,statusText:String(q.statusText||""),headers:Array.isArray(q.headers)?q.headers:[]})}catch(x){try{r=new Native(body,{status:st})}catch(y){w.reject(new TypeError("Failed to fetch "+w.url));return}}try{Object.defineProperty(r,"url",{value:String(q.url||w.url)});Object.defineProperty(r,"redirected",{value:!!q.url&&q.url!==w.url})}catch(x){}w.resolve(r)});
window.fetch=function(input,init){return new Promise(function(resolve,reject){var req;try{req=new Request(input,init)}catch(x){reject(x);return}if(!/^https?:/i.test(req.url)){resolve(own.call(window,req));return}var sig=req.signal;if(sig&&sig.aborted){reject(aborted(sig));return}var hs=[];req.headers.forEach(function(v,k){hs.push([k,v])});var m=req.method;(m==="GET"||m==="HEAD"?Promise.resolve(null):req.arrayBuffer()).then(function(b){if(sig&&sig.aborted){reject(aborted(sig));return}var id=++n,off=function(){};if(sig){var stop=function(){if(waiting[id]){delete waiting[id];reject(aborted(sig))}};sig.addEventListener("abort",stop);off=function(){sig.removeEventListener("abort",stop)}}waiting[id]={resolve:resolve,reject:reject,off:off,url:req.url,head:m==="HEAD"};post("anton/fetch",{id:id,url:req.url,method:m,headers:hs,body:b&&b.byteLength?b:null})},reject)})};
})();`.replace(/\n/g, "");

type Seed = { state: unknown; fields: Record<string, unknown>; storage?: Record<string, string>; version: number };

function seedScript(seed: Seed): string {
  const json = JSON.stringify(seed).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `<script>window.__antonPage=${json}</script>`;
}

/** Ahead of anything the page has, so its own styles still win. */
export function injectBootstrap(html: string, seed: Seed = { state: null, fields: {}, storage: {}, version: 0 }, theme: PageTheme = "dark"): string {
  const mode: PageTheme = theme === "light" ? "light" : "dark";
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${baseCss(mode)}</style><style id="anton-theme"></style>${seedScript(seed)}<script>${BOOTSTRAP}</script><script>${STATE_BOOTSTRAP}</script><script>${NET_BOOTSTRAP}</script><script>${WEBMCP_BOOTSTRAP}</script>`;
  const opening = /<head(\s[^>]*)?>/i.exec(html);
  if (opening)
    return (
      html.slice(0, opening.index + opening[0].length) +
      head +
      html.slice(opening.index + opening[0].length)
    );
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return `${html.slice(0, at)}<head>${head}</head>${html.slice(at)}`;
}

function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "page"
  );
}

export type PageEdit = { oldText: string; newText: string; replaceAll?: boolean };
export type PageInput = { title?: string; html?: string; path?: string; edits?: PageEdit[] };
/** `version` counts the agent's saves of this path, so the thread can tell a page's update from its first draft. */
export type RenderRef = { path: string; title: string; version: number };

type PageLibrary = {
  read: (id: string, path: string) => Promise<Uint8Array | null>;
  write: (id: string, path: string, bytes: Uint8Array, contentType: string) => Promise<unknown>;
};

// The sandbox's copy is read and written along with the saved one, so the agent's own read/edit tools and this one see the same page.
const LIBRARY: PageLibrary = { read: readCurrentOutput, write: saveToLibrary };

function checkHtml(html: string): Uint8Array {
  const bytes = new TextEncoder().encode(html);
  if (bytes.length > MAX_RENDER_BYTES)
    throw new InvalidInputError(
      `The page is ${Math.round(bytes.length / 1024)} KB; keep it under ${MAX_RENDER_BYTES / 1024} KB.`,
    );
  if (!/<(html|body|div|svg|canvas|main|section|table|p|h[1-6])[\s>]/i.test(html))
    throw new InvalidInputError("Write a complete HTML document.");
  return bytes;
}

/** Like the edit tool: each oldText matches exactly once (or every time with replaceAll), applied in order. */
export function applyEdits(html: string, edits: PageEdit[]): string {
  let text = html;
  for (const [index, edit] of edits.entries()) {
    const which = edits.length > 1 ? `Edit ${index + 1}: ` : "";
    if (!edit.oldText) throw new InvalidInputError(`${which}oldText is empty.`);
    const count = text.split(edit.oldText).length - 1;
    if (count === 0)
      throw new InvalidInputError(`${which}oldText is not in the page${index ? " after the edits before it" : ""}. Match it exactly, or pass the whole page as html.`);
    if (count > 1 && !edit.replaceAll)
      throw new InvalidInputError(`${which}oldText is in the page ${count} times. Add context to make it unique, or set replaceAll.`);
    // Checked before the text is built, so an edit can never grow a string far past what a page may be.
    const length = text.length + (edit.replaceAll ? count : 1) * (edit.newText.length - edit.oldText.length);
    if (length > MAX_RENDER_BYTES)
      throw new InvalidInputError(`${which}the page would be over ${MAX_RENDER_BYTES / 1024} KB; keep it under that.`);
    if (edit.replaceAll) text = text.split(edit.oldText).join(edit.newText);
    else {
      const at = text.indexOf(edit.oldText);
      text = text.slice(0, at) + edit.newText + text.slice(at + edit.oldText.length);
    }
  }
  return text;
}

/** A Library-relative path stays as it is (`outputs/x.html` is a folder in the Library); only `../outputs/` or an absolute path to it is dropped. */
function libraryPath(raw: string | undefined): string | null {
  const path = raw?.trim();
  if (!path) return null;
  return path.startsWith("../") || path.startsWith("/") ? (outputLinkPath(path) ?? path) : path.replace(/^\.\//, "");
}

// One save of a page at a time, so two edits of it in parallel each start from the other's result instead of losing one.
const saving = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (saving.get(key) ?? Promise.resolve()).then(work, work);
  const settled = run.catch(() => {});
  saving.set(key, settled);
  void settled.then(() => {
    if (saving.get(key) === settled) saving.delete(key);
  });
  return run;
}

/** A new page from `html`; or the page at `path` changed by `edits`, replaced by `html`, or, given alone, shown as the agent left it. */
/** `planning`: plan mode is on, so the agent may draw a new page but change no file that is already there. */
export async function savePage(id: string, input: PageInput, { library = LIBRARY, planning = false }: { library?: PageLibrary; planning?: boolean } = {}): Promise<RenderRef> {
  if (!(await getSessionRecord(id))) throw new NotFoundError("Session not found");
  if (input.html !== undefined && input.edits) throw new InvalidInputError("Pass html or edits, not both.");
  const named = libraryPath(input.path);
  if (!named && input.html === undefined)
    throw new InvalidInputError("Pass html for a new page, or the path of a page in the Library to change or show.");
  if (named && !isRenderPath(named)) throw new InvalidInputError(`${named} is not an HTML file in the Library (../outputs).`);
  if (planning && named && (input.html !== undefined || input.edits))
    throw new InvalidInputError("Plan mode is on: no page can be changed until the user approves your plan. Call propose_plan instead.");
  if (!named && !input.title?.trim()) throw new InvalidInputError("A new page needs a title.");
  const path = named ?? `${RENDER_DIR}/${slug(input.title!)}-${randomBytes(3).toString("hex")}.html`;
  return oneAtATime(`${id}\0${path}`, async () => {
    let html: string;
    if (!named || input.html !== undefined) html = input.html!;
    else {
      const current = await library.read(id, path);
      if (!current) throw new NotFoundError(`There is no page at ../outputs/${path}.`);
      html = new TextDecoder().decode(current);
      if (input.edits) html = applyEdits(html, input.edits);
    }
    const bytes = checkHtml(html);
    await library.write(id, path, bytes, "text/html");
    const title = input.title?.trim().slice(0, 120) || (await getPageTitle(id, path)) || pageTitle(path);
    const version = await notePage(id, path, title);
    announce({ kind: "task", id, what: "files" });
    return { path, title, version };
  });
}

export function isRenderPath(path: string): boolean {
  if (path.length > 400 || !/\.html?$/i.test(path)) return false;
  try {
    return safeRelativePath(path) === path;
  } catch {
    return false;
  }
}

export function pageTitle(path: string): string {
  const name = (path.split("/").pop() ?? path)
    .replace(/\.html?$/i, "")
    .replace(/-[0-9a-f]{6}$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return name ? name[0].toUpperCase() + name.slice(1) : "Page";
}

export async function renderPage(id: string, path: string, theme: PageTheme = "dark"): Promise<string> {
  if (!isRenderPath(path)) throw new NotFoundError("Not a page");
  // A page or asset written this reply is still only in the sandbox.
  const read = outputReader(id, { current: true });
  const [bytes, saved] = await Promise.all([read(path), getPageState(id, path)]);
  if (!bytes) throw new NotFoundError("Page not found");
  const html = await inlineAssets(new TextDecoder().decode(bytes), path, (file) => read(file).catch(() => null));
  return injectBootstrap(html, saved, theme);
}

export async function pageState(id: string, path: string) {
  if (!isRenderPath(path)) throw new NotFoundError("Not a page");
  return getPageState(id, path);
}

function checkFields(value: unknown): Record<string, string | boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InvalidInputError("Fields are an object.");
  const entries = Object.entries(value);
  if (entries.length > 2000) throw new InvalidInputError("Too many fields.");
  for (const [key, field] of entries) {
    if (key.length > 300 || (typeof field !== "string" && typeof field !== "boolean")) throw new InvalidInputError("Each field is a string or a checked state.");
  }
  return value as Record<string, string | boolean>;
}

function checkStorage(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InvalidInputError("Storage is an object.");
  const entries = Object.entries(value);
  if (entries.length > 5000) throw new InvalidInputError("Too many storage keys.");
  for (const [key, item] of entries) {
    if (key.length > 1000 || typeof item !== "string") throw new InvalidInputError("Each stored value is a string.");
  }
  return value as Record<string, string>;
}

/** `from` is the id the saving copy gave itself, so it can skip its own echo. */
export async function savePageState(id: string, path: string, body: unknown): Promise<{ version: number }> {
  if (!isRenderPath(path)) throw new NotFoundError("Not a page");
  if (!(await getSessionRecord(id))) throw new NotFoundError("Session not found");
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const change: { state?: unknown; fields?: Record<string, string | boolean>; storage?: Record<string, string> } = {};
  if ("state" in input) change.state = input.state ?? null;
  if ("fields" in input) change.fields = checkFields(input.fields);
  if ("storage" in input) change.storage = checkStorage(input.storage);
  if (new TextEncoder().encode(JSON.stringify(change)).length > MAX_STATE_BYTES)
    throw new InvalidInputError(`A page keeps up to ${MAX_STATE_BYTES / 1024} KB of state.`);
  const from = typeof input.from === "string" ? input.from.slice(0, 40) : "";
  const version = await putPageState(id, path, change, pageTitle(path));
  announce({ kind: "page", id, path, version, from });
  return { version };
}

/** Saves are batched and sent on as the frame closes. A change elsewhere is not fetched while this copy's save is pending: that save is newer. */
const FRAME_SCRIPT = `var f=document.getElementById("page"),url="/api/sessions/"+encodeURIComponent(PAGE.id)+"/page-state?path="+encodeURIComponent(PAGE.path),furl="/api/sessions/"+encodeURIComponent(PAGE.id)+"/page-fetch?path="+encodeURIComponent(PAGE.path),me=Math.random().toString(36).slice(2),known=-1,pending=null,flying=false,stale=false,timer=0,alone=window.parent===window;
function toPage(m,q){if(f.contentWindow)f.contentWindow.postMessage({jsonrpc:"2.0",method:m,params:q},"*")}
function pull(){if(pending||flying){stale=true;return}fetch(url,{cache:"no-store"}).then(function(r){return r.ok?r.json():null}).then(function(s){if(!s||!(s.version>known))return;if(pending||flying){stale=true;return}known=s.version;toPage("anton/state/changed",{state:s.state,fields:s.fields,storage:s.storage})}).catch(function(){})}
function flush(keep){clearTimeout(timer);timer=0;if(!pending||flying)return;var body=pending;pending=null;flying=true;body.from=me;fetch(url,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify(body),keepalive:keep===true}).then(function(r){return r.ok?r.json():null}).then(function(s){if(s&&s.version>known)known=s.version}).catch(function(){}).then(function(){flying=false;if(pending)flush();else if(stale){stale=false;pull()}})}
function queue(q){pending=pending||{};if(Object.prototype.hasOwnProperty.call(q,"state"))pending.state=q.state;if(q.fields&&typeof q.fields==="object")pending.fields=q.fields;if(q.storage&&typeof q.storage==="object")pending.storage=q.storage;clearTimeout(timer);timer=setTimeout(flush,150)}
function changed(q){if(q&&q.from!==me&&q.version>known)pull()}
function b64(b){var a=new Uint8Array(b),s="";for(var i=0;i<a.length;i+=32768)s+=String.fromCharCode.apply(null,a.subarray(i,i+32768));return btoa(s)}
function bytes(t){var s=atob(t||""),a=new Uint8Array(s.length);for(var i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a.buffer}
function relay(q){var id=q.id;function done(r){r.id=id;toPage("anton/fetch/result",r)}var u;try{u=new URL(String(q.url))}catch(x){done({error:"not a URL"});return}if(u.origin===location.origin){done({error:"a page can't call Anton itself"});return}fetch(furl,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({url:u.href,method:q.method,headers:q.headers,body:q.body instanceof ArrayBuffer?b64(q.body):null})}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){if(!r.ok)throw new Error(j.error||"Anton answered "+r.status);done({status:j.status,statusText:j.statusText,url:j.url,headers:j.headers,body:bytes(j.body)})})}).catch(function(e){done({error:String(e&&e.message||e)})})}
window.addEventListener("pagehide",function(){flush(true)});
var UI_METHODS={"ui/notifications/initialized":1,"ui/notifications/size-changed":1,"ui/open-link":1,"ui/message":1,"anton/webmcp/tools-changed":1,"anton/webmcp/result":1,"anton/webmcp/snapshot-result":1,"anton/webmcp/event":1};
window.addEventListener("message",function(e){var d=e.data;if(e.source===f.contentWindow){if(d&&d.jsonrpc==="2.0"&&typeof d.method==="string"&&d.method.indexOf("anton/state/")===0){var q=d.params||{};if(d.method==="anton/state/set")queue(q);else if(d.method==="anton/state/ready"){if(known<0)known=Number(q.version)||0;pull()}return}if(d&&d.jsonrpc==="2.0"&&d.method==="anton/fetch"&&d.params){relay(d.params);return}if(!alone){if(d&&d.jsonrpc==="2.0"&&typeof d.method==="string"&&Object.prototype.hasOwnProperty.call(UI_METHODS,d.method))window.parent.postMessage(d,location.origin)}else if(d&&d.method==="ui/open-link"&&d.params&&/^https?:/.test(d.params.url))window.open(d.params.url,"_blank","noopener")}else if(e.source===window.parent&&e.origin===location.origin){if(d&&d.method==="anton/page-changed"){changed(d.params);return}if(d&&d.jsonrpc==="2.0"&&d.method==="ui/notifications/host-context-changed"&&d.params&&(d.params.theme==="light"||d.params.theme==="dark")){document.documentElement.style.colorScheme=d.params.theme;f.style.colorScheme=d.params.theme}if(f.contentWindow)f.contentWindow.postMessage(d,"*")}});
if(alone&&window.EventSource){var events=new EventSource("/api/events"),dropped=false;events.onmessage=function(e){var c;try{c=JSON.parse(e.data)}catch(x){return}if(c&&c.kind==="page"&&c.id===PAGE.id&&c.path===PAGE.path)changed(c)};events.onerror=function(){dropped=true};events.onopen=function(){if(dropped){dropped=false;pull()}}}`;

const escapeHtml = (value: string) => value.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

export function renderFrame(
  id: string,
  path: string,
  title = pageTitle(path),
  theme: PageTheme = "dark",
): { html: string; csp: string } {
  if (!isRenderPath(path)) throw new NotFoundError("Not a page");
  const mode: PageTheme = theme === "light" ? "light" : "dark";
  const nonce = randomBytes(16).toString("base64");
  const src = `/api/sessions/${encodeURIComponent(id)}/render?path=${encodeURIComponent(path)}${mode === "light" ? "&theme=light" : ""}`;
  const page = JSON.stringify({ id, path }).replace(/</g, "\\u003c");
  const bg = mode === "light" ? "#ffffff" : "#0b0b0b";
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>:root{color-scheme:${mode}}html,body{margin:0;height:100%;background:transparent}body{background:${bg}}html.framed body{background:transparent}iframe{display:block;border:0;width:100%;height:100%;color-scheme:${mode}}html:not(.framed) body{box-sizing:border-box;padding:28px 0}</style><script nonce="${nonce}">if(window.parent!==window)document.documentElement.className="framed"</script></head><body><iframe id="page" title="Page" sandbox="allow-scripts allow-forms" src="${src}"></iframe><script nonce="${nonce}">(function(){var PAGE=${page};${FRAME_SCRIPT}})();</script></body></html>`;
  return { html, csp: frameCsp(nonce) };
}

export async function pageFrame(id: string, path: string, theme: PageTheme = "dark"): Promise<{ html: string; csp: string }> {
  if (!isRenderPath(path)) throw new NotFoundError("Not a page");
  return renderFrame(id, path, (await getPageTitle(id, path)) ?? pageTitle(path), theme);
}
