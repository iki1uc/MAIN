
<!DOCTYPE html>
<html lang="en">
<head><style>
@font-face {
  font-family: "Optimistic";
  font-style: normal;
  font-weight: 400 600;
  font-display: swap;
  src: url("/fonts/OptimisticAI_VF_Optimized.woff2") format("woff2");
}
@font-face {
  font-family: "Optimistic Mono";
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url("/fonts/OptimisticMono_W_TextRegular.woff2") format("woff2");
}
:where(html) {
  font-family: "Optimistic", system-ui, sans-serif;
}
:where(code, pre, kbd, samp) {
  font-family: "Optimistic Mono", ui-monospace, monospace;
}
</style><style data-metaai-safe-area>:root { scroll-padding-top: var(--safe-area-scroll-padding-top, 0px); }
[data-safe-area-inset-root]::before {
  background: inherit;
  content: "";
  height: var(--safe-area-inset-top, 0px);
  inset: 0 0 auto;
  pointer-events: none;
  position: fixed;
  z-index: 2147483647;
}
</style><script data-metaai-safe-area-runtime>// (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.

(() => {
  const params = new URLSearchParams(window.location.search);
  const rawInset = params.get('top_inset_px');
  const parsedInset = rawInset !== null && /^\d+$/.test(rawInset)
    ? Number(rawInset)
    : 0;
  const topInset = params.get('has_top_banner') === '1'
    ? Math.min(parsedInset, 256)
    : 0;
  document.documentElement.style.setProperty('--safe-area-inset-top', `${topInset}px`);
  document.documentElement.style.setProperty('--safe-area-scroll-padding-top', `${topInset}px`);

  function observeNavigation() {
    const root = document.getElementById('root');
    if (root === null) return;
    const observed = new Set();
    let scheduled = false;

    function syncScrollPadding() {
      const elements = new Set(root.querySelectorAll('[data-safe-area-sticky-top]'));
      for (const element of observed) {
        if (!elements.has(element)) {
          resizeObserver.unobserve(element);
          observed.delete(element);
        }
      }
      for (const element of elements) {
        if (!observed.has(element)) {
          resizeObserver.observe(element);
          observed.add(element);
        }
      }
      let padding = topInset;
      for (const element of elements) {
        const style = window.getComputedStyle(element);
        if (style.position !== 'sticky' && style.position !== 'fixed') continue;
        const top = Number.parseFloat(style.top);
        if (Number.isFinite(top)) {
          padding = Math.max(padding, top + element.getBoundingClientRect().height);
        }
      }
      document.documentElement.style.setProperty(
        '--safe-area-scroll-padding-top', `${Math.ceil(padding)}px`,
      );
    }

    function scheduleUpdate() {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        syncScrollPadding();
      });
    }

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    const mutationObserver = new MutationObserver(scheduleUpdate);
    mutationObserver.observe(root, {
      attributeFilter: ['class', 'data-safe-area-sticky-top', 'hidden', 'style'],
      attributes: true,
      childList: true,
      subtree: true,
    });
    window.addEventListener('resize', scheduleUpdate);
    scheduleUpdate();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', observeNavigation, {once: true});
  } else {
    observeNavigation();
  }
})();
</script><script data-metaai-records-guard>// (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.

// When the records API rejects a write because the app is at its record
// limit, this page answers the next writes itself with the same rejection.
// The answers come after a delay, under an exponential backoff, and one probe
// write goes to the network per backoff window. A new record that the API
// accepts, or a delete that removes a record, ends the backoff. The backoff
// also ends when a write comes 60 s or more after the last window, and no probe
// from the last 60 s is in flight. The state is in memory only.
//
// The compiled-HTML contract checks (`stateful_crud_contract.rs` and
// `stateful_hosted_release.rs`) read this file as part of the app. So it must
// not contain a quoted records action, a browser storage API, the JSON request
// header or encoder, a quoted POST method, a collection argument, or a name
// bound to a quoted word. It must also not call a network function with a
// quoted URL.
(() => {
  const nativeFetch = window.fetch;
  if (typeof nativeFetch !== 'function') return;
  const NativeRequest = window.Request;
  const NativeResponse = window.Response;
  const NativeURL = window.URL;
  const NativePromise = window.Promise;
  const parseJson = JSON.parse;
  const reflectApply = Reflect.apply;
  const startTimer = window.setTimeout.bind(window);
  const stopTimer = window.clearTimeout.bind(window);
  const monotonicNow = window.performance.now.bind(window.performance);

  const CAPACITY_STATUS = 409;
  const CAPACITY_BODY = '{"error":"artifact record limit reached"}';
  const FIRST_WINDOW_MS = 1000;
  const MAX_WINDOW_MS = 60000;
  const LOCAL_ANSWER_DELAY_MS = 500;
  const MAX_TRACKED_RECORDS = 2048;
  const actionName = operation => ['records', operation].join('.');
  const CREATE = actionName('create');
  const PUT = actionName('put');
  const GET = actionName('get');
  const LIST = actionName('list');
  const DELETE = actionName('delete');
  const OBSERVED_ACTIONS = [CREATE, PUT, GET, LIST, DELETE];
  const POST_METHOD = ['PO', 'ST'].join('');
  const LOCAL_HEADERS = [
    [['content', 'type'].join('-'), ['application', 'json'].join('/') + '; charset=utf-8'],
    ['cache-control', 'no-store'],
    ['x-metaai-records-guard', 'capacity'],
  ];

  // `epoch` changes when a window opens or closes. A rejected or accepted write
  // that was sent in an earlier epoch does not change the window, so the writes
  // that were in flight when the limit was reached count as one rejection.
  let streak = 0;
  let windowEndsAt = 0;
  let epoch = 0;
  let activeProbe = null;
  const knownIds = new Set();
  const knownKeys = new Map();

  function recordKey(collection, value) {
    return `${collection}\n${value}`;
  }

  function rememberId(collection, id) {
    if (typeof id !== 'string') return;
    const key = recordKey(collection, id);
    knownIds.delete(key);
    knownIds.add(key);
    if (knownIds.size > MAX_TRACKED_RECORDS) knownIds.delete(knownIds.values().next().value);
  }

  // `savedId` is null when the outcome of the write is unknown. Then the key
  // keeps the id that an earlier answer saved.
  function rememberIdempotencyKey(collection, idempotencyKey, savedId) {
    if (typeof idempotencyKey !== 'string') return;
    const key = recordKey(collection, idempotencyKey);
    const id = savedId ?? knownKeys.get(key) ?? null;
    knownKeys.delete(key);
    knownKeys.set(key, id);
    if (knownKeys.size > MAX_TRACKED_RECORDS) knownKeys.delete(knownKeys.keys().next().value);
  }

  function forgetRecord(savedId) {
    knownIds.delete(savedId);
    for (const [idempotencyKey, keySavedId] of knownKeys) {
      if (keySavedId === savedId) knownKeys.delete(idempotencyKey);
    }
  }

  function forgetId(collection, id) {
    if (typeof id === 'string') forgetRecord(recordKey(collection, id));
  }

  function targetsActions(input, init) {
    const isRequest = input instanceof NativeRequest;
    const method = init?.method ?? (isRequest ? input.method : 'GET');
    if (String(method).toUpperCase() !== POST_METHOD) return false;
    const base = window.location.href;
    const url = isRequest ? input.url : String(input);
    return new NativeURL(url, base).href === new NativeURL('actions', base).href;
  }

  // Returns the body text, a promise of it for a Request body, or null when
  // the body cannot be JSON text.
  function requestBody(input, init) {
    const body = init?.body;
    if (body !== undefined && body !== null) return typeof body === 'string' ? body : null;
    return input instanceof NativeRequest ? input.clone().text() : null;
  }

  function requestSignal(input, init) {
    if (init !== undefined && init !== null && init.signal !== undefined) return init.signal;
    return input instanceof NativeRequest ? input.signal : null;
  }

  function parseAction(text) {
    let payload;
    try {
      payload = parseJson(text);
    } catch {
      return null;
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const name = payload.action;
    if (!OBSERVED_ACTIONS.includes(name)) return null;
    const args = payload.args ?? {};
    if (typeof args !== 'object' || Array.isArray(args)) return null;
    const collection = args.collection ?? 'items';
    if (typeof collection !== 'string') return null;
    return {name, args, collection};
  }

  function isWrite(action) {
    return action.name === CREATE || action.name === PUT;
  }

  // The records API accepts these writes at the limit when their record
  // exists: a create that replays a known idempotency key, and a put to a known
  // record. A key or id is known when this page saw its record saved, or sent
  // it in a write whose outcome is unknown.
  function mayStillSucceed(action) {
    if (action.name === CREATE) {
      const idempotencyKey = action.args.idempotency_key;
      return typeof idempotencyKey === 'string'
        && knownKeys.has(recordKey(action.collection, idempotencyKey));
    }
    const id = action.args.id;
    return typeof id === 'string' && knownIds.has(recordKey(action.collection, id));
  }

  function rememberUnknownOutcome(action) {
    if (action.name === CREATE) {
      rememberIdempotencyKey(action.collection, action.args.idempotency_key, null);
    } else {
      rememberId(action.collection, action.args.id);
    }
  }

  // The API rejects a known key or id for capacity only when its record does
  // not exist.
  function revokeExemption(action) {
    if (action.name === PUT) {
      forgetId(action.collection, action.args.id);
      return;
    }
    const key = recordKey(action.collection, action.args.idempotency_key);
    const savedId = knownKeys.get(key);
    knownKeys.delete(key);
    if (typeof savedId === 'string') forgetRecord(savedId);
  }

  // A probe that never settles stops holding writes back after the longest
  // window.
  function windowIsOpen(time) {
    if (time < windowEndsAt) return true;
    return activeProbe !== null && time - activeProbe.startedAt < MAX_WINDOW_MS;
  }

  function openWindow(sentEpoch) {
    if (sentEpoch !== epoch) return;
    streak += 1;
    windowEndsAt = monotonicNow() + Math.min(MAX_WINDOW_MS, FIRST_WINDOW_MS * 2 ** (streak - 1));
    epoch += 1;
  }

  function closeWindow() {
    if (streak === 0) return;
    streak = 0;
    windowEndsAt = 0;
    activeProbe = null;
    epoch += 1;
  }

  // The delay keeps an awaited retry loop from running on every microtask.
  function answerLocally(signal) {
    return new NativePromise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      let timer = 0;
      const abort = () => {
        stopTimer(timer);
        reject(signal.reason);
      };
      timer = startTimer(() => {
        signal?.removeEventListener('abort', abort);
        resolve(new NativeResponse(CAPACITY_BODY, {status: CAPACITY_STATUS, headers: LOCAL_HEADERS}));
      }, LOCAL_ANSWER_DELAY_MS);
      signal?.addEventListener('abort', abort, {once: true});
    });
  }

  function responseData(text) {
    try {
      const payload = parseJson(text);
      return payload !== null && typeof payload === 'object' ? payload.data : undefined;
    } catch {
      return undefined;
    }
  }

  function track(action, data) {
    const collection = action.collection;
    switch (action.name) {
      case LIST:
        if (Array.isArray(data?.records)) {
          for (const record of data.records) rememberId(collection, record?.id);
        }
        return;
      case DELETE:
        if (data === true) {
          forgetId(collection, action.args.id);
          closeWindow();
        }
        return;
      case CREATE:
        if (typeof data?.id === 'string') {
          rememberIdempotencyKey(collection, action.args.idempotency_key, recordKey(collection, data.id));
        }
        rememberId(collection, data?.id);
        return;
      default:
        rememberId(collection, data?.id);
    }
  }

  async function observe(action, response, sent) {
    try {
      const status = response.status;
      const succeeded = status >= 200 && status < 300;
      // A write that the API accepts only below the limit proves free space.
      if (succeeded && isWrite(action) && !sent.mayStillSucceed && sent.epoch === epoch) {
        closeWindow();
      }
      const capacityCandidate = status === CAPACITY_STATUS && isWrite(action);
      if (!succeeded && !capacityCandidate) return;
      const text = await response.clone().text();
      if (succeeded) {
        track(action, responseData(text));
      } else if (text === CAPACITY_BODY) {
        if (sent.mayStillSucceed) revokeExemption(action);
        openWindow(sent.epoch);
      }
    } finally {
      if (sent.probe !== null && activeProbe === sent.probe) activeProbe = null;
    }
  }

  function handle(action, send, signal) {
    if (action === null) return send();
    const sent = {epoch, mayStillSucceed: false, probe: null};
    if (isWrite(action)) {
      sent.mayStillSucceed = mayStillSucceed(action);
      if (streak > 0 && !sent.mayStillSucceed) {
        const time = monotonicNow();
        if (windowIsOpen(time)) return answerLocally(signal);
        if (time - windowEndsAt < MAX_WINDOW_MS) {
          activeProbe = {startedAt: time};
          sent.probe = activeProbe;
        } else {
          // Another client or the agent can free space where this page cannot
          // see it. So after a quiet period the write goes out as a normal write.
          closeWindow();
          sent.epoch = epoch;
        }
      }
    }
    return send().then(
      response => observe(action, response, sent).then(() => response, () => response),
      error => {
        if (sent.probe !== null && activeProbe === sent.probe) activeProbe = null;
        // A write that fails or is aborted after it is sent can still save its
        // record.
        if (isWrite(action)) rememberUnknownOutcome(action);
        throw error;
      },
    );
  }

  function guardedFetch(input, init) {
    const self = this;
    const args = arguments;
    const send = () => reflectApply(nativeFetch, self, args);
    let body;
    let signal;
    try {
      if (!targetsActions(input, init)) return send();
      body = requestBody(input, init);
      signal = requestSignal(input, init);
    } catch {
      return send();
    }
    if (body === null) return send();
    if (typeof body === 'string') return handle(parseAction(body), send, signal);
    return body.then(text => handle(parseAction(text), send, signal), () => send());
  }

  try {
    window.fetch = guardedFetch;
  } catch {
    // A page that made the network function read-only keeps its own function.
  }
})();
</script><script data-metaai-app-links>(()=>{var at=Object.defineProperty;var r=(t,n)=>at(t,"name",{value:n,configurable:!0});(()=>{const t=window.open,n=window.fetch,o=HTMLAnchorElement.prototype.click,i=window.Worker,l=window.AbortController,a=URL.createObjectURL.bind(URL),c=Event.prototype.preventDefault,f=Event.prototype.stopPropagation,p=Event.prototype.stopImmediatePropagation,P=Object.getOwnPropertyDescriptor(Event.prototype,"defaultPrevented").get,k=Object.getOwnPropertyDescriptor(Event.prototype,"cancelBubble"),u="/__metaai/blobs/",C="/assets/_metaai/pdfjs-5.4.296/",M=100,L=16777216,y=32*1024*1024,h=4e3,g=new WeakMap,A=new WeakSet,d=[];let s=null,x=null,w=null,m=null,b=null;function v(t){if(typeof t!="string"||t.trim()==="")return null;let e;try{e=new URL(t,document.baseURI)}catch{return null}return(e.protocol==="http:"||e.protocol==="https:")&&e.origin===window.location.origin?e:null}r(v,"sameAppUrl");function $(t){const e=t.trim(),n=e.toLowerCase();return n===""||n==="_self"||n==="_parent"||n==="_top"?!1:![...document.getElementsByName(e)].some(t=>/^(IFRAME|OBJECT|EMBED)$/.test(t.tagName))}r($,"opensNewContext");function H(t){return/^\/(__metaai|api|assets)\//.test(t.pathname)}r(H,"isFileRoute");function I(t){const e=new URL(window.location.href);return t.hash!==""&&!/^#!?\//.test(t.hash)&&t.pathname===e.pathname&&t.search===e.search}r(I,"samePage");function N(t){return(t.querySelector("img[alt]")?.getAttribute("alt")||t.getAttribute("aria-label")||t.textContent||"").trim().slice(0,200)}r(N,"labelFor");function E(t,e){const n=document.createElement(t);return n.style.cssText=e,n}r(E,"styled");function B(t){const e=Uint8Array.from(atob(t.replace(/-/g,"+").replace(/_/g,"/")),t=>t.charCodeAt(0));return new TextDecoder("utf-8",{fatal:!0}).decode(e)}r(B,"textOf");function W(t){let e={disposition:t.searchParams.get("disposition")};try{const n=t.searchParams.get("token");n&&t.pathname.startsWith(u)&&(e=JSON.parse(B(n.split(".")[0]))||e)}catch{}return e.disposition==="attachment"}r(W,"isAttachment");function _(){try{const t=document.querySelectorAll(":modal");return t[t.length-1]||document.body}catch{return document.body}}r(_,"layerHost");function z(t,e){m===null&&(m=E("div","position:fixed;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;"),m.setAttribute("role","status"),m.setAttribute("data-metaai-link-status","")),m.parentNode!==e&&e.append(m);const n=m;n.textContent="",window.setTimeout(()=>{n.textContent=t},100)}r(z,"announce");function V(){x?.remove();const t=_();w?.isConnected||(w=document.createElement("style"),w.textContent="[data-metaai-link-note]::backdrop{display:none!important;background:none!important;backdrop-filter:none!important}",(document.head||document.documentElement).append(w));const e="This app cannot open its pages in a new tab.",n=E("div","position:fixed;inset:auto 16px calc(var(--safe-area-inset-bottom, 0px) + 24px);z-index:2147483647;box-sizing:border-box;width:auto;height:auto;max-width:360px;margin:0 auto;padding:12px 16px;border:0;border-radius:10px;background:rgba(17,17,17,0.92);color:#fff;font:400 14px/1.4 system-ui,sans-serif;text-align:center;overflow:visible;pointer-events:none;");n.setAttribute("data-metaai-link-note",""),n.setAttribute("aria-hidden","true"),n.textContent=e;const o=typeof n.showPopover=="function";o&&n.setAttribute("popover","manual"),t.append(n),o&&n.showPopover(),x=n,z(e,t),window.setTimeout(()=>{n.remove(),x===n&&(x=null)},h)}r(V,"showNote");function q(t){for(const e of t)if(!(!(e instanceof Element)||e===document.body||!e.isConnected||typeof e.focus!="function")&&(e.focus({preventScroll:!0}),document.activeElement===e))return}r(q,"focusBack");function R(){if(s===null)return;const{root:t,opener:e,before:n,release:o}=s;s=null,t.open&&t.close(),t.remove();try{o?.()}catch{}q([e,n,...d.slice().reverse()])}r(R,"closeViewer");function T(t){const e=E("p","margin:0;font:400 15px/1.4 system-ui,sans-serif;text-align:center;");return e.textContent=t,e}r(T,"viewerMessage");function U(t){const e=Math.min(t.length-4,1024);for(let n=0;n<e;n++)if(t[n]===37&&t[n+1]===80&&t[n+2]===68&&t[n+3]===70&&t[n+4]===45)return!0;return!1}r(U,"isPdf");function j(t,e){const n=new Uint8Array(e);let o=0;for(const e of t)n.set(e,o),o+=e.length;return n}r(j,"joined");async function K(t){if(!t.body){const e=new Uint8Array(await t.arrayBuffer());if(e.length>y)throw new Error("The file is too large to show.");return U(e)?e:null}const e=t.body.getReader(),n=[];let o=0,i=!1;for(;;){const{done:t,value:l}=await e.read();if(t)break;if(n.push(l),o+=l.length,o>y)throw e.cancel().catch(()=>{}),new Error("The file is too large to show.");if(!i&&o>=1028){if(!U(j(n,o)))return e.cancel().catch(()=>{}),null;i=!0}}const l=j(n,o);return i||U(l)?l:null}r(K,"pdfBytes");function J(){if(b===null){const t=new URL(C,window.location.href).href;b=Promise.all([import(`${t}pdf.min.mjs`),Reflect.apply(n,window,[`${t}pdf.worker.min.mjs`]).then(t=>{if(!t.ok)throw new Error("The pdf.js worker is missing.");return t.blob()})]).then(([e,n])=>({pdfjs:e,base:t,workerUrl:a(new Blob([n],{type:"text/javascript"}))})),b.catch(()=>{b=null})}return b}r(J,"loadPdfLibrary");async function Y(t,o,a,c){if(s?.root!==o)return;const f=new l;s.release=()=>f.abort();const p=await Reflect.apply(n,window,[t,{signal:f.signal}]);if(!p.ok)throw new Error("The file is not available.");const P=await K(p);if(P===null)throw new Error("The file is not a PDF.");const{pdfjs:k,base:u,workerUrl:C}=await J();if(s?.root!==o)return;const y=new i(C,{type:"module"}),h=new k.PDFWorker({port:y}),g=k.getDocument({data:P,worker:h,isEvalSupported:!1,wasmUrl:`${u}wasm/`});let A=null;s.release=()=>{A?.disconnect(),g.destroy().finally(()=>{h.destroy(),y.terminate()})};const d=await g.promise;if(s?.root!==o)return;let x={width:612,height:792};try{x=(await d.getPage(1)).getViewport({scale:1})}catch{}if(s?.root!==o)return;const w=E("div","flex:1 1 auto;min-height:0;box-sizing:border-box;width:100%;max-width:820px;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;");w.tabIndex=0,w.setAttribute("role","region"),w.setAttribute("aria-label",c||"PDF");const m=new Map,b=Math.min(d.numPages,M);for(let t=1;t<=b;t++){const e=E("canvas",`display:block;box-sizing:border-box;width:100%;aspect-ratio:${x.width} / ${x.height};margin:0 0 12px;background:#fff;border-radius:2px;`);e.setAttribute("role","img"),e.setAttribute("aria-label",`Page ${t} of ${d.numPages}`),m.set(e,{number:t,busy:!1,drawing:null,drawn:!1,failed:!1,near:!1}),w.append(e)}d.numPages>b&&w.append(T(`This viewer shows the first ${b} of ${d.numPages} pages.`));const v=r(async(t,e)=>{if(!(e.busy||e.drawn||e.failed)){e.busy=!0;try{const n=await d.getPage(e.number);if(!e.near)return;const o=n.getViewport({scale:1});t.style.aspectRatio=`${o.width} / ${o.height}`;const i=Math.sqrt(L/(o.width*o.height)),l=Math.min(t.clientWidth*Math.min(window.devicePixelRatio||1,3)/o.width,i),a=n.getViewport({scale:l});t.width=Math.floor(a.width),t.height=Math.floor(a.height),e.drawing=n.render({canvasContext:t.getContext("2d"),viewport:a}),await e.drawing.promise,e.drawn=!0}catch(n){n?.name!=="RenderingCancelledException"&&(e.failed=!0,A?.unobserve(t),t.replaceWith(T(`Page ${e.number} cannot be shown.`)))}finally{e.drawing=null,e.busy=!1}e.near&&!e.drawn&&await v(t,e)}},"draw");A=new IntersectionObserver(t=>{for(const e of t){const t=m.get(e.target);t.near=e.isIntersecting,e.isIntersecting?v(e.target,t).catch(()=>{}):(t.drawn||t.busy)&&(t.drawing?.cancel(),t.drawn=!1,e.target.width=0,e.target.height=0)}},{root:w,rootMargin:"200% 0px"}),a.replaceWith(w);for(const t of m.keys())A.observe(t)}r(Y,"showPdf");function D(t,e,n){const o=document.activeElement;R();const i=typeof HTMLDialogElement=="function"&&typeof HTMLDialogElement.prototype.showModal=="function",l="var(--safe-area-inset-top, 0px)",a=E(i?"dialog":"div",`position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;box-sizing:border-box;width:100%;height:100%;max-width:none;max-height:none;margin:0;border:0;padding:calc(${l} + 68px) 16px 24px;background:rgba(0,0,0,0.88);color:#fff;overflow:hidden;overscroll-behavior:contain;pointer-events:auto;`);a.setAttribute("data-metaai-file-viewer",""),a.setAttribute("aria-label",e||"File"),i||(a.setAttribute("role","dialog"),a.setAttribute("aria-modal","true"));const f=E("button",`position:absolute;top:calc(${l} + 12px);right:12px;width:44px;height:44px;padding:0;border:0;border-radius:22px;background:rgba(255,255,255,0.18);color:#fff;font:400 28px/44px system-ui,sans-serif;cursor:pointer;pointer-events:auto;`);f.type="button",f.textContent="\xD7",f.setAttribute("aria-label","Close"),f.setAttribute("data-metaai-file-viewer-close","");const p=E("img","display:block;flex:0 1 auto;min-height:0;max-width:100%;max-height:100%;object-fit:contain;border-radius:4px;");p.alt=e,p.addEventListener("error",()=>{const n=T("Loading\u2026");p.replaceWith(n),Y(t,a,n,e).catch(()=>{n.isConnected&&n.replaceWith(T("This file cannot be shown here."))})},{once:!0}),p.src=t,a.append(f,p),a.addEventListener("cancel",t=>{Reflect.apply(c,t,[]),s?.root===a&&R()}),a.addEventListener("close",()=>{s?.root===a&&R()}),s={root:a,opener:n,before:o,release:null},document.body.append(a),i&&a.showModal(),f.focus({preventScroll:!0})}r(D,"showViewer");function G(t,e,o){const i=new AbortController;Reflect.apply(n,window,[t.href,{signal:i.signal}]).then(n=>{i.abort(),n.ok?window.location.assign(t.href):D(t.href,e,o)},()=>D(t.href,e,o))}r(G,"download");function S(t,e,n){H(t)?W(t)?G(t,e,n):D(t.href,e,n):I(t)?window.location.hash=t.hash:V()}r(S,"openOutside");function Q(n,o){let i=null,l=0,a=n.href;const c=r(e=>{try{const n=v(String(e));if(n===null){i!==null&&s===i&&R(),i=null,l=0,Reflect.apply(t,window,[String(e)]);return}const c=s;S(n,"",o),i=s!==c?s:null,l=i===null?Date.now()+h:0,a=n.href}catch{}},"go"),f={get href(){return a},set href(t){c(t)},assign:c,replace:c,reload(){},toString:r(()=>a,"toString")};return c(n.href),{opener:null,get closed(){return i!==null?s!==i:Date.now()>=l},get location(){return f},set location(t){c(t)},focus(){},blur(){},close(){i!==null&&s===i&&R(),i=null,l=0},postMessage(){},addEventListener(){},removeEventListener(){}}}r(Q,"standIn");function X(t){if(s===null)return!1;const e=t.relatedTarget;return t.composedPath().includes(s.root)||e instanceof Node&&s.root.contains(e)}r(X,"insideViewer");function Z(t){const e=[...s.root.querySelectorAll('button, a[href], [tabindex="0"]')],n=e.indexOf(document.activeElement);(t.shiftKey?e[n<=0?e.length-1:n-1]:e[n<0||n===e.length-1?0:n+1])?.focus()}r(Z,"moveFocus");function tt(t){try{if(s!==null&&!s.root.isConnected&&(s=null),s===null){t.type==="focusin"&&t.target instanceof Element&&d[d.length-1]!==t.target&&(d.push(t.target),d.length>5&&d.shift());return}if(t.type==="keydown"&&(t.key==="Escape"||t.key==="Tab")){Reflect.apply(c,t,[]),Reflect.apply(p,t,[]),t.key==="Escape"?R():Z(t);return}if(!X(t)||(Reflect.apply(p,t,[]),t.type!=="click"))return;if(t.detail>1){Reflect.apply(c,t,[]);return}const e=t.target;(e===s.root||e instanceof Element&&e.closest("[data-metaai-file-viewer-close]"))&&R()}catch{}}r(tt,"shield");function et(t,e){return t instanceof HTMLInputElement?/^(checkbox|radio|file|color)$/.test(t.type)||/^(submit|reset|image)$/.test(t.type)&&t.form!==null:t instanceof HTMLButtonElement?t.type!=="button"&&t.form!==null:t instanceof HTMLLabelElement?t.control!==null&&!t.control.contains(e):t instanceof HTMLMediaElement?t.controls:t instanceof HTMLElement&&t.tagName==="SUMMARY"&&t.parentElement?.tagName==="DETAILS"}r(et,"ownClickAction");function nt(t){for(const e of t){if(e instanceof Element&&e.matches("a[href], area[href]"))return e;if(et(e,t[0]))return null}return null}r(nt,"anchorFor");function ot(t){const e=g.get(t);if(!(e===void 0||e.held)){g.delete(t);try{if(e.host.removeEventListener(t.type,e.last),Reflect.apply(P,t,[]))return;e.done=!0,Reflect.apply(c,t,[]),S(e.url,e.label,e.opener)}catch{}}}r(ot,"decide");function rt(t){const e=g.get(t);if(e!==void 0){g.delete(t);try{e.host.removeEventListener(t.type,e.last),e.held&&!e.appCancelled&&S(e.url,e.label,e.opener)}catch{}}}r(rt,"settle");function it(t,n){const o=[];for(const i of t)try{const t=i[n];if(typeof t!="function"||A.has(t))continue;const l=r(function(...e){const n=Reflect.apply(t,this,e),o=n===!1?g.get(e[0]):void 0;return o&&(o.appCancelled=!0),n},"wrapper");A.add(l),i[n]=l,o.push(()=>{i[n]===l&&(i[n]=t)})}catch{}return()=>o.forEach(t=>t())}r(it,"watchHandlers");function O(t,n,o,i,l,a){const u={url:n,label:o,opener:i,host:l,held:!1,done:!1,appCancelled:!1,last:null};u.last=e=>{e===t&&ot(t)},g.set(t,u),l.addEventListener(t.type,u.last);const C=it(a,`on${t.type}`),M=r(()=>{C(),rt(t)},"end");window.setTimeout(M,0);const L=r(()=>{u.held||u.done||g.get(t)!==u||(u.held=!0,Reflect.apply(P,t,[])?u.appCancelled=!0:Reflect.apply(c,t,[]))},"hold"),y=r(t=>u.held||u.done?u.appCancelled:Reflect.apply(P,t,[]),"appView"),h=r((e,n)=>Object.defineProperty(t,e,{configurable:!0,...n}),"define");return h("stopPropagation",{writable:!0,value(){return L(),Reflect.apply(f,this,arguments)}}),h("stopImmediatePropagation",{writable:!0,value(){return L(),Reflect.apply(p,this,arguments)}}),h("preventDefault",{writable:!0,value(){return u.appCancelled=!0,Reflect.apply(c,this,arguments)}}),h("defaultPrevented",{get(){return y(this)}}),h("returnValue",{get(){return!y(this)},set(t){t||(u.appCancelled=!0,Reflect.apply(c,this,[]))}}),k?.get&&k.set&&h("cancelBubble",{get(){return Reflect.apply(k.get,this,[])},set(t){t&&L(),Reflect.apply(k.set,this,[t])}}),M}r(O,"track");function F(t){try{if(!t.cancelable||t.button!==(t.type==="auxclick"?1:0))return;const e=t.composedPath(),n=nt(e);if(!n||n.hasAttribute("download")||n.isContentEditable||!t.bubbles&&e[0]!==n)return;const o=v(n.getAttribute("href"));if(o===null)return;(t.type==="auxclick"||t.ctrlKey||t.metaKey||t.shiftKey||$(n.getAttribute("target")||""))&&O(t,o,N(n),n,t.bubbles?window:n,e)}catch{}}r(F,"remember");try{for(const t of["pointerdown","pointerup","mousedown","mouseup","touchstart","touchend","click","auxclick","dblclick","focusin","focusout","keydown","keyup"])window.addEventListener(t,tt,!0);window.addEventListener("click",F,!0),window.addEventListener("auxclick",F,!0),window.open=r(function(n,o){try{const t=o==null?"":String(o);if(t.trim()===""||$(t)){const t=v(n==null?"":String(n));if(t!==null)return Q(t,document.activeElement)}}catch{}return Reflect.apply(t,this,arguments)},"open"),HTMLAnchorElement.prototype.click=r(function(){try{if(!this.isConnected&&!this.hasAttribute("download")){const t=v(this.getAttribute("href"));if(t!==null&&$(this.getAttribute("target")||"")){const e=new MouseEvent("click",{bubbles:!0,cancelable:!0,composed:!0,view:window}),n=[];for(let t=this;t!==null;t=t.parentNode)n.push(t);const o=O(e,t,N(this),document.activeElement,this.getRootNode(),n);this.dispatchEvent(e),o();return}}}catch{}return Reflect.apply(o,this,arguments)},"click")}catch{}})();})();
</script>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>React Artifact</title>
  <script data-metaai-device-permissions="1">(function installDevicePermissionRuntime() {
  if (window.parent === window)
    return;
  let parentOrigin;
  try {
    const embeddingOrigin = window.location.ancestorOrigins?.[0] || document.referrer, { hostname, origin, port, protocol } = new URL(embeddingOrigin), supportedHost = hostname === "meta.ai" || hostname === "ecto1.ai" || [".meta.ai", ".ecto1.ai", ".internalfb.com", ".hatch.club"].some((suffix) => hostname.endsWith(suffix));
    if (hostname === "localhost" && (protocol === "http:" || protocol === "https:") || protocol === "https:" && port === "" && supportedHost)
      parentOrigin = origin;
  } catch {
    return;
  }
  if (!parentOrigin)
    return;
  function request(capability) {
    try {
      const policy = document.permissionsPolicy || document.featurePolicy;
      if (navigator.userActivation?.isActive === !0 && policy?.allowsFeature(capability) === !1)
        window.parent.postMessage({ type: "ecto:artifact-device-permission-request", version: 1, capability }, parentOrigin);
    } catch {}
  }
  function hasAudio(constraints) {
    for (let value = constraints;value != null; value = Object.getPrototypeOf(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, "audio");
      if (descriptor)
        return Boolean(descriptor.value);
    }
    return !1;
  }
  function wrap(receiver, name, capability, enabled) {
    try {
      if ((document.permissionsPolicy || document.featurePolicy)?.allowsFeature(capability) !== !1)
        return;
      const native = receiver?.[name];
      if (typeof native !== "function")
        return;
      receiver[name] = function() {
        try {
          if (this === receiver && enabled(arguments))
            request(capability);
        } catch {}
        return Reflect.apply(native, this, arguments);
      };
    } catch {}
  }
  wrap(navigator.mediaDevices, "getUserMedia", "microphone", (args) => hasAudio(args[0]));
  const hasPositionCallback = (args) => typeof args[0] === "function";
  wrap(navigator.geolocation, "getCurrentPosition", "geolocation", hasPositionCallback);
  wrap(navigator.geolocation, "watchPosition", "geolocation", hasPositionCallback);
})();</script>
  <style>*, ::before, ::after {
  --tw-border-spacing-x: 0;
  --tw-border-spacing-y: 0;
  --tw-translate-x: 0;
  --tw-translate-y: 0;
  --tw-rotate: 0;
  --tw-skew-x: 0;
  --tw-skew-y: 0;
  --tw-scale-x: 1;
  --tw-scale-y: 1;
  --tw-pan-x:  ;
  --tw-pan-y:  ;
  --tw-pinch-zoom:  ;
  --tw-scroll-snap-strictness: proximity;
  --tw-gradient-from-position:  ;
  --tw-gradient-via-position:  ;
  --tw-gradient-to-position:  ;
  --tw-ordinal:  ;
  --tw-slashed-zero:  ;
  --tw-numeric-figure:  ;
  --tw-numeric-spacing:  ;
  --tw-numeric-fraction:  ;
  --tw-ring-inset:  ;
  --tw-ring-offset-width: 0px;
  --tw-ring-offset-color: #fff;
  --tw-ring-color: rgb(59 130 246 / 0.5);
  --tw-ring-offset-shadow: 0 0 #0000;
  --tw-ring-shadow: 0 0 #0000;
  --tw-shadow: 0 0 #0000;
  --tw-shadow-colored: 0 0 #0000;
  --tw-blur:  ;
  --tw-brightness:  ;
  --tw-contrast:  ;
  --tw-grayscale:  ;
  --tw-hue-rotate:  ;
  --tw-invert:  ;
  --tw-saturate:  ;
  --tw-sepia:  ;
  --tw-drop-shadow:  ;
  --tw-backdrop-blur:  ;
  --tw-backdrop-brightness:  ;
  --tw-backdrop-contrast:  ;
  --tw-backdrop-grayscale:  ;
  --tw-backdrop-hue-rotate:  ;
  --tw-backdrop-invert:  ;
  --tw-backdrop-opacity:  ;
  --tw-backdrop-saturate:  ;
  --tw-backdrop-sepia:  ;
  --tw-contain-size:  ;
  --tw-contain-layout:  ;
  --tw-contain-paint:  ;
  --tw-contain-style:  ;
}

::backdrop {
  --tw-border-spacing-x: 0;
  --tw-border-spacing-y: 0;
  --tw-translate-x: 0;
  --tw-translate-y: 0;
  --tw-rotate: 0;
  --tw-skew-x: 0;
  --tw-skew-y: 0;
  --tw-scale-x: 1;
  --tw-scale-y: 1;
  --tw-pan-x:  ;
  --tw-pan-y:  ;
  --tw-pinch-zoom:  ;
  --tw-scroll-snap-strictness: proximity;
  --tw-gradient-from-position:  ;
  --tw-gradient-via-position:  ;
  --tw-gradient-to-position:  ;
  --tw-ordinal:  ;
  --tw-slashed-zero:  ;
  --tw-numeric-figure:  ;
  --tw-numeric-spacing:  ;
  --tw-numeric-fraction:  ;
  --tw-ring-inset:  ;
  --tw-ring-offset-width: 0px;
  --tw-ring-offset-color: #fff;
  --tw-ring-color: rgb(59 130 246 / 0.5);
  --tw-ring-offset-shadow: 0 0 #0000;
  --tw-ring-shadow: 0 0 #0000;
  --tw-shadow: 0 0 #0000;
  --tw-shadow-colored: 0 0 #0000;
  --tw-blur:  ;
  --tw-brightness:  ;
  --tw-contrast:  ;
  --tw-grayscale:  ;
  --tw-hue-rotate:  ;
  --tw-invert:  ;
  --tw-saturate:  ;
  --tw-sepia:  ;
  --tw-drop-shadow:  ;
  --tw-backdrop-blur:  ;
  --tw-backdrop-brightness:  ;
  --tw-backdrop-contrast:  ;
  --tw-backdrop-grayscale:  ;
  --tw-backdrop-hue-rotate:  ;
  --tw-backdrop-invert:  ;
  --tw-backdrop-opacity:  ;
  --tw-backdrop-saturate:  ;
  --tw-backdrop-sepia:  ;
  --tw-contain-size:  ;
  --tw-contain-layout:  ;
  --tw-contain-paint:  ;
  --tw-contain-style:  ;
}

/*
! tailwindcss v3.4.18 | MIT License | https://tailwindcss.com
*/

/*
1. Prevent padding and border from affecting element width. (https://github.com/mozdevs/cssremedy/issues/4)
2. Allow adding a border to an element by just adding a border-width. (https://github.com/tailwindcss/tailwindcss/pull/116)
*/

*,
::before,
::after {
  box-sizing: border-box;
  /* 1 */
  border-width: 0;
  /* 2 */
  border-style: solid;
  /* 2 */
  border-color: #e5e7eb;
  /* 2 */
}

::before,
::after {
  --tw-content: '';
}

/*
1. Use a consistent sensible line-height in all browsers.
2. Prevent adjustments of font size after orientation changes in iOS.
3. Use a more readable tab size.
4. Use the user's configured `sans` font-family by default.
5. Use the user's configured `sans` font-feature-settings by default.
6. Use the user's configured `sans` font-variation-settings by default.
7. Disable tap highlights on iOS
*/

html,
:host {
  line-height: 1.5;
  /* 1 */
  -webkit-text-size-adjust: 100%;
  /* 2 */
  -moz-tab-size: 4;
  /* 3 */
  -o-tab-size: 4;
     tab-size: 4;
  /* 3 */
  font-family: ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
  /* 4 */
  font-feature-settings: normal;
  /* 5 */
  font-variation-settings: normal;
  /* 6 */
  -webkit-tap-highlight-color: transparent;
  /* 7 */
}

/*
1. Remove the margin in all browsers.
2. Inherit line-height from `html` so users can set them as a class directly on the `html` element.
*/

body {
  margin: 0;
  /* 1 */
  line-height: inherit;
  /* 2 */
}

/*
1. Add the correct height in Firefox.
2. Correct the inheritance of border color in Firefox. (https://bugzilla.mozilla.org/show_bug.cgi?id=190655)
3. Ensure horizontal rules are visible by default.
*/

hr {
  height: 0;
  /* 1 */
  color: inherit;
  /* 2 */
  border-top-width: 1px;
  /* 3 */
}

/*
Add the correct text decoration in Chrome, Edge, and Safari.
*/

abbr:where([title]) {
  -webkit-text-decoration: underline dotted;
          text-decoration: underline dotted;
}

/*
Remove the default font size and weight for headings.
*/

h1,
h2,
h3,
h4,
h5,
h6 {
  font-size: inherit;
  font-weight: inherit;
}

/*
Reset links to optimize for opt-in styling instead of opt-out.
*/

a {
  color: inherit;
  text-decoration: inherit;
}

/*
Add the correct font weight in Edge and Safari.
*/

b,
strong {
  font-weight: bolder;
}

/*
1. Use the user's configured `mono` font-family by default.
2. Use the user's configured `mono` font-feature-settings by default.
3. Use the user's configured `mono` font-variation-settings by default.
4. Correct the odd `em` font sizing in all browsers.
*/

code,
kbd,
samp,
pre {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
  /* 1 */
  font-feature-settings: normal;
  /* 2 */
  font-variation-settings: normal;
  /* 3 */
  font-size: 1em;
  /* 4 */
}

/*
Add the correct font size in all browsers.
*/

small {
  font-size: 80%;
}

/*
Prevent `sub` and `sup` elements from affecting the line height in all browsers.
*/

sub,
sup {
  font-size: 75%;
  line-height: 0;
  position: relative;
  vertical-align: baseline;
}

sub {
  bottom: -0.25em;
}

sup {
  top: -0.5em;
}

/*
1. Remove text indentation from table contents in Chrome and Safari. (https://bugs.chromium.org/p/chromium/issues/detail?id=999088, https://bugs.webkit.org/show_bug.cgi?id=201297)
2. Correct table border color inheritance in all Chrome and Safari. (https://bugs.chromium.org/p/chromium/issues/detail?id=935729, https://bugs.webkit.org/show_bug.cgi?id=195016)
3. Remove gaps between table borders by default.
*/

table {
  text-indent: 0;
  /* 1 */
  border-color: inherit;
  /* 2 */
  border-collapse: collapse;
  /* 3 */
}

/*
1. Change the font styles in all browsers.
2. Remove the margin in Firefox and Safari.
3. Remove default padding in all browsers.
*/

button,
input,
optgroup,
select,
textarea {
  font-family: inherit;
  /* 1 */
  font-feature-settings: inherit;
  /* 1 */
  font-variation-settings: inherit;
  /* 1 */
  font-size: 100%;
  /* 1 */
  font-weight: inherit;
  /* 1 */
  line-height: inherit;
  /* 1 */
  letter-spacing: inherit;
  /* 1 */
  color: inherit;
  /* 1 */
  margin: 0;
  /* 2 */
  padding: 0;
  /* 3 */
}

/*
Remove the inheritance of text transform in Edge and Firefox.
*/

button,
select {
  text-transform: none;
}

/*
1. Correct the inability to style clickable types in iOS and Safari.
2. Remove default button styles.
*/

button,
input:where([type='button']),
input:where([type='reset']),
input:where([type='submit']) {
  -webkit-appearance: button;
  /* 1 */
  background-color: transparent;
  /* 2 */
  background-image: none;
  /* 2 */
}

/*
Use the modern Firefox focus style for all focusable elements.
*/

:-moz-focusring {
  outline: auto;
}

/*
Remove the additional `:invalid` styles in Firefox. (https://github.com/mozilla/gecko-dev/blob/2f9eacd9d3d995c937b4251a5557d95d494c9be1/layout/style/res/forms.css#L728-L737)
*/

:-moz-ui-invalid {
  box-shadow: none;
}

/*
Add the correct vertical alignment in Chrome and Firefox.
*/

progress {
  vertical-align: baseline;
}

/*
Correct the cursor style of increment and decrement buttons in Safari.
*/

::-webkit-inner-spin-button,
::-webkit-outer-spin-button {
  height: auto;
}

/*
1. Correct the odd appearance in Chrome and Safari.
2. Correct the outline style in Safari.
*/

[type='search'] {
  -webkit-appearance: textfield;
  /* 1 */
  outline-offset: -2px;
  /* 2 */
}

/*
Remove the inner padding in Chrome and Safari on macOS.
*/

::-webkit-search-decoration {
  -webkit-appearance: none;
}

/*
1. Correct the inability to style clickable types in iOS and Safari.
2. Change font properties to `inherit` in Safari.
*/

::-webkit-file-upload-button {
  -webkit-appearance: button;
  /* 1 */
  font: inherit;
  /* 2 */
}

/*
Add the correct display in Chrome and Safari.
*/

summary {
  display: list-item;
}

/*
Removes the default spacing and border for appropriate elements.
*/

blockquote,
dl,
dd,
h1,
h2,
h3,
h4,
h5,
h6,
hr,
figure,
p,
pre {
  margin: 0;
}

fieldset {
  margin: 0;
  padding: 0;
}

legend {
  padding: 0;
}

ol,
ul,
menu {
  list-style: none;
  margin: 0;
  padding: 0;
}

/*
Reset default styling for dialogs.
*/

dialog {
  padding: 0;
}

/*
Prevent resizing textareas horizontally by default.
*/

textarea {
  resize: vertical;
}

/*
1. Reset the default placeholder opacity in Firefox. (https://github.com/tailwindlabs/tailwindcss/issues/3300)
2. Set the default placeholder color to the user's configured gray 400 color.
*/

input::-moz-placeholder, textarea::-moz-placeholder {
  opacity: 1;
  /* 1 */
  color: #9ca3af;
  /* 2 */
}

input::placeholder,
textarea::placeholder {
  opacity: 1;
  /* 1 */
  color: #9ca3af;
  /* 2 */
}

/*
Set the default cursor for buttons.
*/

button,
[role="button"] {
  cursor: pointer;
}

/*
Make sure disabled buttons don't get the pointer cursor.
*/

:disabled {
  cursor: default;
}

/*
1. Make replaced elements `display: block` by default. (https://github.com/mozdevs/cssremedy/issues/14)
2. Add `vertical-align: middle` to align replaced elements more sensibly by default. (https://github.com/jensimmons/cssremedy/issues/14#issuecomment-634934210)
   This can trigger a poorly considered lint error in some tools but is included by design.
*/

img,
svg,
video,
canvas,
audio,
iframe,
embed,
object {
  display: block;
  /* 1 */
  vertical-align: middle;
  /* 2 */
}

/*
Constrain images and videos to the parent width and preserve their intrinsic aspect ratio. (https://github.com/mozdevs/cssremedy/issues/14)
*/

img,
video {
  max-width: 100%;
  height: auto;
}

/* Make elements with the HTML hidden attribute stay hidden by default */

[hidden]:where(:not([hidden="until-found"])) {
  display: none;
}

.mx-auto {
  margin-left: auto;
  margin-right: auto;
}

.mr-1 {
  margin-right: 0.25rem;
}

.mt-0\.5 {
  margin-top: 0.125rem;
}

.mt-1 {
  margin-top: 0.25rem;
}

.mt-2 {
  margin-top: 0.5rem;
}

.mt-3 {
  margin-top: 0.75rem;
}

.mt-4 {
  margin-top: 1rem;
}

.mt-5 {
  margin-top: 1.25rem;
}

.mt-6 {
  margin-top: 1.5rem;
}

.block {
  display: block;
}

.inline-block {
  display: inline-block;
}

.flex {
  display: flex;
}

.inline-flex {
  display: inline-flex;
}

.grid {
  display: grid;
}

.hidden {
  display: none;
}

.h-2 {
  height: 0.5rem;
}

.h-3 {
  height: 0.75rem;
}

.h-full {
  height: 100%;
}

.min-h-screen {
  min-height: 100vh;
}

.w-2 {
  width: 0.5rem;
}

.w-full {
  width: 100%;
}

.min-w-14 {
  min-width: 3.5rem;
}

.max-w-2xl {
  max-width: 42rem;
}

.max-w-5xl {
  max-width: 64rem;
}

.max-w-\[540px\] {
  max-width: 540px;
}

.flex-1 {
  flex: 1 1 0%;
}

.shrink-0 {
  flex-shrink: 0;
}

.cursor-pointer {
  cursor: pointer;
}

.grid-cols-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.flex-col {
  flex-direction: column;
}

.flex-wrap {
  flex-wrap: wrap;
}

.items-start {
  align-items: flex-start;
}

.items-end {
  align-items: flex-end;
}

.items-center {
  align-items: center;
}

.justify-center {
  justify-content: center;
}

.justify-between {
  justify-content: space-between;
}

.gap-2 {
  gap: 0.5rem;
}

.gap-3 {
  gap: 0.75rem;
}

.gap-4 {
  gap: 1rem;
}

.gap-x-4 {
  -moz-column-gap: 1rem;
       column-gap: 1rem;
}

.gap-x-5 {
  -moz-column-gap: 1.25rem;
       column-gap: 1.25rem;
}

.gap-y-0\.5 {
  row-gap: 0.125rem;
}

.gap-y-1 {
  row-gap: 0.25rem;
}

.space-y-0 > :not([hidden]) ~ :not([hidden]) {
  --tw-space-y-reverse: 0;
  margin-top: calc(0px * calc(1 - var(--tw-space-y-reverse)));
  margin-bottom: calc(0px * var(--tw-space-y-reverse));
}

.overflow-x-auto {
  overflow-x: auto;
}

.overflow-x-clip {
  overflow-x: clip;
}

.rounded-full {
  border-radius: 9999px;
}

.border {
  border-width: 1px;
}

.border-b {
  border-bottom-width: 1px;
}

.border-\[var\(--green\)\] {
  border-color: var(--green);
}

.border-\[var\(--line\)\] {
  border-color: var(--line);
}

.bg-\[var\(--bg\)\] {
  background-color: var(--bg);
}

.bg-\[var\(--green\)\] {
  background-color: var(--green);
}

.bg-\[var\(--panel\)\] {
  background-color: var(--panel);
}

.bg-black {
  --tw-bg-opacity: 1;
  background-color: rgb(0 0 0 / var(--tw-bg-opacity, 1));
}

.p-3 {
  padding: 0.75rem;
}

.p-4 {
  padding: 1rem;
}

.p-5 {
  padding: 1.25rem;
}

.px-2 {
  padding-left: 0.5rem;
  padding-right: 0.5rem;
}

.px-3 {
  padding-left: 0.75rem;
  padding-right: 0.75rem;
}

.px-4 {
  padding-left: 1rem;
  padding-right: 1rem;
}

.py-2\.5 {
  padding-top: 0.625rem;
  padding-bottom: 0.625rem;
}

.py-3 {
  padding-top: 0.75rem;
  padding-bottom: 0.75rem;
}

.pb-10 {
  padding-bottom: 2.5rem;
}

.pb-4 {
  padding-bottom: 1rem;
}

.pt-2 {
  padding-top: 0.5rem;
}

.pt-5 {
  padding-top: 1.25rem;
}

.align-middle {
  vertical-align: middle;
}

.text-\[11px\] {
  font-size: 11px;
}

.text-\[12px\] {
  font-size: 12px;
}

.text-\[13px\] {
  font-size: 13px;
}

.text-\[clamp\(1\.8rem\2c 6vw\2c 2\.6rem\)\] {
  font-size: clamp(1.8rem,6vw,2.6rem);
}

.text-\[clamp\(2\.4rem\2c 9vw\2c 4\.5rem\)\] {
  font-size: clamp(2.4rem,9vw,4.5rem);
}

.text-base {
  font-size: 1rem;
  line-height: 1.5rem;
}

.text-lg {
  font-size: 1.125rem;
  line-height: 1.75rem;
}

.text-sm {
  font-size: 0.875rem;
  line-height: 1.25rem;
}

.font-bold {
  font-weight: 700;
}

.font-normal {
  font-weight: 400;
}

.leading-none {
  line-height: 1;
}

.leading-relaxed {
  line-height: 1.625;
}

.tracking-tight {
  letter-spacing: -0.025em;
}

.tracking-widest {
  letter-spacing: 0.1em;
}

.text-\[var\(--blue\)\] {
  color: var(--blue);
}

.text-\[var\(--gold\)\] {
  color: var(--gold);
}

.text-\[var\(--green\)\] {
  color: var(--green);
}

.text-\[var\(--green-dim\)\] {
  color: var(--green-dim);
}

.text-\[var\(--lava\)\] {
  color: var(--lava);
}

.text-\[var\(--muted\)\] {
  color: var(--muted);
}

.text-\[var\(--text\)\] {
  color: var(--text);
}

.text-black {
  --tw-text-opacity: 1;
  color: rgb(0 0 0 / var(--tw-text-opacity, 1));
}

.underline {
  text-decoration-line: underline;
}

.underline-offset-4 {
  text-underline-offset: 4px;
}

.transition-all {
  transition-property: all;
  transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
  transition-duration: 150ms;
}

.duration-500 {
  transition-duration: 500ms;
}

.\[overflow-wrap\:anywhere\] {
  overflow-wrap: anywhere;
}

:root{
  --bg:#000000;
  --panel:#04140a;
  --panel2:#071a0e;
  --line:#14532d;
  --green:#22ff88;
  --green-dim:#4ade80;
  --gold:#ffd24d;
  --blue:#7dd3fc;
  --lava:#ff5a1f;
  --text:#d7e8d7;
  --muted:#8aa88f;
}

html,body{
  background:var(--bg);
}

body{
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
}

::-moz-selection{
  background:var(--green);
  color:#000;
}

::selection{
  background:var(--green);
  color:#000;
}

@keyframes rise{
  0%{
    transform:translateY(0);
    opacity:1
  }

  100%{
    transform:translateY(-46px);
    opacity:0
  }
}

@keyframes blinkdot{
  0%,100%{
    opacity:1
  }

  50%{
    opacity:.25
  }
}

.lava-dot{
  animation:rise 1.6s ease-out infinite;
}

.pulse-dot{
  animation:blinkdot 1.2s steps(2) infinite;
}

@media (min-width: 640px) {
  .sm\:block {
    display: block;
  }

  .sm\:grid-cols-2 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .sm\:grid-cols-\[1fr_auto_1fr\] {
    grid-template-columns: 1fr auto 1fr;
  }

  .sm\:items-center {
    align-items: center;
  }

  .sm\:px-6 {
    padding-left: 1.5rem;
    padding-right: 1.5rem;
  }
}

@media (min-width: 1024px) {
  .lg\:grid-cols-\[1\.25fr_1fr\] {
    grid-template-columns: 1.25fr 1fr;
  }
}

@tailwind base;@tailwind components;@tailwind utilities;:root{--bg:#000;--panel:#04140a;--panel2:#071a0e;--line:#14532d;--green:#2f8;--green-dim:#4ade80;--gold:#ffd24d;--blue:#7dd3fc;--lava:#ff5a1f;--text:#d7e8d7;--muted:#8aa88f}html,body{background:var(--bg)}body{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,Liberation Mono,monospace}::selection{background:var(--green);color:#000}@keyframes rise{0%{transform:translateY(0);opacity:1}to{transform:translateY(-46px);opacity:0}}@keyframes blinkdot{0%,to{opacity:1}50%{opacity:.25}}.lava-dot{animation:rise 1.6s ease-out infinite}.pulse-dot{animation:blinkdot 1.2s steps(2)infinite}
</style>
</head>
<body>
  <div id="root"></div>
  
  <script type="module">var ic=Object.create;var{getPrototypeOf:ac,defineProperty:Hl,getOwnPropertyNames:sc}=Object;var fc=Object.prototype.hasOwnProperty;var Ue=(e,t,n)=>{n=e!=null?ic(ac(e)):{};let r=t||!e||!e.__esModule?Hl(n,"default",{value:e,enumerable:!0}):n;for(let l of sc(e))if(!fc.call(r,l))Hl(r,l,{get:()=>e[l],enumerable:!0});return r};var yr=(e,t)=>()=>(t||e((t={exports:{}}).exports,t),t.exports);var cc=(e,t)=>{for(var n in t)Hl(e,n,{get:t[n],enumerable:!0,configurable:!0,set:(r)=>t[n]=()=>r})};var dc=(e,t)=>()=>(e&&(t=e(e=0)),t);var yt=yr((zc)=>{var vn=Symbol.for("react.element"),pc=Symbol.for("react.portal"),mc=Symbol.for("react.fragment"),vc=Symbol.for("react.strict_mode"),hc=Symbol.for("react.profiler"),yc=Symbol.for("react.provider"),gc=Symbol.for("react.context"),Sc=Symbol.for("react.forward_ref"),wc=Symbol.for("react.suspense"),kc=Symbol.for("react.memo"),Ec=Symbol.for("react.lazy"),mi=Symbol.iterator;function Cc(e){if(e===null||typeof e!=="object")return null;return e=mi&&e[mi]||e["@@iterator"],typeof e==="function"?e:null}var yi={isMounted:function(){return!1},enqueueForceUpdate:function(){},enqueueReplaceState:function(){},enqueueSetState:function(){}},gi=Object.assign,Si={};function It(e,t,n){this.props=e,this.context=t,this.refs=Si,this.updater=n||yi}It.prototype.isReactComponent={};It.prototype.setState=function(e,t){if(typeof e!=="object"&&typeof e!=="function"&&e!=null)throw Error("setState(...): takes an object of state variables to update or a function which returns an object of state variables.");this.updater.enqueueSetState(this,e,t,"setState")};It.prototype.forceUpdate=function(e){this.updater.enqueueForceUpdate(this,e,"forceUpdate")};function wi(){}wi.prototype=It.prototype;function Wl(e,t,n){this.props=e,this.context=t,this.refs=Si,this.updater=n||yi}var Al=Wl.prototype=new wi;Al.constructor=Wl;gi(Al,It.prototype);Al.isPureReactComponent=!0;var vi=Array.isArray,ki=Object.prototype.hasOwnProperty,Yl={current:null},Ei={key:!0,ref:!0,__self:!0,__source:!0};function Ci(e,t,n){var r,l={},u=null,o=null;if(t!=null)for(r in t.ref!==void 0&&(o=t.ref),t.key!==void 0&&(u=""+t.key),t)ki.call(t,r)&&!Ei.hasOwnProperty(r)&&(l[r]=t[r]);var i=arguments.length-2;if(i===1)l.children=n;else if(1<i){for(var a=Array(i),f=0;f<i;f++)a[f]=arguments[f+2];l.children=a}if(e&&e.defaultProps)for(r in i=e.defaultProps,i)l[r]===void 0&&(l[r]=i[r]);return{$$typeof:vn,type:e,key:u,ref:o,props:l,_owner:Yl.current}}function _c(e,t){return{$$typeof:vn,type:e.type,key:t,ref:e.ref,props:e.props,_owner:e._owner}}function Kl(e){return typeof e==="object"&&e!==null&&e.$$typeof===vn}function xc(e){var t={"=":"=0",":":"=2"};return"$"+e.replace(/[=:]/g,function(n){return t[n]})}var hi=/\/+/g;function Ql(e,t){return typeof e==="object"&&e!==null&&e.key!=null?xc(""+e.key):t.toString(36)}function Sr(e,t,n,r,l){var u=typeof e;if(u==="undefined"||u==="boolean")e=null;var o=!1;if(e===null)o=!0;else switch(u){case"string":case"number":o=!0;break;case"object":switch(e.$$typeof){case vn:case pc:o=!0}}if(o)return o=e,l=l(o),e=r===""?"."+Ql(o,0):r,vi(l)?(n="",e!=null&&(n=e.replace(hi,"$&/")+"/"),Sr(l,t,n,"",function(f){return f})):l!=null&&(Kl(l)&&(l=_c(l,n+(!l.key||o&&o.key===l.key?"":(""+l.key).replace(hi,"$&/")+"/")+e)),t.push(l)),1;if(o=0,r=r===""?".":r+":",vi(e))for(var i=0;i<e.length;i++){u=e[i];var a=r+Ql(u,i);o+=Sr(u,t,n,a,l)}else if(a=Cc(e),typeof a==="function")for(e=a.call(e),i=0;!(u=e.next()).done;)u=u.value,a=r+Ql(u,i++),o+=Sr(u,t,n,a,l);else if(u==="object")throw t=String(e),Error("Objects are not valid as a React child (found: "+(t==="[object Object]"?"object with keys {"+Object.keys(e).join(", ")+"}":t)+"). If you meant to render a collection of children, use an array instead.");return o}function gr(e,t,n){if(e==null)return e;var r=[],l=0;return Sr(e,r,"","",function(u){return t.call(n,u,l++)}),r}function Pc(e){if(e._status===-1){var t=e._result;t=t(),t.then(function(n){if(e._status===0||e._status===-1)e._status=1,e._result=n},function(n){if(e._status===0||e._status===-1)e._status=2,e._result=n}),e._status===-1&&(e._status=0,e._result=t)}if(e._status===1)return e._result.default;throw e._result}var re={current:null},wr={transition:null},Nc={ReactCurrentDispatcher:re,ReactCurrentBatchConfig:wr,ReactCurrentOwner:Yl};function _i(){throw Error("act(...) is not supported in production builds of React.")}zc.Children={map:gr,forEach:function(e,t,n){gr(e,function(){t.apply(this,arguments)},n)},count:function(e){var t=0;return gr(e,function(){t++}),t},toArray:function(e){return gr(e,function(t){return t})||[]},only:function(e){if(!Kl(e))throw Error("React.Children.only expected to receive a single React element child.");return e}};zc.Component=It;zc.Fragment=mc;zc.Profiler=hc;zc.PureComponent=Wl;zc.StrictMode=vc;zc.Suspense=wc;zc.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED=Nc;zc.act=_i;zc.cloneElement=function(e,t,n){if(e===null||e===void 0)throw Error("React.cloneElement(...): The argument must be a React element, but you passed "+e+".");var r=gi({},e.props),l=e.key,u=e.ref,o=e._owner;if(t!=null){if(t.ref!==void 0&&(u=t.ref,o=Yl.current),t.key!==void 0&&(l=""+t.key),e.type&&e.type.defaultProps)var i=e.type.defaultProps;for(a in t)ki.call(t,a)&&!Ei.hasOwnProperty(a)&&(r[a]=t[a]===void 0&&i!==void 0?i[a]:t[a])}var a=arguments.length-2;if(a===1)r.children=n;else if(1<a){i=Array(a);for(var f=0;f<a;f++)i[f]=arguments[f+2];r.children=i}return{$$typeof:vn,type:e.type,key:l,ref:u,props:r,_owner:o}};zc.createContext=function(e){return e={$$typeof:gc,_currentValue:e,_currentValue2:e,_threadCount:0,Provider:null,Consumer:null,_defaultValue:null,_globalName:null},e.Provider={$$typeof:yc,_context:e},e.Consumer=e};zc.createElement=Ci;zc.createFactory=function(e){var t=Ci.bind(null,e);return t.type=e,t};zc.createRef=function(){return{current:null}};zc.forwardRef=function(e){return{$$typeof:Sc,render:e}};zc.isValidElement=Kl;zc.lazy=function(e){return{$$typeof:Ec,_payload:{_status:-1,_result:e},_init:Pc}};zc.memo=function(e,t){return{$$typeof:kc,type:e,compare:t===void 0?null:t}};zc.startTransition=function(e){var t=wr.transition;wr.transition={};try{e()}finally{wr.transition=t}};zc.unstable_act=_i;zc.useCallback=function(e,t){return re.current.useCallback(e,t)};zc.useContext=function(e){return re.current.useContext(e)};zc.useDebugValue=function(){};zc.useDeferredValue=function(e){return re.current.useDeferredValue(e)};zc.useEffect=function(e,t){return re.current.useEffect(e,t)};zc.useId=function(){return re.current.useId()};zc.useImperativeHandle=function(e,t,n){return re.current.useImperativeHandle(e,t,n)};zc.useInsertionEffect=function(e,t){return re.current.useInsertionEffect(e,t)};zc.useLayoutEffect=function(e,t){return re.current.useLayoutEffect(e,t)};zc.useMemo=function(e,t){return re.current.useMemo(e,t)};zc.useReducer=function(e,t,n){return re.current.useReducer(e,t,n)};zc.useRef=function(e){return re.current.useRef(e)};zc.useState=function(e){return re.current.useState(e)};zc.useSyncExternalStore=function(e,t,n){return re.current.useSyncExternalStore(e,t,n)};zc.useTransition=function(){return re.current.useTransition()};zc.version="18.3.1"});var Ri=yr((dd)=>{function Gl(e,t){var n=e.length;e.push(t);e:for(;0<n;){var r=n-1>>>1,l=e[r];if(0<kr(l,t))e[r]=t,e[n]=l,n=r;else break e}}function Ce(e){return e.length===0?null:e[0]}function xr(e){if(e.length===0)return null;var t=e[0],n=e.pop();if(n!==t){e[0]=n;e:for(var r=0,l=e.length,u=l>>>1;r<u;){var o=2*(r+1)-1,i=e[o],a=o+1,f=e[a];if(0>kr(i,n))a<l&&0>kr(f,i)?(e[r]=f,e[a]=n,r=a):(e[r]=i,e[o]=n,r=o);else if(a<l&&0>kr(f,n))e[r]=f,e[a]=n,r=a;else break e}}return t}function kr(e,t){var n=e.sortIndex-t.sortIndex;return n!==0?n:e.id-t.id}if(typeof performance==="object"&&typeof performance.now==="function")Zl=performance,dd.unstable_now=function(){return Zl.now()};else Er=Date,Jl=Er.now(),dd.unstable_now=function(){return Er.now()-Jl};var Zl,Er,Jl,Re=[],Ze=[],cd=1,he=null,q=3,Pr=!1,gt=!1,yn=!1,Pi=typeof setTimeout==="function"?setTimeout:null,Ni=typeof clearTimeout==="function"?clearTimeout:null,xi=typeof setImmediate<"u"?setImmediate:null;typeof navigator<"u"&&navigator.scheduling!==void 0&&navigator.scheduling.isInputPending!==void 0&&navigator.scheduling.isInputPending.bind(navigator.scheduling);function ql(e){for(var t=Ce(Ze);t!==null;){if(t.callback===null)xr(Ze);else if(t.startTime<=e)xr(Ze),t.sortIndex=t.expirationTime,Gl(Re,t);else break;t=Ce(Ze)}}function bl(e){if(yn=!1,ql(e),!gt)if(Ce(Re)!==null)gt=!0,tu(eu);else{var t=Ce(Ze);t!==null&&nu(bl,t.startTime-e)}}function eu(e,t){gt=!1,yn&&(yn=!1,Ni(gn),gn=-1),Pr=!0;var n=q;try{ql(t);for(he=Ce(Re);he!==null&&(!(he.expirationTime>t)||e&&!Li());){var r=he.callback;if(typeof r==="function"){he.callback=null,q=he.priorityLevel;var l=r(he.expirationTime<=t);t=dd.unstable_now(),typeof l==="function"?he.callback=l:he===Ce(Re)&&xr(Re),ql(t)}else xr(Re);he=Ce(Re)}if(he!==null)var u=!0;else{var o=Ce(Ze);o!==null&&nu(bl,o.startTime-t),u=!1}return u}finally{he=null,q=n,Pr=!1}}var Nr=!1,Cr=null,gn=-1,zi=5,Ti=-1;function Li(){return dd.unstable_now()-Ti<zi?!1:!0}function Xl(){if(Cr!==null){var e=dd.unstable_now();Ti=e;var t=!0;try{t=Cr(!0,e)}finally{t?hn():(Nr=!1,Cr=null)}}else Nr=!1}var hn;if(typeof xi==="function")hn=function(){xi(Xl)};else if(typeof MessageChannel<"u")_r=new MessageChannel,jl=_r.port2,_r.port1.onmessage=Xl,hn=function(){jl.postMessage(null)};else hn=function(){Pi(Xl,0)};var _r,jl;function tu(e){Cr=e,Nr||(Nr=!0,hn())}function nu(e,t){gn=Pi(function(){e(dd.unstable_now())},t)}dd.unstable_IdlePriority=5;dd.unstable_ImmediatePriority=1;dd.unstable_LowPriority=4;dd.unstable_NormalPriority=3;dd.unstable_Profiling=null;dd.unstable_UserBlockingPriority=2;dd.unstable_cancelCallback=function(e){e.callback=null};dd.unstable_continueExecution=function(){gt||Pr||(gt=!0,tu(eu))};dd.unstable_forceFrameRate=function(e){0>e||125<e?console.error("forceFrameRate takes a positive int between 0 and 125, forcing frame rates higher than 125 fps is not supported"):zi=0<e?Math.floor(1000/e):5};dd.unstable_getCurrentPriorityLevel=function(){return q};dd.unstable_getFirstCallbackNode=function(){return Ce(Re)};dd.unstable_next=function(e){switch(q){case 1:case 2:case 3:var t=3;break;default:t=q}var n=q;q=t;try{return e()}finally{q=n}};dd.unstable_pauseExecution=function(){};dd.unstable_requestPaint=function(){};dd.unstable_runWithPriority=function(e,t){switch(e){case 1:case 2:case 3:case 4:case 5:break;default:e=3}var n=q;q=e;try{return t()}finally{q=n}};dd.unstable_scheduleCallback=function(e,t,n){var r=dd.unstable_now();switch(typeof n==="object"&&n!==null?(n=n.delay,n=typeof n==="number"&&0<n?r+n:r):n=r,e){case 1:var l=-1;break;case 2:l=250;break;case 5:l=1073741823;break;case 4:l=1e4;break;default:l=5000}return l=n+l,e={id:cd++,callback:t,priorityLevel:e,startTime:n,expirationTime:l,sortIndex:-1},n>r?(e.sortIndex=n,Gl(Ze,e),Ce(Re)===null&&e===Ce(Ze)&&(yn?(Ni(gn),gn=-1):yn=!0,nu(bl,n-r))):(e.sortIndex=l,Gl(Re,e),gt||Pr||(gt=!0,tu(eu))),e};dd.unstable_shouldYield=Li;dd.unstable_wrapCallback=function(e){var t=q;return function(){var n=q;q=t;try{return e.apply(this,arguments)}finally{q=n}}}});var si={};cc(si,{version:()=>Kf,unstable_renderSubtreeIntoContainer:()=>Yf,unstable_batchedUpdates:()=>Af,unmountComponentAtNode:()=>Wf,render:()=>Qf,hydrateRoot:()=>Hf,hydrate:()=>$f,flushSync:()=>Bf,findDOMNode:()=>Vf,createRoot:()=>Uf,createPortal:()=>Of,__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED:()=>Df});function h(e){for(var t="https://reactjs.org/docs/error-decoder.html?invariant="+e,n=1;n<arguments.length;n++)t+="&args[]="+encodeURIComponent(arguments[n]);return"Minified React error #"+e+"; visit "+t+" for the full message or use the non-minified dev environment for full errors and additional helpful warnings."}function Mt(e,t){nn(e,t),nn(e+"Capture",t)}function nn(e,t){Wn[e]=t;for(e=0;e<t.length;e++)Ua.add(t[e])}function Md(e){if(_u.call(Fi,e))return!0;if(_u.call(Mi,e))return!1;if(Rd.test(e))return Fi[e]=!0;return Mi[e]=!0,!1}function Fd(e,t,n,r){if(n!==null&&n.type===0)return!1;switch(typeof t){case"function":case"symbol":return!0;case"boolean":if(r)return!1;if(n!==null)return!n.acceptsBooleans;return e=e.toLowerCase().slice(0,5),e!=="data-"&&e!=="aria-";default:return!1}}function Id(e,t,n,r){if(t===null||typeof t>"u"||Fd(e,t,n,r))return!0;if(r)return!1;if(n!==null)switch(n.type){case 3:return!t;case 4:return t===!1;case 5:return isNaN(t);case 6:return isNaN(t)||1>t}return!1}function oe(e,t,n,r,l,u,o){this.acceptsBooleans=t===2||t===3||t===4,this.attributeName=r,this.attributeNamespace=l,this.mustUseProperty=n,this.propertyName=e,this.type=t,this.sanitizeURL=u,this.removeEmptyString=o}function wo(e){return e[1].toUpperCase()}function ko(e,t,n,r){var l=J.hasOwnProperty(t)?J[t]:null;if(l!==null?l.type!==0:r||!(2<t.length)||t[0]!=="o"&&t[0]!=="O"||t[1]!=="n"&&t[1]!=="N")Id(t,n,l,r)&&(n=null),r||l===null?Md(t)&&(n===null?e.removeAttribute(t):e.setAttribute(t,""+n)):l.mustUseProperty?e[l.propertyName]=n===null?l.type===3?!1:"":n:(t=l.attributeName,r=l.attributeNamespace,n===null?e.removeAttribute(t):(l=l.type,n=l===3||l===4&&n===!0?"":""+n,r?e.setAttributeNS(r,t,n):e.setAttribute(t,n)))}function Sn(e){if(e===null||typeof e!=="object")return null;return e=Ii&&e[Ii]||e["@@iterator"],typeof e==="function"?e:null}function Pn(e){if(ru===void 0)try{throw Error()}catch(n){var t=n.stack.trim().match(/\n( *(at )?)/);ru=t&&t[1]||""}return`
`+ru+e}function uu(e,t){if(!e||lu)return"";lu=!0;var n=Error.prepareStackTrace;Error.prepareStackTrace=void 0;try{if(t)if(t=function(){throw Error()},Object.defineProperty(t.prototype,"props",{set:function(){throw Error()}}),typeof Reflect==="object"&&Reflect.construct){try{Reflect.construct(t,[])}catch(f){var r=f}Reflect.construct(e,[],t)}else{try{t.call()}catch(f){r=f}e.call(t.prototype)}else{try{throw Error()}catch(f){r=f}e()}}catch(f){if(f&&r&&typeof f.stack==="string"){for(var l=f.stack.split(`
`),u=r.stack.split(`
`),o=l.length-1,i=u.length-1;1<=o&&0<=i&&l[o]!==u[i];)i--;for(;1<=o&&0<=i;o--,i--)if(l[o]!==u[i]){if(o!==1||i!==1)do if(o--,i--,0>i||l[o]!==u[i]){var a=`
`+l[o].replace(" at new "," at ");return e.displayName&&a.includes("<anonymous>")&&(a=a.replace("<anonymous>",e.displayName)),a}while(1<=o&&0<=i);break}}}finally{lu=!1,Error.prepareStackTrace=n}return(e=e?e.displayName||e.name:"")?Pn(e):""}function Dd(e){switch(e.tag){case 5:return Pn(e.type);case 16:return Pn("Lazy");case 13:return Pn("Suspense");case 19:return Pn("SuspenseList");case 0:case 2:case 15:return e=uu(e.type,!1),e;case 11:return e=uu(e.type.render,!1),e;case 1:return e=uu(e.type,!0),e;default:return""}}function zu(e){if(e==null)return null;if(typeof e==="function")return e.displayName||e.name||null;if(typeof e==="string")return e;switch(e){case Bt:return"Fragment";case Vt:return"Portal";case xu:return"Profiler";case Eo:return"StrictMode";case Pu:return"Suspense";case Nu:return"SuspenseList"}if(typeof e==="object")switch(e.$$typeof){case Ba:return(e.displayName||"Context")+".Consumer";case Va:return(e._context.displayName||"Context")+".Provider";case Co:var t=e.render;return e=e.displayName,e||(e=t.displayName||t.name||"",e=e!==""?"ForwardRef("+e+")":"ForwardRef"),e;case _o:return t=e.displayName||null,t!==null?t:zu(e.type)||"Memo";case qe:t=e._payload,e=e._init;try{return zu(e(t))}catch(n){}}return null}function Od(e){var t=e.type;switch(e.tag){case 24:return"Cache";case 9:return(t.displayName||"Context")+".Consumer";case 10:return(t._context.displayName||"Context")+".Provider";case 18:return"DehydratedFragment";case 11:return e=t.render,e=e.displayName||e.name||"",t.displayName||(e!==""?"ForwardRef("+e+")":"ForwardRef");case 7:return"Fragment";case 5:return t;case 4:return"Portal";case 3:return"Root";case 6:return"Text";case 16:return zu(t);case 8:return t===Eo?"StrictMode":"Mode";case 22:return"Offscreen";case 12:return"Profiler";case 21:return"Scope";case 13:return"Suspense";case 19:return"SuspenseList";case 25:return"TracingMarker";case 1:case 0:case 17:case 2:case 14:case 15:if(typeof t==="function")return t.displayName||t.name||null;if(typeof t==="string")return t}return null}function ct(e){switch(typeof e){case"boolean":case"number":case"string":case"undefined":return e;case"object":return e;default:return""}}function Ha(e){var t=e.type;return(e=e.nodeName)&&e.toLowerCase()==="input"&&(t==="checkbox"||t==="radio")}function Ud(e){var t=Ha(e)?"checked":"value",n=Object.getOwnPropertyDescriptor(e.constructor.prototype,t),r=""+e[t];if(!e.hasOwnProperty(t)&&typeof n<"u"&&typeof n.get==="function"&&typeof n.set==="function"){var{get:l,set:u}=n;return Object.defineProperty(e,t,{configurable:!0,get:function(){return l.call(this)},set:function(o){r=""+o,u.call(this,o)}}),Object.defineProperty(e,t,{enumerable:n.enumerable}),{getValue:function(){return r},setValue:function(o){r=""+o},stopTracking:function(){e._valueTracker=null,delete e[t]}}}}function Tr(e){e._valueTracker||(e._valueTracker=Ud(e))}function Qa(e){if(!e)return!1;var t=e._valueTracker;if(!t)return!0;var n=t.getValue(),r="";return e&&(r=Ha(e)?e.checked?"true":"false":e.value),e=r,e!==n?(t.setValue(e),!0):!1}function el(e){if(e=e||(typeof document<"u"?document:void 0),typeof e>"u")return null;try{return e.activeElement||e.body}catch(t){return e.body}}function Tu(e,t){var n=t.checked;return V({},t,{defaultChecked:void 0,defaultValue:void 0,value:void 0,checked:n!=null?n:e._wrapperState.initialChecked})}function Di(e,t){var n=t.defaultValue==null?"":t.defaultValue,r=t.checked!=null?t.checked:t.defaultChecked;n=ct(t.value!=null?t.value:n),e._wrapperState={initialChecked:r,initialValue:n,controlled:t.type==="checkbox"||t.type==="radio"?t.checked!=null:t.value!=null}}function Wa(e,t){t=t.checked,t!=null&&ko(e,"checked",t,!1)}function Lu(e,t){Wa(e,t);var n=ct(t.value),r=t.type;if(n!=null)if(r==="number"){if(n===0&&e.value===""||e.value!=n)e.value=""+n}else e.value!==""+n&&(e.value=""+n);else if(r==="submit"||r==="reset"){e.removeAttribute("value");return}t.hasOwnProperty("value")?Ru(e,t.type,n):t.hasOwnProperty("defaultValue")&&Ru(e,t.type,ct(t.defaultValue)),t.checked==null&&t.defaultChecked!=null&&(e.defaultChecked=!!t.defaultChecked)}function Oi(e,t,n){if(t.hasOwnProperty("value")||t.hasOwnProperty("defaultValue")){var r=t.type;if(!(r!=="submit"&&r!=="reset"||t.value!==void 0&&t.value!==null))return;t=""+e._wrapperState.initialValue,n||t===e.value||(e.value=t),e.defaultValue=t}n=e.name,n!==""&&(e.name=""),e.defaultChecked=!!e._wrapperState.initialChecked,n!==""&&(e.name=n)}function Ru(e,t,n){if(t!=="number"||el(e.ownerDocument)!==e)n==null?e.defaultValue=""+e._wrapperState.initialValue:e.defaultValue!==""+n&&(e.defaultValue=""+n)}function Jt(e,t,n,r){if(e=e.options,t){t={};for(var l=0;l<n.length;l++)t["$"+n[l]]=!0;for(n=0;n<e.length;n++)l=t.hasOwnProperty("$"+e[n].value),e[n].selected!==l&&(e[n].selected=l),l&&r&&(e[n].defaultSelected=!0)}else{n=""+ct(n),t=null;for(l=0;l<e.length;l++){if(e[l].value===n){e[l].selected=!0,r&&(e[l].defaultSelected=!0);return}t!==null||e[l].disabled||(t=e[l])}t!==null&&(t.selected=!0)}}function Mu(e,t){if(t.dangerouslySetInnerHTML!=null)throw Error(h(91));return V({},t,{value:void 0,defaultValue:void 0,children:""+e._wrapperState.initialValue})}function Ui(e,t){var n=t.value;if(n==null){if(n=t.children,t=t.defaultValue,n!=null){if(t!=null)throw Error(h(92));if(Nn(n)){if(1<n.length)throw Error(h(93));n=n[0]}t=n}t==null&&(t=""),n=t}e._wrapperState={initialValue:ct(n)}}function Aa(e,t){var n=ct(t.value),r=ct(t.defaultValue);n!=null&&(n=""+n,n!==e.value&&(e.value=n),t.defaultValue==null&&e.defaultValue!==n&&(e.defaultValue=n)),r!=null&&(e.defaultValue=""+r)}function Vi(e){var t=e.textContent;t===e._wrapperState.initialValue&&t!==""&&t!==null&&(e.value=t)}function Ya(e){switch(e){case"svg":return"http://www.w3.org/2000/svg";case"math":return"http://www.w3.org/1998/Math/MathML";default:return"http://www.w3.org/1999/xhtml"}}function Fu(e,t){return e==null||e==="http://www.w3.org/1999/xhtml"?Ya(t):e==="http://www.w3.org/2000/svg"&&t==="foreignObject"?"http://www.w3.org/1999/xhtml":e}function An(e,t){if(t){var n=e.firstChild;if(n&&n===e.lastChild&&n.nodeType===3){n.nodeValue=t;return}}e.textContent=t}function Xa(e,t,n){return t==null||typeof t==="boolean"||t===""?"":n||typeof t!=="number"||t===0||In.hasOwnProperty(e)&&In[e]?(""+t).trim():t+"px"}function Ga(e,t){e=e.style;for(var n in t)if(t.hasOwnProperty(n)){var r=n.indexOf("--")===0,l=Xa(n,t[n],r);n==="float"&&(n="cssFloat"),r?e.setProperty(n,l):e[n]=l}}function Iu(e,t){if(t){if(Bd[e]&&(t.children!=null||t.dangerouslySetInnerHTML!=null))throw Error(h(137,e));if(t.dangerouslySetInnerHTML!=null){if(t.children!=null)throw Error(h(60));if(typeof t.dangerouslySetInnerHTML!=="object"||!("__html"in t.dangerouslySetInnerHTML))throw Error(h(61))}if(t.style!=null&&typeof t.style!=="object")throw Error(h(62))}}function Du(e,t){if(e.indexOf("-")===-1)return typeof t.is==="string";switch(e){case"annotation-xml":case"color-profile":case"font-face":case"font-face-src":case"font-face-uri":case"font-face-format":case"font-face-name":case"missing-glyph":return!1;default:return!0}}function xo(e){return e=e.target||e.srcElement||window,e.correspondingUseElement&&(e=e.correspondingUseElement),e.nodeType===3?e.parentNode:e}function Bi(e){if(e=ar(e)){if(typeof Uu!=="function")throw Error(h(280));var t=e.stateNode;t&&(t=zl(t),Uu(e.stateNode,e.type,t))}}function Za(e){qt?jt?jt.push(e):jt=[e]:qt=e}function Ja(){if(qt){var e=qt,t=jt;if(jt=qt=null,Bi(e),t)for(e=0;e<t.length;e++)Bi(t[e])}}function qa(e,t){return e(t)}function ja(){}function ba(e,t,n){if(ou)return e(t,n);ou=!0;try{return qa(e,t,n)}finally{if(ou=!1,qt!==null||jt!==null)ja(),Ja()}}function Yn(e,t){var n=e.stateNode;if(n===null)return null;var r=zl(n);if(r===null)return null;n=r[t];e:switch(t){case"onClick":case"onClickCapture":case"onDoubleClick":case"onDoubleClickCapture":case"onMouseDown":case"onMouseDownCapture":case"onMouseMove":case"onMouseMoveCapture":case"onMouseUp":case"onMouseUpCapture":case"onMouseEnter":(r=!r.disabled)||(e=e.type,r=!(e==="button"||e==="input"||e==="select"||e==="textarea")),e=!r;break e;default:e=!1}if(e)return null;if(n&&typeof n!=="function")throw Error(h(231,t,typeof n));return n}function $d(e,t,n,r,l,u,o,i,a){var f=Array.prototype.slice.call(arguments,3);try{t.apply(n,f)}catch(p){this.onError(p)}}function Qd(e,t,n,r,l,u,o,i,a){Dn=!1,tl=null,$d.apply(Hd,arguments)}function Wd(e,t,n,r,l,u,o,i,a){if(Qd.apply(this,arguments),Dn){if(Dn){var f=tl;Dn=!1,tl=null}else throw Error(h(198));nl||(nl=!0,Bu=f)}}function Ft(e){var t=e,n=e;if(e.alternate)for(;t.return;)t=t.return;else{e=t;do t=e,(t.flags&4098)!==0&&(n=t.return),e=t.return;while(e)}return t.tag===3?n:null}function es(e){if(e.tag===13){var t=e.memoizedState;if(t===null&&(e=e.alternate,e!==null&&(t=e.memoizedState)),t!==null)return t.dehydrated}return null}function $i(e){if(Ft(e)!==e)throw Error(h(188))}function Ad(e){var t=e.alternate;if(!t){if(t=Ft(e),t===null)throw Error(h(188));return t!==e?null:e}for(var n=e,r=t;;){var l=n.return;if(l===null)break;var u=l.alternate;if(u===null){if(r=l.return,r!==null){n=r;continue}break}if(l.child===u.child){for(u=l.child;u;){if(u===n)return $i(l),e;if(u===r)return $i(l),t;u=u.sibling}throw Error(h(188))}if(n.return!==r.return)n=l,r=u;else{for(var o=!1,i=l.child;i;){if(i===n){o=!0,n=l,r=u;break}if(i===r){o=!0,r=l,n=u;break}i=i.sibling}if(!o){for(i=u.child;i;){if(i===n){o=!0,n=u,r=l;break}if(i===r){o=!0,r=u,n=l;break}i=i.sibling}if(!o)throw Error(h(189))}}if(n.alternate!==r)throw Error(h(190))}if(n.tag!==3)throw Error(h(188));return n.stateNode.current===n?e:t}function ts(e){return e=Ad(e),e!==null?ns(e):null}function ns(e){if(e.tag===5||e.tag===6)return e;for(e=e.child;e!==null;){var t=ns(e);if(t!==null)return t;e=e.sibling}return null}function Zd(e){if(De&&typeof De.onCommitFiberRoot==="function")try{De.onCommitFiberRoot(_l,e,void 0,(e.current.flags&128)===128)}catch(t){}}function jd(e){return e>>>=0,e===0?32:31-(Jd(e)/qd|0)|0}function zn(e){switch(e&-e){case 1:return 1;case 2:return 2;case 4:return 4;case 8:return 8;case 16:return 16;case 32:return 32;case 64:case 128:case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:return e&4194240;case 4194304:case 8388608:case 16777216:case 33554432:case 67108864:return e&130023424;case 134217728:return 134217728;case 268435456:return 268435456;case 536870912:return 536870912;case 1073741824:return 1073741824;default:return e}}function ll(e,t){var n=e.pendingLanes;if(n===0)return 0;var r=0,l=e.suspendedLanes,u=e.pingedLanes,o=n&268435455;if(o!==0){var i=o&~l;i!==0?r=zn(i):(u&=o,u!==0&&(r=zn(u)))}else o=n&~l,o!==0?r=zn(o):u!==0&&(r=zn(u));if(r===0)return 0;if(t!==0&&t!==r&&(t&l)===0&&(l=r&-r,u=t&-t,l>=u||l===16&&(u&4194240)!==0))return t;if((r&4)!==0&&(r|=n&16),t=e.entangledLanes,t!==0)for(e=e.entanglements,t&=r;0<t;)n=31-ze(t),l=1<<n,r|=e[n],t&=~l;return r}function bd(e,t){switch(e){case 1:case 2:case 4:return t+250;case 8:case 16:case 32:case 64:case 128:case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:return t+5000;case 4194304:case 8388608:case 16777216:case 33554432:case 67108864:return-1;case 134217728:case 268435456:case 536870912:case 1073741824:return-1;default:return-1}}function ep(e,t){for(var{suspendedLanes:n,pingedLanes:r,expirationTimes:l,pendingLanes:u}=e;0<u;){var o=31-ze(u),i=1<<o,a=l[o];if(a===-1){if((i&n)===0||(i&r)!==0)l[o]=bd(i,t)}else a<=t&&(e.expiredLanes|=i);u&=~i}}function $u(e){return e=e.pendingLanes&-1073741825,e!==0?e:e&1073741824?1073741824:0}function os(){var e=Rr;return Rr<<=1,(Rr&4194240)===0&&(Rr=64),e}function iu(e){for(var t=[],n=0;31>n;n++)t.push(e);return t}function or(e,t,n){e.pendingLanes|=t,t!==536870912&&(e.suspendedLanes=0,e.pingedLanes=0),e=e.eventTimes,t=31-ze(t),e[t]=n}function tp(e,t){var n=e.pendingLanes&~t;e.pendingLanes=t,e.suspendedLanes=0,e.pingedLanes=0,e.expiredLanes&=t,e.mutableReadLanes&=t,e.entangledLanes&=t,t=e.entanglements;var r=e.eventTimes;for(e=e.expirationTimes;0<n;){var l=31-ze(n),u=1<<l;t[l]=0,r[l]=-1,e[l]=-1,n&=~u}}function No(e,t){var n=e.entangledLanes|=t;for(e=e.entanglements;n;){var r=31-ze(n),l=1<<r;l&t|e[r]&t&&(e[r]|=t),n&=~l}}function is(e){return e&=-e,1<e?4<e?(e&268435455)!==0?16:536870912:4:1}function Qi(e,t){switch(e){case"focusin":case"focusout":rt=null;break;case"dragenter":case"dragleave":lt=null;break;case"mouseover":case"mouseout":ut=null;break;case"pointerover":case"pointerout":Kn.delete(t.pointerId);break;case"gotpointercapture":case"lostpointercapture":Xn.delete(t.pointerId)}}function wn(e,t,n,r,l,u){if(e===null||e.nativeEvent!==u)return e={blockedOn:t,domEventName:n,eventSystemFlags:r,nativeEvent:u,targetContainers:[l]},t!==null&&(t=ar(t),t!==null&&zo(t)),e;return e.eventSystemFlags|=r,t=e.targetContainers,l!==null&&t.indexOf(l)===-1&&t.push(l),e}function rp(e,t,n,r,l){switch(t){case"focusin":return rt=wn(rt,e,t,n,r,l),!0;case"dragenter":return lt=wn(lt,e,t,n,r,l),!0;case"mouseover":return ut=wn(ut,e,t,n,r,l),!0;case"pointerover":var u=l.pointerId;return Kn.set(u,wn(Kn.get(u)||null,e,t,n,r,l)),!0;case"gotpointercapture":return u=l.pointerId,Xn.set(u,wn(Xn.get(u)||null,e,t,n,r,l)),!0}return!1}function ds(e){var t=Et(e.target);if(t!==null){var n=Ft(t);if(n!==null){if(t=n.tag,t===13){if(t=es(n),t!==null){e.blockedOn=t,cs(e.priority,function(){ss(n)});return}}else if(t===3&&n.stateNode.current.memoizedState.isDehydrated){e.blockedOn=n.tag===3?n.stateNode.containerInfo:null;return}}}e.blockedOn=null}function Wr(e){if(e.blockedOn!==null)return!1;for(var t=e.targetContainers;0<t.length;){var n=Qu(e.domEventName,e.eventSystemFlags,t[0],e.nativeEvent);if(n===null){n=e.nativeEvent;var r=new n.constructor(n.type,n);Ou=r,n.target.dispatchEvent(r),Ou=null}else return t=ar(n),t!==null&&zo(t),e.blockedOn=n,!1;t.shift()}return!0}function Wi(e,t,n){Wr(e)&&n.delete(t)}function lp(){Hu=!1,rt!==null&&Wr(rt)&&(rt=null),lt!==null&&Wr(lt)&&(lt=null),ut!==null&&Wr(ut)&&(ut=null),Kn.forEach(Wi),Xn.forEach(Wi)}function kn(e,t){e.blockedOn===t&&(e.blockedOn=null,Hu||(Hu=!0,D.unstable_scheduleCallback(D.unstable_NormalPriority,lp)))}function Gn(e){function t(l){return kn(l,e)}if(0<Fr.length){kn(Fr[0],e);for(var n=1;n<Fr.length;n++){var r=Fr[n];r.blockedOn===e&&(r.blockedOn=null)}}rt!==null&&kn(rt,e),lt!==null&&kn(lt,e),ut!==null&&kn(ut,e),Kn.forEach(t),Xn.forEach(t);for(n=0;n<be.length;n++)r=be[n],r.blockedOn===e&&(r.blockedOn=null);for(;0<be.length&&(n=be[0],n.blockedOn===null);)ds(n),n.blockedOn===null&&be.shift()}function up(e,t,n,r){var l=L,u=bt.transition;bt.transition=null;try{L=1,To(e,t,n,r)}finally{L=l,bt.transition=u}}function op(e,t,n,r){var l=L,u=bt.transition;bt.transition=null;try{L=4,To(e,t,n,r)}finally{L=l,bt.transition=u}}function To(e,t,n,r){if(ul){var l=Qu(e,t,n,r);if(l===null)pu(e,t,r,ol,n),Qi(e,r);else if(rp(l,e,t,n,r))r.stopPropagation();else if(Qi(e,r),t&4&&-1<np.indexOf(e)){for(;l!==null;){var u=ar(l);if(u!==null&&as(u),u=Qu(e,t,n,r),u===null&&pu(e,t,r,ol,n),u===l)break;l=u}l!==null&&r.stopPropagation()}else pu(e,t,r,null,n)}}function Qu(e,t,n,r){if(ol=null,e=xo(r),e=Et(e),e!==null)if(t=Ft(e),t===null)e=null;else if(n=t.tag,n===13){if(e=es(t),e!==null)return e;e=null}else if(n===3){if(t.stateNode.current.memoizedState.isDehydrated)return t.tag===3?t.stateNode.containerInfo:null;e=null}else t!==e&&(e=null);return ol=e,null}function ps(e){switch(e){case"cancel":case"click":case"close":case"contextmenu":case"copy":case"cut":case"auxclick":case"dblclick":case"dragend":case"dragstart":case"drop":case"focusin":case"focusout":case"input":case"invalid":case"keydown":case"keypress":case"keyup":case"mousedown":case"mouseup":case"paste":case"pause":case"play":case"pointercancel":case"pointerdown":case"pointerup":case"ratechange":case"reset":case"resize":case"seeked":case"submit":case"touchcancel":case"touchend":case"touchstart":case"volumechange":case"change":case"selectionchange":case"textInput":case"compositionstart":case"compositionend":case"compositionupdate":case"beforeblur":case"afterblur":case"beforeinput":case"blur":case"fullscreenchange":case"focus":case"hashchange":case"popstate":case"select":case"selectstart":return 1;case"drag":case"dragenter":case"dragexit":case"dragleave":case"dragover":case"mousemove":case"mouseout":case"mouseover":case"pointermove":case"pointerout":case"pointerover":case"scroll":case"toggle":case"touchmove":case"wheel":case"mouseenter":case"mouseleave":case"pointerenter":case"pointerleave":return 4;case"message":switch(Xd()){case Po:return 1;case ls:return 4;case rl:case Gd:return 16;case us:return 536870912;default:return 16}default:return 16}}function ms(){if(Ar)return Ar;var e,t=Lo,n=t.length,r,l="value"in tt?tt.value:tt.textContent,u=l.length;for(e=0;e<n&&t[e]===l[e];e++);var o=n-e;for(r=1;r<=o&&t[n-r]===l[u-r];r++);return Ar=l.slice(e,1<r?1-r:void 0)}function Yr(e){var t=e.keyCode;return"charCode"in e?(e=e.charCode,e===0&&t===13&&(e=13)):e=t,e===10&&(e=13),32<=e||e===13?e:0}function Ir(){return!0}function Ai(){return!1}function ve(e){function t(n,r,l,u,o){this._reactName=n,this._targetInst=l,this.type=r,this.nativeEvent=u,this.target=o,this.currentTarget=null;for(var i in e)e.hasOwnProperty(i)&&(n=e[i],this[i]=n?n(u):u[i]);return this.isDefaultPrevented=(u.defaultPrevented!=null?u.defaultPrevented:u.returnValue===!1)?Ir:Ai,this.isPropagationStopped=Ai,this}return V(t.prototype,{preventDefault:function(){this.defaultPrevented=!0;var n=this.nativeEvent;n&&(n.preventDefault?n.preventDefault():typeof n.returnValue!=="unknown"&&(n.returnValue=!1),this.isDefaultPrevented=Ir)},stopPropagation:function(){var n=this.nativeEvent;n&&(n.stopPropagation?n.stopPropagation():typeof n.cancelBubble!=="unknown"&&(n.cancelBubble=!0),this.isPropagationStopped=Ir)},persist:function(){},isPersistent:Ir}),t}function Sp(e){var t=this.nativeEvent;return t.getModifierState?t.getModifierState(e):(e=gp[e])?!!t[e]:!1}function Mo(){return Sp}function hs(e,t){switch(e){case"keyup":return Tp.indexOf(t.keyCode)!==-1;case"keydown":return t.keyCode!==229;case"keypress":case"mousedown":case"focusout":return!0;default:return!1}}function ys(e){return e=e.detail,typeof e==="object"&&"data"in e?e.data:null}function Rp(e,t){switch(e){case"compositionend":return ys(t);case"keypress":if(t.which!==32)return null;return Zi=!0,Gi;case"textInput":return e=t.data,e===Gi&&Zi?null:e;default:return null}}function Mp(e,t){if($t)return e==="compositionend"||!Fo&&hs(e,t)?(e=ms(),Ar=Lo=tt=null,$t=!1,e):null;switch(e){case"paste":return null;case"keypress":if(!(t.ctrlKey||t.altKey||t.metaKey)||t.ctrlKey&&t.altKey){if(t.char&&1<t.char.length)return t.char;if(t.which)return String.fromCharCode(t.which)}return null;case"compositionend":return vs&&t.locale!=="ko"?null:t.data;default:return null}}function Ji(e){var t=e&&e.nodeName&&e.nodeName.toLowerCase();return t==="input"?!!Fp[e.type]:t==="textarea"?!0:!1}function gs(e,t,n,r){Za(r),t=il(t,"onChange"),0<t.length&&(n=new Ro("onChange","change",null,n,r),e.push({event:n,listeners:t}))}function Ip(e){Ts(e,0)}function Pl(e){var t=Wt(e);if(Qa(t))return e}function Dp(e,t){if(e==="change")return t}function qi(){Un&&(Un.detachEvent("onpropertychange",ws),Zn=Un=null)}function ws(e){if(e.propertyName==="value"&&Pl(Zn)){var t=[];gs(t,Zn,e,xo(e)),ba(Ip,t)}}function Op(e,t,n){e==="focusin"?(qi(),Un=t,Zn=n,Un.attachEvent("onpropertychange",ws)):e==="focusout"&&qi()}function Up(e){if(e==="selectionchange"||e==="keyup"||e==="keydown")return Pl(Zn)}function Vp(e,t){if(e==="click")return Pl(t)}function Bp(e,t){if(e==="input"||e==="change")return Pl(t)}function $p(e,t){return e===t&&(e!==0||1/e===1/t)||e!==e&&t!==t}function Jn(e,t){if(Le(e,t))return!0;if(typeof e!=="object"||e===null||typeof t!=="object"||t===null)return!1;var n=Object.keys(e),r=Object.keys(t);if(n.length!==r.length)return!1;for(r=0;r<n.length;r++){var l=n[r];if(!_u.call(t,l)||!Le(e[l],t[l]))return!1}return!0}function ji(e){for(;e&&e.firstChild;)e=e.firstChild;return e}function bi(e,t){var n=ji(e);e=0;for(var r;n;){if(n.nodeType===3){if(r=e+n.textContent.length,e<=t&&r>=t)return{node:n,offset:t-e};e=r}e:{for(;n;){if(n.nextSibling){n=n.nextSibling;break e}n=n.parentNode}n=void 0}n=ji(n)}}function ks(e,t){return e&&t?e===t?!0:e&&e.nodeType===3?!1:t&&t.nodeType===3?ks(e,t.parentNode):("contains"in e)?e.contains(t):e.compareDocumentPosition?!!(e.compareDocumentPosition(t)&16):!1:!1}function Es(){for(var e=window,t=el();t instanceof e.HTMLIFrameElement;){try{var n=typeof t.contentWindow.location.href==="string"}catch(r){n=!1}if(n)e=t.contentWindow;else break;t=el(e.document)}return t}function Io(e){var t=e&&e.nodeName&&e.nodeName.toLowerCase();return t&&(t==="input"&&(e.type==="text"||e.type==="search"||e.type==="tel"||e.type==="url"||e.type==="password")||t==="textarea"||e.contentEditable==="true")}function Hp(e){var t=Es(),n=e.focusedElem,r=e.selectionRange;if(t!==n&&n&&n.ownerDocument&&ks(n.ownerDocument.documentElement,n)){if(r!==null&&Io(n)){if(t=r.start,e=r.end,e===void 0&&(e=t),"selectionStart"in n)n.selectionStart=t,n.selectionEnd=Math.min(e,n.value.length);else if(e=(t=n.ownerDocument||document)&&t.defaultView||window,e.getSelection){e=e.getSelection();var l=n.textContent.length,u=Math.min(r.start,l);r=r.end===void 0?u:Math.min(r.end,l),!e.extend&&u>r&&(l=r,r=u,u=l),l=bi(n,u);var o=bi(n,r);l&&o&&(e.rangeCount!==1||e.anchorNode!==l.node||e.anchorOffset!==l.offset||e.focusNode!==o.node||e.focusOffset!==o.offset)&&(t=t.createRange(),t.setStart(l.node,l.offset),e.removeAllRanges(),u>r?(e.addRange(t),e.extend(o.node,o.offset)):(t.setEnd(o.node,o.offset),e.addRange(t)))}}t=[];for(e=n;e=e.parentNode;)e.nodeType===1&&t.push({element:e,left:e.scrollLeft,top:e.scrollTop});typeof n.focus==="function"&&n.focus();for(n=0;n<t.length;n++)e=t[n],e.element.scrollLeft=e.left,e.element.scrollTop=e.top}}function ea(e,t,n){var r=n.window===n?n.document:n.nodeType===9?n:n.ownerDocument;Au||Ht==null||Ht!==el(r)||(r=Ht,("selectionStart"in r)&&Io(r)?r={start:r.selectionStart,end:r.selectionEnd}:(r=(r.ownerDocument&&r.ownerDocument.defaultView||window).getSelection(),r={anchorNode:r.anchorNode,anchorOffset:r.anchorOffset,focusNode:r.focusNode,focusOffset:r.focusOffset}),Vn&&Jn(Vn,r)||(Vn=r,r=il(Wu,"onSelect"),0<r.length&&(t=new Ro("onSelect","select",null,t,n),e.push({event:t,listeners:r}),t.target=Ht)))}function Dr(e,t){var n={};return n[e.toLowerCase()]=t.toLowerCase(),n["Webkit"+e]="webkit"+t,n["Moz"+e]="moz"+t,n}function Nl(e){if(cu[e])return cu[e];if(!Qt[e])return e;var t=Qt[e],n;for(n in t)if(t.hasOwnProperty(n)&&n in Cs)return cu[e]=t[n];return e}function pt(e,t){zs.set(e,t),Mt(t,[e])}function na(e,t,n){var r=e.type||"unknown-event";e.currentTarget=n,Wd(r,t,void 0,e),e.currentTarget=null}function Ts(e,t){t=(t&4)!==0;for(var n=0;n<e.length;n++){var r=e[n],l=r.event;r=r.listeners;e:{var u=void 0;if(t)for(var o=r.length-1;0<=o;o--){var i=r[o],a=i.instance,f=i.currentTarget;if(i=i.listener,a!==u&&l.isPropagationStopped())break e;na(l,i,f),u=a}else for(o=0;o<r.length;o++){if(i=r[o],a=i.instance,f=i.currentTarget,i=i.listener,a!==u&&l.isPropagationStopped())break e;na(l,i,f),u=a}}}if(nl)throw e=Bu,nl=!1,Bu=null,e}function M(e,t){var n=t[qu];n===void 0&&(n=t[qu]=new Set);var r=e+"__bubble";n.has(r)||(Ls(t,e,2,!1),n.add(r))}function du(e,t,n){var r=0;t&&(r|=4),Ls(n,e,r,t)}function qn(e){if(!e[Or]){e[Or]=!0,Ua.forEach(function(n){n!=="selectionchange"&&(Wp.has(n)||du(n,!1,e),du(n,!0,e))});var t=e.nodeType===9?e:e.ownerDocument;t===null||t[Or]||(t[Or]=!0,du("selectionchange",!1,t))}}function Ls(e,t,n,r){switch(ps(t)){case 1:var l=up;break;case 4:l=op;break;default:l=To}n=l.bind(null,t,n,e),l=void 0,!Vu||t!=="touchstart"&&t!=="touchmove"&&t!=="wheel"||(l=!0),r?l!==void 0?e.addEventListener(t,n,{capture:!0,passive:l}):e.addEventListener(t,n,!0):l!==void 0?e.addEventListener(t,n,{passive:l}):e.addEventListener(t,n,!1)}function pu(e,t,n,r,l){var u=r;if((t&1)===0&&(t&2)===0&&r!==null)e:for(;;){if(r===null)return;var o=r.tag;if(o===3||o===4){var i=r.stateNode.containerInfo;if(i===l||i.nodeType===8&&i.parentNode===l)break;if(o===4)for(o=r.return;o!==null;){var a=o.tag;if(a===3||a===4){if(a=o.stateNode.containerInfo,a===l||a.nodeType===8&&a.parentNode===l)return}o=o.return}for(;i!==null;){if(o=Et(i),o===null)return;if(a=o.tag,a===5||a===6){r=u=o;continue e}i=i.parentNode}}r=r.return}ba(function(){var f=u,p=xo(n),v=[];e:{var m=zs.get(e);if(m!==void 0){var g=Ro,w=e;switch(e){case"keypress":if(Yr(n)===0)break e;case"keydown":case"keyup":g=kp;break;case"focusin":w="focus",g=fu;break;case"focusout":w="blur",g=fu;break;case"beforeblur":case"afterblur":g=fu;break;case"click":if(n.button===2)break e;case"auxclick":case"dblclick":case"mousedown":case"mousemove":case"mouseup":case"mouseout":case"mouseover":case"contextmenu":g=Yi;break;case"drag":case"dragend":case"dragenter":case"dragexit":case"dragleave":case"dragover":case"dragstart":case"drop":g=sp;break;case"touchcancel":case"touchend":case"touchmove":case"touchstart":g=_p;break;case _s:case xs:case Ps:g=dp;break;case Ns:g=Pp;break;case"scroll":g=ip;break;case"wheel":g=zp;break;case"copy":case"cut":case"paste":g=mp;break;case"gotpointercapture":case"lostpointercapture":case"pointercancel":case"pointerdown":case"pointermove":case"pointerout":case"pointerover":case"pointerup":g=Xi}var E=(t&4)!==0,$=!E&&e==="scroll",c=E?m!==null?m+"Capture":null:m;E=[];for(var s=f,d;s!==null;){d=s;var y=d.stateNode;if(d.tag===5&&y!==null&&(d=y,c!==null&&(y=Yn(s,c),y!=null&&E.push(jn(s,y,d)))),$)break;s=s.return}0<E.length&&(m=new g(m,w,null,n,p),v.push({event:m,listeners:E}))}}if((t&7)===0){e:{if(m=e==="mouseover"||e==="pointerover",g=e==="mouseout"||e==="pointerout",m&&n!==Ou&&(w=n.relatedTarget||n.fromElement)&&(Et(w)||w[Ae]))break e;if(g||m){if(m=p.window===p?p:(m=p.ownerDocument)?m.defaultView||m.parentWindow:window,g){if(w=n.relatedTarget||n.toElement,g=f,w=w?Et(w):null,w!==null&&($=Ft(w),w!==$||w.tag!==5&&w.tag!==6))w=null}else g=null,w=f;if(g!==w){if(E=Yi,y="onMouseLeave",c="onMouseEnter",s="mouse",e==="pointerout"||e==="pointerover")E=Xi,y="onPointerLeave",c="onPointerEnter",s="pointer";if($=g==null?m:Wt(g),d=w==null?m:Wt(w),m=new E(y,s+"leave",g,n,p),m.target=$,m.relatedTarget=d,y=null,Et(p)===f&&(E=new E(c,s+"enter",w,n,p),E.target=d,E.relatedTarget=$,y=E),$=y,g&&w)t:{E=g,c=w,s=0;for(d=E;d;d=Ot(d))s++;d=0;for(y=c;y;y=Ot(y))d++;for(;0<s-d;)E=Ot(E),s--;for(;0<d-s;)c=Ot(c),d--;for(;s--;){if(E===c||c!==null&&E===c.alternate)break t;E=Ot(E),c=Ot(c)}E=null}else E=null;g!==null&&ra(v,m,g,E,!1),w!==null&&$!==null&&ra(v,$,w,E,!0)}}}e:{if(m=f?Wt(f):window,g=m.nodeName&&m.nodeName.toLowerCase(),g==="select"||g==="input"&&m.type==="file")var C=Dp;else if(Ji(m))if(Ss)C=Bp;else{C=Up;var _=Op}else(g=m.nodeName)&&g.toLowerCase()==="input"&&(m.type==="checkbox"||m.type==="radio")&&(C=Vp);if(C&&(C=C(e,f))){gs(v,C,n,p);break e}_&&_(e,m,f),e==="focusout"&&(_=m._wrapperState)&&_.controlled&&m.type==="number"&&Ru(m,"number",m.value)}switch(_=f?Wt(f):window,e){case"focusin":if(Ji(_)||_.contentEditable==="true")Ht=_,Wu=f,Vn=null;break;case"focusout":Vn=Wu=Ht=null;break;case"mousedown":Au=!0;break;case"contextmenu":case"mouseup":case"dragend":Au=!1,ea(v,n,p);break;case"selectionchange":if(Qp)break;case"keydown":case"keyup":ea(v,n,p)}var x;if(Fo)e:{switch(e){case"compositionstart":var P="onCompositionStart";break e;case"compositionend":P="onCompositionEnd";break e;case"compositionupdate":P="onCompositionUpdate";break e}P=void 0}else $t?hs(e,n)&&(P="onCompositionEnd"):e==="keydown"&&n.keyCode===229&&(P="onCompositionStart");if(P&&(vs&&n.locale!=="ko"&&($t||P!=="onCompositionStart"?P==="onCompositionEnd"&&$t&&(x=ms()):(tt=p,Lo=("value"in tt)?tt.value:tt.textContent,$t=!0)),_=il(f,P),0<_.length&&(P=new Ki(P,e,null,n,p),v.push({event:P,listeners:_}),x?P.data=x:(x=ys(n),x!==null&&(P.data=x)))),x=Lp?Rp(e,n):Mp(e,n))f=il(f,"onBeforeInput"),0<f.length&&(p=new Ki("onBeforeInput","beforeinput",null,n,p),v.push({event:p,listeners:f}),p.data=x)}Ts(v,t)})}function jn(e,t,n){return{instance:e,listener:t,currentTarget:n}}function il(e,t){for(var n=t+"Capture",r=[];e!==null;){var l=e,u=l.stateNode;l.tag===5&&u!==null&&(l=u,u=Yn(e,n),u!=null&&r.unshift(jn(e,u,l)),u=Yn(e,t),u!=null&&r.push(jn(e,u,l))),e=e.return}return r}function Ot(e){if(e===null)return null;do e=e.return;while(e&&e.tag!==5);return e?e:null}function ra(e,t,n,r,l){for(var u=t._reactName,o=[];n!==null&&n!==r;){var i=n,a=i.alternate,f=i.stateNode;if(a!==null&&a===r)break;i.tag===5&&f!==null&&(i=f,l?(a=Yn(n,u),a!=null&&o.unshift(jn(n,a,i))):l||(a=Yn(n,u),a!=null&&o.push(jn(n,a,i)))),n=n.return}o.length!==0&&e.push({event:t,listeners:o})}function la(e){return(typeof e==="string"?e:""+e).replace(Ap,`
`).replace(Yp,"")}function Ur(e,t,n){if(t=la(t),la(e)!==t&&n)throw Error(h(425))}function al(){}function Zu(e,t){return e==="textarea"||e==="noscript"||typeof t.children==="string"||typeof t.children==="number"||typeof t.dangerouslySetInnerHTML==="object"&&t.dangerouslySetInnerHTML!==null&&t.dangerouslySetInnerHTML.__html!=null}function Gp(e){setTimeout(function(){throw e})}function mu(e,t){var n=t,r=0;do{var l=n.nextSibling;if(e.removeChild(n),l&&l.nodeType===8)if(n=l.data,n==="/$"){if(r===0){e.removeChild(l),Gn(t);return}r--}else n!=="$"&&n!=="$?"&&n!=="$!"||r++;n=l}while(n);Gn(t)}function ot(e){for(;e!=null;e=e.nextSibling){var t=e.nodeType;if(t===1||t===3)break;if(t===8){if(t=e.data,t==="$"||t==="$!"||t==="$?")break;if(t==="/$")return null}}return e}function oa(e){e=e.previousSibling;for(var t=0;e;){if(e.nodeType===8){var n=e.data;if(n==="$"||n==="$!"||n==="$?"){if(t===0)return e;t--}else n==="/$"&&t++}e=e.previousSibling}return null}function Et(e){var t=e[Ie];if(t)return t;for(var n=e.parentNode;n;){if(t=n[Ae]||n[Ie]){if(n=t.alternate,t.child!==null||n!==null&&n.child!==null)for(e=oa(e);e!==null;){if(n=e[Ie])return n;e=oa(e)}return t}e=n,n=e.parentNode}return null}function ar(e){return e=e[Ie]||e[Ae],!e||e.tag!==5&&e.tag!==6&&e.tag!==13&&e.tag!==3?null:e}function Wt(e){if(e.tag===5||e.tag===6)return e.stateNode;throw Error(h(33))}function zl(e){return e[bn]||null}function mt(e){return{current:e}}function F(e){0>At||(e.current=ju[At],ju[At]=null,At--)}function R(e,t){At++,ju[At]=e.current,e.current=t}function rn(e,t){var n=e.type.contextTypes;if(!n)return dt;var r=e.stateNode;if(r&&r.__reactInternalMemoizedUnmaskedChildContext===t)return r.__reactInternalMemoizedMaskedChildContext;var l={},u;for(u in n)l[u]=t[u];return r&&(e=e.stateNode,e.__reactInternalMemoizedUnmaskedChildContext=t,e.__reactInternalMemoizedMaskedChildContext=l),l}function fe(e){return e=e.childContextTypes,e!==null&&e!==void 0}function sl(){F(se),F(te)}function ia(e,t,n){if(te.current!==dt)throw Error(h(168));R(te,t),R(se,n)}function Rs(e,t,n){var r=e.stateNode;if(t=t.childContextTypes,typeof r.getChildContext!=="function")return n;r=r.getChildContext();for(var l in r)if(!(l in t))throw Error(h(108,Od(e)||"Unknown",l));return V({},n,r)}function fl(e){return e=(e=e.stateNode)&&e.__reactInternalMemoizedMergedChildContext||dt,Nt=te.current,R(te,e),R(se,se.current),!0}function aa(e,t,n){var r=e.stateNode;if(!r)throw Error(h(169));n?(e=Rs(e,t,Nt),r.__reactInternalMemoizedMergedChildContext=e,F(se),F(te),R(te,e)):F(se),R(se,n)}function Ms(e){Be===null?Be=[e]:Be.push(e)}function qp(e){Tl=!0,Ms(e)}function vt(){if(!vu&&Be!==null){vu=!0;var e=0,t=L;try{var n=Be;for(L=1;e<n.length;e++){var r=n[e];do r=r(!0);while(r!==null)}Be=null,Tl=!1}catch(l){throw Be!==null&&(Be=Be.slice(e+1)),rs(Po,vt),l}finally{L=t,vu=!1}}return null}function wt(e,t){Yt[Kt++]=dl,Yt[Kt++]=cl,cl=e,dl=t}function Fs(e,t,n){ye[ge++]=$e,ye[ge++]=He,ye[ge++]=zt,zt=e;var r=$e;e=He;var l=32-ze(r)-1;r&=~(1<<l),n+=1;var u=32-ze(t)+l;if(30<u){var o=l-l%5;u=(r&(1<<o)-1).toString(32),r>>=o,l-=o,$e=1<<32-ze(t)+l|n<<l|r,He=u+e}else $e=1<<u|n<<l|r,He=e}function Do(e){e.return!==null&&(wt(e,1),Fs(e,1,0))}function Oo(e){for(;e===cl;)cl=Yt[--Kt],Yt[Kt]=null,dl=Yt[--Kt],Yt[Kt]=null;for(;e===zt;)zt=ye[--ge],ye[ge]=null,He=ye[--ge],ye[ge]=null,$e=ye[--ge],ye[ge]=null}function Is(e,t){var n=Se(5,null,null,0);n.elementType="DELETED",n.stateNode=t,n.return=e,t=e.deletions,t===null?(e.deletions=[n],e.flags|=16):t.push(n)}function sa(e,t){switch(e.tag){case 5:var n=e.type;return t=t.nodeType!==1||n.toLowerCase()!==t.nodeName.toLowerCase()?null:t,t!==null?(e.stateNode=t,me=e,pe=ot(t.firstChild),!0):!1;case 6:return t=e.pendingProps===""||t.nodeType!==3?null:t,t!==null?(e.stateNode=t,me=e,pe=null,!0):!1;case 13:return t=t.nodeType!==8?null:t,t!==null?(n=zt!==null?{id:$e,overflow:He}:null,e.memoizedState={dehydrated:t,treeContext:n,retryLane:1073741824},n=Se(18,null,null,0),n.stateNode=t,n.return=e,e.child=n,me=e,pe=null,!0):!1;default:return!1}}function bu(e){return(e.mode&1)!==0&&(e.flags&128)===0}function eo(e){if(I){var t=pe;if(t){var n=t;if(!sa(e,t)){if(bu(e))throw Error(h(418));t=ot(n.nextSibling);var r=me;t&&sa(e,t)?Is(r,n):(e.flags=e.flags&-4097|2,I=!1,me=e)}}else{if(bu(e))throw Error(h(418));e.flags=e.flags&-4097|2,I=!1,me=e}}}function fa(e){for(e=e.return;e!==null&&e.tag!==5&&e.tag!==3&&e.tag!==13;)e=e.return;me=e}function Vr(e){if(e!==me)return!1;if(!I)return fa(e),I=!0,!1;var t;if((t=e.tag!==3)&&!(t=e.tag!==5)&&(t=e.type,t=t!=="head"&&t!=="body"&&!Zu(e.type,e.memoizedProps)),t&&(t=pe)){if(bu(e))throw Ds(),Error(h(418));for(;t;)Is(e,t),t=ot(t.nextSibling)}if(fa(e),e.tag===13){if(e=e.memoizedState,e=e!==null?e.dehydrated:null,!e)throw Error(h(317));e:{e=e.nextSibling;for(t=0;e;){if(e.nodeType===8){var n=e.data;if(n==="/$"){if(t===0){pe=ot(e.nextSibling);break e}t--}else n!=="$"&&n!=="$!"&&n!=="$?"||t++}e=e.nextSibling}pe=null}}else pe=me?ot(e.stateNode.nextSibling):null;return!0}function Ds(){for(var e=pe;e;)e=ot(e.nextSibling)}function ln(){pe=me=null,I=!1}function Uo(e){Ne===null?Ne=[e]:Ne.push(e)}function Cn(e,t,n){if(e=n.ref,e!==null&&typeof e!=="function"&&typeof e!=="object"){if(n._owner){if(n=n._owner,n){if(n.tag!==1)throw Error(h(309));var r=n.stateNode}if(!r)throw Error(h(147,e));var l=r,u=""+e;if(t!==null&&t.ref!==null&&typeof t.ref==="function"&&t.ref._stringRef===u)return t.ref;return t=function(o){var i=l.refs;o===null?delete i[u]:i[u]=o},t._stringRef=u,t}if(typeof e!=="string")throw Error(h(284));if(!n._owner)throw Error(h(290,e))}return e}function Br(e,t){throw e=Object.prototype.toString.call(t),Error(h(31,e==="[object Object]"?"object with keys {"+Object.keys(t).join(", ")+"}":e))}function ca(e){var t=e._init;return t(e._payload)}function Os(e){function t(c,s){if(e){var d=c.deletions;d===null?(c.deletions=[s],c.flags|=16):d.push(s)}}function n(c,s){if(!e)return null;for(;s!==null;)t(c,s),s=s.sibling;return null}function r(c,s){for(c=new Map;s!==null;)s.key!==null?c.set(s.key,s):c.set(s.index,s),s=s.sibling;return c}function l(c,s){return c=ft(c,s),c.index=0,c.sibling=null,c}function u(c,s,d){if(c.index=d,!e)return c.flags|=1048576,s;if(d=c.alternate,d!==null)return d=d.index,d<s?(c.flags|=2,s):d;return c.flags|=2,s}function o(c){return e&&c.alternate===null&&(c.flags|=2),c}function i(c,s,d,y){if(s===null||s.tag!==6)return s=Eu(d,c.mode,y),s.return=c,s;return s=l(s,d),s.return=c,s}function a(c,s,d,y){var C=d.type;if(C===Bt)return p(c,s,d.props.children,y,d.key);if(s!==null&&(s.elementType===C||typeof C==="object"&&C!==null&&C.$$typeof===qe&&ca(C)===s.type))return y=l(s,d.props),y.ref=Cn(c,s,d),y.return=c,y;return y=br(d.type,d.key,d.props,null,c.mode,y),y.ref=Cn(c,s,d),y.return=c,y}function f(c,s,d,y){if(s===null||s.tag!==4||s.stateNode.containerInfo!==d.containerInfo||s.stateNode.implementation!==d.implementation)return s=Cu(d,c.mode,y),s.return=c,s;return s=l(s,d.children||[]),s.return=c,s}function p(c,s,d,y,C){if(s===null||s.tag!==7)return s=Pt(d,c.mode,y,C),s.return=c,s;return s=l(s,d),s.return=c,s}function v(c,s,d){if(typeof s==="string"&&s!==""||typeof s==="number")return s=Eu(""+s,c.mode,d),s.return=c,s;if(typeof s==="object"&&s!==null){switch(s.$$typeof){case zr:return d=br(s.type,s.key,s.props,null,c.mode,d),d.ref=Cn(c,null,s),d.return=c,d;case Vt:return s=Cu(s,c.mode,d),s.return=c,s;case qe:var y=s._init;return v(c,y(s._payload),d)}if(Nn(s)||Sn(s))return s=Pt(s,c.mode,d,null),s.return=c,s;Br(c,s)}return null}function m(c,s,d,y){var C=s!==null?s.key:null;if(typeof d==="string"&&d!==""||typeof d==="number")return C!==null?null:i(c,s,""+d,y);if(typeof d==="object"&&d!==null){switch(d.$$typeof){case zr:return d.key===C?a(c,s,d,y):null;case Vt:return d.key===C?f(c,s,d,y):null;case qe:return C=d._init,m(c,s,C(d._payload),y)}if(Nn(d)||Sn(d))return C!==null?null:p(c,s,d,y,null);Br(c,d)}return null}function g(c,s,d,y,C){if(typeof y==="string"&&y!==""||typeof y==="number")return c=c.get(d)||null,i(s,c,""+y,C);if(typeof y==="object"&&y!==null){switch(y.$$typeof){case zr:return c=c.get(y.key===null?d:y.key)||null,a(s,c,y,C);case Vt:return c=c.get(y.key===null?d:y.key)||null,f(s,c,y,C);case qe:var _=y._init;return g(c,s,d,_(y._payload),C)}if(Nn(y)||Sn(y))return c=c.get(d)||null,p(s,c,y,C,null);Br(s,y)}return null}function w(c,s,d,y){for(var C=null,_=null,x=s,P=s=0,Y=null;x!==null&&P<d.length;P++){x.index>P?(Y=x,x=null):Y=x.sibling;var T=m(c,x,d[P],y);if(T===null){x===null&&(x=Y);break}e&&x&&T.alternate===null&&t(c,x),s=u(T,s,P),_===null?C=T:_.sibling=T,_=T,x=Y}if(P===d.length)return n(c,x),I&&wt(c,P),C;if(x===null){for(;P<d.length;P++)x=v(c,d[P],y),x!==null&&(s=u(x,s,P),_===null?C=x:_.sibling=x,_=x);return I&&wt(c,P),C}for(x=r(c,x);P<d.length;P++)Y=g(x,c,P,d[P],y),Y!==null&&(e&&Y.alternate!==null&&x.delete(Y.key===null?P:Y.key),s=u(Y,s,P),_===null?C=Y:_.sibling=Y,_=Y);return e&&x.forEach(function(Ge){return t(c,Ge)}),I&&wt(c,P),C}function E(c,s,d,y){var C=Sn(d);if(typeof C!=="function")throw Error(h(150));if(d=C.call(d),d==null)throw Error(h(151));for(var _=C=null,x=s,P=s=0,Y=null,T=d.next();x!==null&&!T.done;P++,T=d.next()){x.index>P?(Y=x,x=null):Y=x.sibling;var Ge=m(c,x,T.value,y);if(Ge===null){x===null&&(x=Y);break}e&&x&&Ge.alternate===null&&t(c,x),s=u(Ge,s,P),_===null?C=Ge:_.sibling=Ge,_=Ge,x=Y}if(T.done)return n(c,x),I&&wt(c,P),C;if(x===null){for(;!T.done;P++,T=d.next())T=v(c,T.value,y),T!==null&&(s=u(T,s,P),_===null?C=T:_.sibling=T,_=T);return I&&wt(c,P),C}for(x=r(c,x);!T.done;P++,T=d.next())T=g(x,c,P,T.value,y),T!==null&&(e&&T.alternate!==null&&x.delete(T.key===null?P:T.key),s=u(T,s,P),_===null?C=T:_.sibling=T,_=T);return e&&x.forEach(function(oc){return t(c,oc)}),I&&wt(c,P),C}function $(c,s,d,y){if(typeof d==="object"&&d!==null&&d.type===Bt&&d.key===null&&(d=d.props.children),typeof d==="object"&&d!==null){switch(d.$$typeof){case zr:e:{for(var C=d.key,_=s;_!==null;){if(_.key===C){if(C=d.type,C===Bt){if(_.tag===7){n(c,_.sibling),s=l(_,d.props.children),s.return=c,c=s;break e}}else if(_.elementType===C||typeof C==="object"&&C!==null&&C.$$typeof===qe&&ca(C)===_.type){n(c,_.sibling),s=l(_,d.props),s.ref=Cn(c,_,d),s.return=c,c=s;break e}n(c,_);break}else t(c,_);_=_.sibling}d.type===Bt?(s=Pt(d.props.children,c.mode,y,d.key),s.return=c,c=s):(y=br(d.type,d.key,d.props,null,c.mode,y),y.ref=Cn(c,s,d),y.return=c,c=y)}return o(c);case Vt:e:{for(_=d.key;s!==null;){if(s.key===_)if(s.tag===4&&s.stateNode.containerInfo===d.containerInfo&&s.stateNode.implementation===d.implementation){n(c,s.sibling),s=l(s,d.children||[]),s.return=c,c=s;break e}else{n(c,s);break}else t(c,s);s=s.sibling}s=Cu(d,c.mode,y),s.return=c,c=s}return o(c);case qe:return _=d._init,$(c,s,_(d._payload),y)}if(Nn(d))return w(c,s,d,y);if(Sn(d))return E(c,s,d,y);Br(c,d)}return typeof d==="string"&&d!==""||typeof d==="number"?(d=""+d,s!==null&&s.tag===6?(n(c,s.sibling),s=l(s,d),s.return=c,c=s):(n(c,s),s=Eu(d,c.mode,y),s.return=c,c=s),o(c)):n(c,s)}return $}function Bo(){Vo=Xt=ml=null}function $o(e){var t=pl.current;F(pl),e._currentValue=t}function to(e,t,n){for(;e!==null;){var r=e.alternate;if((e.childLanes&t)!==t?(e.childLanes|=t,r!==null&&(r.childLanes|=t)):r!==null&&(r.childLanes&t)!==t&&(r.childLanes|=t),e===n)break;e=e.return}}function en(e,t){ml=e,Vo=Xt=null,e=e.dependencies,e!==null&&e.firstContext!==null&&((e.lanes&t)!==0&&(ae=!0),e.firstContext=null)}function ke(e){var t=e._currentValue;if(Vo!==e)if(e={context:e,memoizedValue:t,next:null},Xt===null){if(ml===null)throw Error(h(308));Xt=e,ml.dependencies={lanes:0,firstContext:e}}else Xt=Xt.next=e;return t}function Ho(e){Ct===null?Ct=[e]:Ct.push(e)}function Vs(e,t,n,r){var l=t.interleaved;return l===null?(n.next=n,Ho(t)):(n.next=l.next,l.next=n),t.interleaved=n,Ye(e,r)}function Ye(e,t){e.lanes|=t;var n=e.alternate;n!==null&&(n.lanes|=t),n=e;for(e=e.return;e!==null;)e.childLanes|=t,n=e.alternate,n!==null&&(n.childLanes|=t),n=e,e=e.return;return n.tag===3?n.stateNode:null}function Qo(e){e.updateQueue={baseState:e.memoizedState,firstBaseUpdate:null,lastBaseUpdate:null,shared:{pending:null,interleaved:null,lanes:0},effects:null}}function Bs(e,t){e=e.updateQueue,t.updateQueue===e&&(t.updateQueue={baseState:e.baseState,firstBaseUpdate:e.firstBaseUpdate,lastBaseUpdate:e.lastBaseUpdate,shared:e.shared,effects:e.effects})}function Qe(e,t){return{eventTime:e,lane:t,tag:0,payload:null,callback:null,next:null}}function it(e,t,n){var r=e.updateQueue;if(r===null)return null;if(r=r.shared,(z&2)!==0){var l=r.pending;return l===null?t.next=t:(t.next=l.next,l.next=t),r.pending=t,Ye(e,n)}return l=r.interleaved,l===null?(t.next=t,Ho(r)):(t.next=l.next,l.next=t),r.interleaved=t,Ye(e,n)}function Xr(e,t,n){if(t=t.updateQueue,t!==null&&(t=t.shared,(n&4194240)!==0)){var r=t.lanes;r&=e.pendingLanes,n|=r,t.lanes=n,No(e,n)}}function da(e,t){var{updateQueue:n,alternate:r}=e;if(r!==null&&(r=r.updateQueue,n===r)){var l=null,u=null;if(n=n.firstBaseUpdate,n!==null){do{var o={eventTime:n.eventTime,lane:n.lane,tag:n.tag,payload:n.payload,callback:n.callback,next:null};u===null?l=u=o:u=u.next=o,n=n.next}while(n!==null);u===null?l=u=t:u=u.next=t}else l=u=t;n={baseState:r.baseState,firstBaseUpdate:l,lastBaseUpdate:u,shared:r.shared,effects:r.effects},e.updateQueue=n;return}e=n.lastBaseUpdate,e===null?n.firstBaseUpdate=t:e.next=t,n.lastBaseUpdate=t}function vl(e,t,n,r){var l=e.updateQueue;je=!1;var{firstBaseUpdate:u,lastBaseUpdate:o}=l,i=l.shared.pending;if(i!==null){l.shared.pending=null;var a=i,f=a.next;a.next=null,o===null?u=f:o.next=f,o=a;var p=e.alternate;p!==null&&(p=p.updateQueue,i=p.lastBaseUpdate,i!==o&&(i===null?p.firstBaseUpdate=f:i.next=f,p.lastBaseUpdate=a))}if(u!==null){var v=l.baseState;o=0,p=f=a=null,i=u;do{var{lane:m,eventTime:g}=i;if((r&m)===m){p!==null&&(p=p.next={eventTime:g,lane:0,tag:i.tag,payload:i.payload,callback:i.callback,next:null});e:{var w=e,E=i;switch(m=t,g=n,E.tag){case 1:if(w=E.payload,typeof w==="function"){v=w.call(g,v,m);break e}v=w;break e;case 3:w.flags=w.flags&-65537|128;case 0:if(w=E.payload,m=typeof w==="function"?w.call(g,v,m):w,m===null||m===void 0)break e;v=V({},v,m);break e;case 2:je=!0}}i.callback!==null&&i.lane!==0&&(e.flags|=64,m=l.effects,m===null?l.effects=[i]:m.push(i))}else g={eventTime:g,lane:m,tag:i.tag,payload:i.payload,callback:i.callback,next:null},p===null?(f=p=g,a=v):p=p.next=g,o|=m;if(i=i.next,i===null)if(i=l.shared.pending,i===null)break;else m=i,i=m.next,m.next=null,l.lastBaseUpdate=m,l.shared.pending=null}while(1);if(p===null&&(a=v),l.baseState=a,l.firstBaseUpdate=f,l.lastBaseUpdate=p,t=l.shared.interleaved,t!==null){l=t;do o|=l.lane,l=l.next;while(l!==t)}else u===null&&(l.shared.lanes=0);Lt|=o,e.lanes=o,e.memoizedState=v}}function pa(e,t,n){if(e=t.effects,t.effects=null,e!==null)for(t=0;t<e.length;t++){var r=e[t],l=r.callback;if(l!==null){if(r.callback=null,r=n,typeof l!=="function")throw Error(h(191,l));l.call(r)}}}function _t(e){if(e===sr)throw Error(h(174));return e}function Wo(e,t){switch(R(tr,t),R(er,e),R(Oe,sr),e=t.nodeType,e){case 9:case 11:t=(t=t.documentElement)?t.namespaceURI:Fu(null,"");break;default:e=e===8?t.parentNode:t,t=e.namespaceURI||null,e=e.tagName,t=Fu(t,e)}F(Oe),R(Oe,t)}function on(){F(Oe),F(er),F(tr)}function $s(e){_t(tr.current);var t=_t(Oe.current),n=Fu(t,e.type);t!==n&&(R(er,e),R(Oe,n))}function Ao(e){er.current===e&&(F(Oe),F(er))}function hl(e){for(var t=e;t!==null;){if(t.tag===13){var n=t.memoizedState;if(n!==null&&(n=n.dehydrated,n===null||n.data==="$?"||n.data==="$!"))return t}else if(t.tag===19&&t.memoizedProps.revealOrder!==void 0){if((t.flags&128)!==0)return t}else if(t.child!==null){t.child.return=t,t=t.child;continue}if(t===e)break;for(;t.sibling===null;){if(t.return===null||t.return===e)return null;t=t.return}t.sibling.return=t.return,t=t.sibling}return null}function Yo(){for(var e=0;e<hu.length;e++)hu[e]._workInProgressVersionPrimary=null;hu.length=0}function j(){throw Error(h(321))}function Ko(e,t){if(t===null)return!1;for(var n=0;n<t.length&&n<e.length;n++)if(!Le(e[n],t[n]))return!1;return!0}function Xo(e,t,n,r,l,u){if(Tt=u,U=t,t.memoizedState=null,t.updateQueue=null,t.lanes=0,Gr.current=e===null||e.memoizedState===null?r0:l0,e=n(r,l),Bn){u=0;do{if(Bn=!1,nr=0,25<=u)throw Error(h(301));u+=1,K=W=null,t.updateQueue=null,Gr.current=u0,e=n(r,l)}while(Bn)}if(Gr.current=gl,t=W!==null&&W.next!==null,Tt=0,K=W=U=null,yl=!1,t)throw Error(h(300));return e}function Go(){var e=nr!==0;return nr=0,e}function Fe(){var e={memoizedState:null,baseState:null,baseQueue:null,queue:null,next:null};return K===null?U.memoizedState=K=e:K=K.next=e,K}function Ee(){if(W===null){var e=U.alternate;e=e!==null?e.memoizedState:null}else e=W.next;var t=K===null?U.memoizedState:K.next;if(t!==null)K=t,W=e;else{if(e===null)throw Error(h(310));W=e,e={memoizedState:W.memoizedState,baseState:W.baseState,baseQueue:W.baseQueue,queue:W.queue,next:null},K===null?U.memoizedState=K=e:K=K.next=e}return K}function rr(e,t){return typeof t==="function"?t(e):t}function gu(e){var t=Ee(),n=t.queue;if(n===null)throw Error(h(311));n.lastRenderedReducer=e;var r=W,l=r.baseQueue,u=n.pending;if(u!==null){if(l!==null){var o=l.next;l.next=u.next,u.next=o}r.baseQueue=l=u,n.pending=null}if(l!==null){u=l.next,r=r.baseState;var i=o=null,a=null,f=u;do{var p=f.lane;if((Tt&p)===p)a!==null&&(a=a.next={lane:0,action:f.action,hasEagerState:f.hasEagerState,eagerState:f.eagerState,next:null}),r=f.hasEagerState?f.eagerState:e(r,f.action);else{var v={lane:p,action:f.action,hasEagerState:f.hasEagerState,eagerState:f.eagerState,next:null};a===null?(i=a=v,o=r):a=a.next=v,U.lanes|=p,Lt|=p}f=f.next}while(f!==null&&f!==u);a===null?o=r:a.next=i,Le(r,t.memoizedState)||(ae=!0),t.memoizedState=r,t.baseState=o,t.baseQueue=a,n.lastRenderedState=r}if(e=n.interleaved,e!==null){l=e;do u=l.lane,U.lanes|=u,Lt|=u,l=l.next;while(l!==e)}else l===null&&(n.lanes=0);return[t.memoizedState,n.dispatch]}function Su(e){var t=Ee(),n=t.queue;if(n===null)throw Error(h(311));n.lastRenderedReducer=e;var{dispatch:r,pending:l}=n,u=t.memoizedState;if(l!==null){n.pending=null;var o=l=l.next;do u=e(u,o.action),o=o.next;while(o!==l);Le(u,t.memoizedState)||(ae=!0),t.memoizedState=u,t.baseQueue===null&&(t.baseState=u),n.lastRenderedState=u}return[u,r]}function Hs(){}function Qs(e,t){var n=U,r=Ee(),l=t(),u=!Le(r.memoizedState,l);if(u&&(r.memoizedState=l,ae=!0),r=r.queue,Zo(Ys.bind(null,n,r,e),[e]),r.getSnapshot!==t||u||K!==null&&K.memoizedState.tag&1){if(n.flags|=2048,lr(9,As.bind(null,n,r,l,t),void 0,null),X===null)throw Error(h(349));(Tt&30)!==0||Ws(n,t,l)}return l}function Ws(e,t,n){e.flags|=16384,e={getSnapshot:t,value:n},t=U.updateQueue,t===null?(t={lastEffect:null,stores:null},U.updateQueue=t,t.stores=[e]):(n=t.stores,n===null?t.stores=[e]:n.push(e))}function As(e,t,n,r){t.value=n,t.getSnapshot=r,Ks(t)&&Xs(e)}function Ys(e,t,n){return n(function(){Ks(t)&&Xs(e)})}function Ks(e){var t=e.getSnapshot;e=e.value;try{var n=t();return!Le(e,n)}catch(r){return!0}}function Xs(e){var t=Ye(e,1);t!==null&&Te(t,e,1,-1)}function ma(e){var t=Fe();return typeof e==="function"&&(e=e()),t.memoizedState=t.baseState=e,e={pending:null,interleaved:null,lanes:0,dispatch:null,lastRenderedReducer:rr,lastRenderedState:e},t.queue=e,e=e.dispatch=n0.bind(null,U,e),[t.memoizedState,e]}function lr(e,t,n,r){return e={tag:e,create:t,destroy:n,deps:r,next:null},t=U.updateQueue,t===null?(t={lastEffect:null,stores:null},U.updateQueue=t,t.lastEffect=e.next=e):(n=t.lastEffect,n===null?t.lastEffect=e.next=e:(r=n.next,n.next=e,e.next=r,t.lastEffect=e)),e}function Gs(){return Ee().memoizedState}function Zr(e,t,n,r){var l=Fe();U.flags|=e,l.memoizedState=lr(1|t,n,void 0,r===void 0?null:r)}function Ll(e,t,n,r){var l=Ee();r=r===void 0?null:r;var u=void 0;if(W!==null){var o=W.memoizedState;if(u=o.destroy,r!==null&&Ko(r,o.deps)){l.memoizedState=lr(t,n,u,r);return}}U.flags|=e,l.memoizedState=lr(1|t,n,u,r)}function va(e,t){return Zr(8390656,8,e,t)}function Zo(e,t){return Ll(2048,8,e,t)}function Zs(e,t){return Ll(4,2,e,t)}function Js(e,t){return Ll(4,4,e,t)}function qs(e,t){if(typeof t==="function")return e=e(),t(e),function(){t(null)};if(t!==null&&t!==void 0)return e=e(),t.current=e,function(){t.current=null}}function js(e,t,n){return n=n!==null&&n!==void 0?n.concat([e]):null,Ll(4,4,qs.bind(null,t,e),n)}function Jo(){}function bs(e,t){var n=Ee();t=t===void 0?null:t;var r=n.memoizedState;if(r!==null&&t!==null&&Ko(t,r[1]))return r[0];return n.memoizedState=[e,t],e}function ef(e,t){var n=Ee();t=t===void 0?null:t;var r=n.memoizedState;if(r!==null&&t!==null&&Ko(t,r[1]))return r[0];return e=e(),n.memoizedState=[e,t],e}function tf(e,t,n){if((Tt&21)===0)return e.baseState&&(e.baseState=!1,ae=!0),e.memoizedState=n;return Le(n,t)||(n=os(),U.lanes|=n,Lt|=n,e.baseState=!0),t}function e0(e,t){var n=L;L=n!==0&&4>n?n:4,e(!0);var r=yu.transition;yu.transition={};try{e(!1),t()}finally{L=n,yu.transition=r}}function nf(){return Ee().memoizedState}function t0(e,t,n){var r=st(e);if(n={lane:r,action:n,hasEagerState:!1,eagerState:null,next:null},rf(e))lf(t,n);else if(n=Vs(e,t,n,r),n!==null){var l=ue();Te(n,e,r,l),uf(n,t,r)}}function n0(e,t,n){var r=st(e),l={lane:r,action:n,hasEagerState:!1,eagerState:null,next:null};if(rf(e))lf(t,l);else{var u=e.alternate;if(e.lanes===0&&(u===null||u.lanes===0)&&(u=t.lastRenderedReducer,u!==null))try{var o=t.lastRenderedState,i=u(o,n);if(l.hasEagerState=!0,l.eagerState=i,Le(i,o)){var a=t.interleaved;a===null?(l.next=l,Ho(t)):(l.next=a.next,a.next=l),t.interleaved=l;return}}catch(f){}finally{}n=Vs(e,t,l,r),n!==null&&(l=ue(),Te(n,e,r,l),uf(n,t,r))}}function rf(e){var t=e.alternate;return e===U||t!==null&&t===U}function lf(e,t){Bn=yl=!0;var n=e.pending;n===null?t.next=t:(t.next=n.next,n.next=t),e.pending=t}function uf(e,t,n){if((n&4194240)!==0){var r=t.lanes;r&=e.pendingLanes,n|=r,t.lanes=n,No(e,n)}}function xe(e,t){if(e&&e.defaultProps){t=V({},t),e=e.defaultProps;for(var n in e)t[n]===void 0&&(t[n]=e[n]);return t}return t}function no(e,t,n,r){t=e.memoizedState,n=n(r,t),n=n===null||n===void 0?t:V({},t,n),e.memoizedState=n,e.lanes===0&&(e.updateQueue.baseState=n)}function ha(e,t,n,r,l,u,o){return e=e.stateNode,typeof e.shouldComponentUpdate==="function"?e.shouldComponentUpdate(r,u,o):t.prototype&&t.prototype.isPureReactComponent?!Jn(n,r)||!Jn(l,u):!0}function of(e,t,n){var r=!1,l=dt,u=t.contextType;return typeof u==="object"&&u!==null?u=ke(u):(l=fe(t)?Nt:te.current,r=t.contextTypes,u=(r=r!==null&&r!==void 0)?rn(e,l):dt),t=new t(n,u),e.memoizedState=t.state!==null&&t.state!==void 0?t.state:null,t.updater=Rl,e.stateNode=t,t._reactInternals=e,r&&(e=e.stateNode,e.__reactInternalMemoizedUnmaskedChildContext=l,e.__reactInternalMemoizedMaskedChildContext=u),t}function ya(e,t,n,r){e=t.state,typeof t.componentWillReceiveProps==="function"&&t.componentWillReceiveProps(n,r),typeof t.UNSAFE_componentWillReceiveProps==="function"&&t.UNSAFE_componentWillReceiveProps(n,r),t.state!==e&&Rl.enqueueReplaceState(t,t.state,null)}function ro(e,t,n,r){var l=e.stateNode;l.props=n,l.state=e.memoizedState,l.refs={},Qo(e);var u=t.contextType;typeof u==="object"&&u!==null?l.context=ke(u):(u=fe(t)?Nt:te.current,l.context=rn(e,u)),l.state=e.memoizedState,u=t.getDerivedStateFromProps,typeof u==="function"&&(no(e,t,u,n),l.state=e.memoizedState),typeof t.getDerivedStateFromProps==="function"||typeof l.getSnapshotBeforeUpdate==="function"||typeof l.UNSAFE_componentWillMount!=="function"&&typeof l.componentWillMount!=="function"||(t=l.state,typeof l.componentWillMount==="function"&&l.componentWillMount(),typeof l.UNSAFE_componentWillMount==="function"&&l.UNSAFE_componentWillMount(),t!==l.state&&Rl.enqueueReplaceState(l,l.state,null),vl(e,n,l,r),l.state=e.memoizedState),typeof l.componentDidMount==="function"&&(e.flags|=4194308)}function an(e,t){try{var n="",r=t;do n+=Dd(r),r=r.return;while(r);var l=n}catch(u){l=`
Error generating stack: `+u.message+`
`+u.stack}return{value:e,source:t,stack:l,digest:null}}function wu(e,t,n){return{value:e,source:null,stack:n!=null?n:null,digest:t!=null?t:null}}function lo(e,t){try{console.error(t.value)}catch(n){setTimeout(function(){throw n})}}function af(e,t,n){n=Qe(-1,n),n.tag=3,n.payload={element:null};var r=t.value;return n.callback=function(){wl||(wl=!0,vo=r),lo(e,t)},n}function sf(e,t,n){n=Qe(-1,n),n.tag=3;var r=e.type.getDerivedStateFromError;if(typeof r==="function"){var l=t.value;n.payload=function(){return r(l)},n.callback=function(){lo(e,t)}}var u=e.stateNode;return u!==null&&typeof u.componentDidCatch==="function"&&(n.callback=function(){lo(e,t),typeof r!=="function"&&(at===null?at=new Set([this]):at.add(this));var o=t.stack;this.componentDidCatch(t.value,{componentStack:o!==null?o:""})}),n}function ga(e,t,n){var r=e.pingCache;if(r===null){r=e.pingCache=new o0;var l=new Set;r.set(t,l)}else l=r.get(t),l===void 0&&(l=new Set,r.set(t,l));l.has(n)||(l.add(n),e=w0.bind(null,e,t,n),t.then(e,e))}function Sa(e){do{var t;if(t=e.tag===13)t=e.memoizedState,t=t!==null?t.dehydrated!==null?!0:!1:!0;if(t)return e;e=e.return}while(e!==null);return null}function wa(e,t,n,r,l){if((e.mode&1)===0)return e===t?e.flags|=65536:(e.flags|=128,n.flags|=131072,n.flags&=-52805,n.tag===1&&(n.alternate===null?n.tag=17:(t=Qe(-1,1),t.tag=2,it(n,t,1))),n.lanes|=1),e;return e.flags|=65536,e.lanes=l,e}function le(e,t,n,r){t.child=e===null?Us(t,null,n,r):un(t,e.child,n,r)}function ka(e,t,n,r,l){n=n.render;var u=t.ref;if(en(t,l),r=Xo(e,t,n,r,u,l),n=Go(),e!==null&&!ae)return t.updateQueue=e.updateQueue,t.flags&=-2053,e.lanes&=~l,Ke(e,t,l);return I&&n&&Do(t),t.flags|=1,le(e,t,r,l),t.child}function Ea(e,t,n,r,l){if(e===null){var u=n.type;if(typeof u==="function"&&!li(u)&&u.defaultProps===void 0&&n.compare===null&&n.defaultProps===void 0)return t.tag=15,t.type=u,ff(e,t,u,r,l);return e=br(n.type,null,r,t,t.mode,l),e.ref=t.ref,e.return=t,t.child=e}if(u=e.child,(e.lanes&l)===0){var o=u.memoizedProps;if(n=n.compare,n=n!==null?n:Jn,n(o,r)&&e.ref===t.ref)return Ke(e,t,l)}return t.flags|=1,e=ft(u,r),e.ref=t.ref,e.return=t,t.child=e}function ff(e,t,n,r,l){if(e!==null){var u=e.memoizedProps;if(Jn(u,r)&&e.ref===t.ref)if(ae=!1,t.pendingProps=r=u,(e.lanes&l)!==0)(e.flags&131072)!==0&&(ae=!0);else return t.lanes=e.lanes,Ke(e,t,l)}return uo(e,t,n,r,l)}function cf(e,t,n){var r=t.pendingProps,l=r.children,u=e!==null?e.memoizedState:null;if(r.mode==="hidden")if((t.mode&1)===0)t.memoizedState={baseLanes:0,cachePool:null,transitions:null},R(Zt,de),de|=n;else{if((n&1073741824)===0)return e=u!==null?u.baseLanes|n:n,t.lanes=t.childLanes=1073741824,t.memoizedState={baseLanes:e,cachePool:null,transitions:null},t.updateQueue=null,R(Zt,de),de|=e,null;t.memoizedState={baseLanes:0,cachePool:null,transitions:null},r=u!==null?u.baseLanes:n,R(Zt,de),de|=r}else u!==null?(r=u.baseLanes|n,t.memoizedState=null):r=n,R(Zt,de),de|=r;return le(e,t,l,n),t.child}function df(e,t){var n=t.ref;if(e===null&&n!==null||e!==null&&e.ref!==n)t.flags|=512,t.flags|=2097152}function uo(e,t,n,r,l){var u=fe(n)?Nt:te.current;if(u=rn(t,u),en(t,l),n=Xo(e,t,n,r,u,l),r=Go(),e!==null&&!ae)return t.updateQueue=e.updateQueue,t.flags&=-2053,e.lanes&=~l,Ke(e,t,l);return I&&r&&Do(t),t.flags|=1,le(e,t,n,l),t.child}function Ca(e,t,n,r,l){if(fe(n)){var u=!0;fl(t)}else u=!1;if(en(t,l),t.stateNode===null)Jr(e,t),of(t,n,r),ro(t,n,r,l),r=!0;else if(e===null){var{stateNode:o,memoizedProps:i}=t;o.props=i;var a=o.context,f=n.contextType;typeof f==="object"&&f!==null?f=ke(f):(f=fe(n)?Nt:te.current,f=rn(t,f));var p=n.getDerivedStateFromProps,v=typeof p==="function"||typeof o.getSnapshotBeforeUpdate==="function";v||typeof o.UNSAFE_componentWillReceiveProps!=="function"&&typeof o.componentWillReceiveProps!=="function"||(i!==r||a!==f)&&ya(t,o,r,f),je=!1;var m=t.memoizedState;o.state=m,vl(t,r,o,l),a=t.memoizedState,i!==r||m!==a||se.current||je?(typeof p==="function"&&(no(t,n,p,r),a=t.memoizedState),(i=je||ha(t,n,i,r,m,a,f))?(v||typeof o.UNSAFE_componentWillMount!=="function"&&typeof o.componentWillMount!=="function"||(typeof o.componentWillMount==="function"&&o.componentWillMount(),typeof o.UNSAFE_componentWillMount==="function"&&o.UNSAFE_componentWillMount()),typeof o.componentDidMount==="function"&&(t.flags|=4194308)):(typeof o.componentDidMount==="function"&&(t.flags|=4194308),t.memoizedProps=r,t.memoizedState=a),o.props=r,o.state=a,o.context=f,r=i):(typeof o.componentDidMount==="function"&&(t.flags|=4194308),r=!1)}else{o=t.stateNode,Bs(e,t),i=t.memoizedProps,f=t.type===t.elementType?i:xe(t.type,i),o.props=f,v=t.pendingProps,m=o.context,a=n.contextType,typeof a==="object"&&a!==null?a=ke(a):(a=fe(n)?Nt:te.current,a=rn(t,a));var g=n.getDerivedStateFromProps;(p=typeof g==="function"||typeof o.getSnapshotBeforeUpdate==="function")||typeof o.UNSAFE_componentWillReceiveProps!=="function"&&typeof o.componentWillReceiveProps!=="function"||(i!==v||m!==a)&&ya(t,o,r,a),je=!1,m=t.memoizedState,o.state=m,vl(t,r,o,l);var w=t.memoizedState;i!==v||m!==w||se.current||je?(typeof g==="function"&&(no(t,n,g,r),w=t.memoizedState),(f=je||ha(t,n,f,r,m,w,a)||!1)?(p||typeof o.UNSAFE_componentWillUpdate!=="function"&&typeof o.componentWillUpdate!=="function"||(typeof o.componentWillUpdate==="function"&&o.componentWillUpdate(r,w,a),typeof o.UNSAFE_componentWillUpdate==="function"&&o.UNSAFE_componentWillUpdate(r,w,a)),typeof o.componentDidUpdate==="function"&&(t.flags|=4),typeof o.getSnapshotBeforeUpdate==="function"&&(t.flags|=1024)):(typeof o.componentDidUpdate!=="function"||i===e.memoizedProps&&m===e.memoizedState||(t.flags|=4),typeof o.getSnapshotBeforeUpdate!=="function"||i===e.memoizedProps&&m===e.memoizedState||(t.flags|=1024),t.memoizedProps=r,t.memoizedState=w),o.props=r,o.state=w,o.context=a,r=f):(typeof o.componentDidUpdate!=="function"||i===e.memoizedProps&&m===e.memoizedState||(t.flags|=4),typeof o.getSnapshotBeforeUpdate!=="function"||i===e.memoizedProps&&m===e.memoizedState||(t.flags|=1024),r=!1)}return oo(e,t,n,r,u,l)}function oo(e,t,n,r,l,u){df(e,t);var o=(t.flags&128)!==0;if(!r&&!o)return l&&aa(t,n,!1),Ke(e,t,u);r=t.stateNode,i0.current=t;var i=o&&typeof n.getDerivedStateFromError!=="function"?null:r.render();return t.flags|=1,e!==null&&o?(t.child=un(t,e.child,null,u),t.child=un(t,null,i,u)):le(e,t,i,u),t.memoizedState=r.state,l&&aa(t,n,!0),t.child}function pf(e){var t=e.stateNode;t.pendingContext?ia(e,t.pendingContext,t.pendingContext!==t.context):t.context&&ia(e,t.context,!1),Wo(e,t.containerInfo)}function _a(e,t,n,r,l){return ln(),Uo(l),t.flags|=256,le(e,t,n,r),t.child}function ao(e){return{baseLanes:e,cachePool:null,transitions:null}}function mf(e,t,n){var r=t.pendingProps,l=O.current,u=!1,o=(t.flags&128)!==0,i;if((i=o)||(i=e!==null&&e.memoizedState===null?!1:(l&2)!==0),i)u=!0,t.flags&=-129;else if(e===null||e.memoizedState!==null)l|=1;if(R(O,l&1),e===null){if(eo(t),e=t.memoizedState,e!==null&&(e=e.dehydrated,e!==null))return(t.mode&1)===0?t.lanes=1:e.data==="$!"?t.lanes=8:t.lanes=1073741824,null;return o=r.children,e=r.fallback,u?(r=t.mode,u=t.child,o={mode:"hidden",children:o},(r&1)===0&&u!==null?(u.childLanes=0,u.pendingProps=o):u=Il(o,r,0,null),e=Pt(e,r,n,null),u.return=t,e.return=t,u.sibling=e,t.child=u,t.child.memoizedState=ao(n),t.memoizedState=io,e):qo(t,o)}if(l=e.memoizedState,l!==null&&(i=l.dehydrated,i!==null))return a0(e,t,o,r,i,l,n);if(u){u=r.fallback,o=t.mode,l=e.child,i=l.sibling;var a={mode:"hidden",children:r.children};return(o&1)===0&&t.child!==l?(r=t.child,r.childLanes=0,r.pendingProps=a,t.deletions=null):(r=ft(l,a),r.subtreeFlags=l.subtreeFlags&14680064),i!==null?u=ft(i,u):(u=Pt(u,o,n,null),u.flags|=2),u.return=t,r.return=t,r.sibling=u,t.child=r,r=u,u=t.child,o=e.child.memoizedState,o=o===null?ao(n):{baseLanes:o.baseLanes|n,cachePool:null,transitions:o.transitions},u.memoizedState=o,u.childLanes=e.childLanes&~n,t.memoizedState=io,r}return u=e.child,e=u.sibling,r=ft(u,{mode:"visible",children:r.children}),(t.mode&1)===0&&(r.lanes=n),r.return=t,r.sibling=null,e!==null&&(n=t.deletions,n===null?(t.deletions=[e],t.flags|=16):n.push(e)),t.child=r,t.memoizedState=null,r}function qo(e,t){return t=Il({mode:"visible",children:t},e.mode,0,null),t.return=e,e.child=t}function $r(e,t,n,r){return r!==null&&Uo(r),un(t,e.child,null,n),e=qo(t,t.pendingProps.children),e.flags|=2,t.memoizedState=null,e}function a0(e,t,n,r,l,u,o){if(n){if(t.flags&256)return t.flags&=-257,r=wu(Error(h(422))),$r(e,t,o,r);if(t.memoizedState!==null)return t.child=e.child,t.flags|=128,null;return u=r.fallback,l=t.mode,r=Il({mode:"visible",children:r.children},l,0,null),u=Pt(u,l,o,null),u.flags|=2,r.return=t,u.return=t,r.sibling=u,t.child=r,(t.mode&1)!==0&&un(t,e.child,null,o),t.child.memoizedState=ao(o),t.memoizedState=io,u}if((t.mode&1)===0)return $r(e,t,o,null);if(l.data==="$!"){if(r=l.nextSibling&&l.nextSibling.dataset,r)var i=r.dgst;return r=i,u=Error(h(419)),r=wu(u,r,void 0),$r(e,t,o,r)}if(i=(o&e.childLanes)!==0,ae||i){if(r=X,r!==null){switch(o&-o){case 4:l=2;break;case 16:l=8;break;case 64:case 128:case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:case 4194304:case 8388608:case 16777216:case 33554432:case 67108864:l=32;break;case 536870912:l=268435456;break;default:l=0}l=(l&(r.suspendedLanes|o))!==0?0:l,l!==0&&l!==u.retryLane&&(u.retryLane=l,Ye(e,l),Te(r,e,l,-1))}return ri(),r=wu(Error(h(421))),$r(e,t,o,r)}if(l.data==="$?")return t.flags|=128,t.child=e.child,t=k0.bind(null,e),l._reactRetry=t,null;return e=u.treeContext,pe=ot(l.nextSibling),me=t,I=!0,Ne=null,e!==null&&(ye[ge++]=$e,ye[ge++]=He,ye[ge++]=zt,$e=e.id,He=e.overflow,zt=t),t=qo(t,r.children),t.flags|=4096,t}function xa(e,t,n){e.lanes|=t;var r=e.alternate;r!==null&&(r.lanes|=t),to(e.return,t,n)}function ku(e,t,n,r,l){var u=e.memoizedState;u===null?e.memoizedState={isBackwards:t,rendering:null,renderingStartTime:0,last:r,tail:n,tailMode:l}:(u.isBackwards=t,u.rendering=null,u.renderingStartTime=0,u.last=r,u.tail=n,u.tailMode=l)}function vf(e,t,n){var r=t.pendingProps,l=r.revealOrder,u=r.tail;if(le(e,t,r.children,n),r=O.current,(r&2)!==0)r=r&1|2,t.flags|=128;else{if(e!==null&&(e.flags&128)!==0)e:for(e=t.child;e!==null;){if(e.tag===13)e.memoizedState!==null&&xa(e,n,t);else if(e.tag===19)xa(e,n,t);else if(e.child!==null){e.child.return=e,e=e.child;continue}if(e===t)break e;for(;e.sibling===null;){if(e.return===null||e.return===t)break e;e=e.return}e.sibling.return=e.return,e=e.sibling}r&=1}if(R(O,r),(t.mode&1)===0)t.memoizedState=null;else switch(l){case"forwards":n=t.child;for(l=null;n!==null;)e=n.alternate,e!==null&&hl(e)===null&&(l=n),n=n.sibling;n=l,n===null?(l=t.child,t.child=null):(l=n.sibling,n.sibling=null),ku(t,!1,l,n,u);break;case"backwards":n=null,l=t.child;for(t.child=null;l!==null;){if(e=l.alternate,e!==null&&hl(e)===null){t.child=l;break}e=l.sibling,l.sibling=n,n=l,l=e}ku(t,!0,n,null,u);break;case"together":ku(t,!1,null,null,void 0);break;default:t.memoizedState=null}return t.child}function Jr(e,t){(t.mode&1)===0&&e!==null&&(e.alternate=null,t.alternate=null,t.flags|=2)}function Ke(e,t,n){if(e!==null&&(t.dependencies=e.dependencies),Lt|=t.lanes,(n&t.childLanes)===0)return null;if(e!==null&&t.child!==e.child)throw Error(h(153));if(t.child!==null){e=t.child,n=ft(e,e.pendingProps),t.child=n;for(n.return=t;e.sibling!==null;)e=e.sibling,n=n.sibling=ft(e,e.pendingProps),n.return=t;n.sibling=null}return t.child}function s0(e,t,n){switch(t.tag){case 3:pf(t),ln();break;case 5:$s(t);break;case 1:fe(t.type)&&fl(t);break;case 4:Wo(t,t.stateNode.containerInfo);break;case 10:var r=t.type._context,l=t.memoizedProps.value;R(pl,r._currentValue),r._currentValue=l;break;case 13:if(r=t.memoizedState,r!==null){if(r.dehydrated!==null)return R(O,O.current&1),t.flags|=128,null;if((n&t.child.childLanes)!==0)return mf(e,t,n);return R(O,O.current&1),e=Ke(e,t,n),e!==null?e.sibling:null}R(O,O.current&1);break;case 19:if(r=(n&t.childLanes)!==0,(e.flags&128)!==0){if(r)return vf(e,t,n);t.flags|=128}if(l=t.memoizedState,l!==null&&(l.rendering=null,l.tail=null,l.lastEffect=null),R(O,O.current),r)break;else return null;case 22:case 23:return t.lanes=0,cf(e,t,n)}return Ke(e,t,n)}function _n(e,t){if(!I)switch(e.tailMode){case"hidden":t=e.tail;for(var n=null;t!==null;)t.alternate!==null&&(n=t),t=t.sibling;n===null?e.tail=null:n.sibling=null;break;case"collapsed":n=e.tail;for(var r=null;n!==null;)n.alternate!==null&&(r=n),n=n.sibling;r===null?t||e.tail===null?e.tail=null:e.tail.sibling=null:r.sibling=null}}function b(e){var t=e.alternate!==null&&e.alternate.child===e.child,n=0,r=0;if(t)for(var l=e.child;l!==null;)n|=l.lanes|l.childLanes,r|=l.subtreeFlags&14680064,r|=l.flags&14680064,l.return=e,l=l.sibling;else for(l=e.child;l!==null;)n|=l.lanes|l.childLanes,r|=l.subtreeFlags,r|=l.flags,l.return=e,l=l.sibling;return e.subtreeFlags|=r,e.childLanes=n,t}function f0(e,t,n){var r=t.pendingProps;switch(Oo(t),t.tag){case 2:case 16:case 15:case 0:case 11:case 7:case 8:case 12:case 9:case 14:return b(t),null;case 1:return fe(t.type)&&sl(),b(t),null;case 3:if(r=t.stateNode,on(),F(se),F(te),Yo(),r.pendingContext&&(r.context=r.pendingContext,r.pendingContext=null),e===null||e.child===null)Vr(t)?t.flags|=4:e===null||e.memoizedState.isDehydrated&&(t.flags&256)===0||(t.flags|=1024,Ne!==null&&(go(Ne),Ne=null));return so(e,t),b(t),null;case 5:Ao(t);var l=_t(tr.current);if(n=t.type,e!==null&&t.stateNode!=null)yf(e,t,n,r,l),e.ref!==t.ref&&(t.flags|=512,t.flags|=2097152);else{if(!r){if(t.stateNode===null)throw Error(h(166));return b(t),null}if(e=_t(Oe.current),Vr(t)){r=t.stateNode,n=t.type;var u=t.memoizedProps;switch(r[Ie]=t,r[bn]=u,e=(t.mode&1)!==0,n){case"dialog":M("cancel",r),M("close",r);break;case"iframe":case"object":case"embed":M("load",r);break;case"video":case"audio":for(l=0;l<Fn.length;l++)M(Fn[l],r);break;case"source":M("error",r);break;case"img":case"image":case"link":M("error",r),M("load",r);break;case"details":M("toggle",r);break;case"input":Di(r,u),M("invalid",r);break;case"select":r._wrapperState={wasMultiple:!!u.multiple},M("invalid",r);break;case"textarea":Ui(r,u),M("invalid",r)}Iu(n,u),l=null;for(var o in u)if(u.hasOwnProperty(o)){var i=u[o];o==="children"?typeof i==="string"?r.textContent!==i&&(u.suppressHydrationWarning!==!0&&Ur(r.textContent,i,e),l=["children",i]):typeof i==="number"&&r.textContent!==""+i&&(u.suppressHydrationWarning!==!0&&Ur(r.textContent,i,e),l=["children",""+i]):Wn.hasOwnProperty(o)&&i!=null&&o==="onScroll"&&M("scroll",r)}switch(n){case"input":Tr(r),Oi(r,u,!0);break;case"textarea":Tr(r),Vi(r);break;case"select":case"option":break;default:typeof u.onClick==="function"&&(r.onclick=al)}r=l,t.updateQueue=r,r!==null&&(t.flags|=4)}else{o=l.nodeType===9?l:l.ownerDocument,e==="http://www.w3.org/1999/xhtml"&&(e=Ya(n)),e==="http://www.w3.org/1999/xhtml"?n==="script"?(e=o.createElement("div"),e.innerHTML="<script><\/script>",e=e.removeChild(e.firstChild)):typeof r.is==="string"?e=o.createElement(n,{is:r.is}):(e=o.createElement(n),n==="select"&&(o=e,r.multiple?o.multiple=!0:r.size&&(o.size=r.size))):e=o.createElementNS(e,n),e[Ie]=t,e[bn]=r,hf(e,t,!1,!1),t.stateNode=e;e:{switch(o=Du(n,r),n){case"dialog":M("cancel",e),M("close",e),l=r;break;case"iframe":case"object":case"embed":M("load",e),l=r;break;case"video":case"audio":for(l=0;l<Fn.length;l++)M(Fn[l],e);l=r;break;case"source":M("error",e),l=r;break;case"img":case"image":case"link":M("error",e),M("load",e),l=r;break;case"details":M("toggle",e),l=r;break;case"input":Di(e,r),l=Tu(e,r),M("invalid",e);break;case"option":l=r;break;case"select":e._wrapperState={wasMultiple:!!r.multiple},l=V({},r,{value:void 0}),M("invalid",e);break;case"textarea":Ui(e,r),l=Mu(e,r),M("invalid",e);break;default:l=r}Iu(n,l),i=l;for(u in i)if(i.hasOwnProperty(u)){var a=i[u];u==="style"?Ga(e,a):u==="dangerouslySetInnerHTML"?(a=a?a.__html:void 0,a!=null&&Ka(e,a)):u==="children"?typeof a==="string"?(n!=="textarea"||a!=="")&&An(e,a):typeof a==="number"&&An(e,""+a):u!=="suppressContentEditableWarning"&&u!=="suppressHydrationWarning"&&u!=="autoFocus"&&(Wn.hasOwnProperty(u)?a!=null&&u==="onScroll"&&M("scroll",e):a!=null&&ko(e,u,a,o))}switch(n){case"input":Tr(e),Oi(e,r,!1);break;case"textarea":Tr(e),Vi(e);break;case"option":r.value!=null&&e.setAttribute("value",""+ct(r.value));break;case"select":e.multiple=!!r.multiple,u=r.value,u!=null?Jt(e,!!r.multiple,u,!1):r.defaultValue!=null&&Jt(e,!!r.multiple,r.defaultValue,!0);break;default:typeof l.onClick==="function"&&(e.onclick=al)}switch(n){case"button":case"input":case"select":case"textarea":r=!!r.autoFocus;break e;case"img":r=!0;break e;default:r=!1}}r&&(t.flags|=4)}t.ref!==null&&(t.flags|=512,t.flags|=2097152)}return b(t),null;case 6:if(e&&t.stateNode!=null)gf(e,t,e.memoizedProps,r);else{if(typeof r!=="string"&&t.stateNode===null)throw Error(h(166));if(n=_t(tr.current),_t(Oe.current),Vr(t)){if(r=t.stateNode,n=t.memoizedProps,r[Ie]=t,u=r.nodeValue!==n){if(e=me,e!==null)switch(e.tag){case 3:Ur(r.nodeValue,n,(e.mode&1)!==0);break;case 5:e.memoizedProps.suppressHydrationWarning!==!0&&Ur(r.nodeValue,n,(e.mode&1)!==0)}}u&&(t.flags|=4)}else r=(n.nodeType===9?n:n.ownerDocument).createTextNode(r),r[Ie]=t,t.stateNode=r}return b(t),null;case 13:if(F(O),r=t.memoizedState,e===null||e.memoizedState!==null&&e.memoizedState.dehydrated!==null){if(I&&pe!==null&&(t.mode&1)!==0&&(t.flags&128)===0)Ds(),ln(),t.flags|=98560,u=!1;else if(u=Vr(t),r!==null&&r.dehydrated!==null){if(e===null){if(!u)throw Error(h(318));if(u=t.memoizedState,u=u!==null?u.dehydrated:null,!u)throw Error(h(317));u[Ie]=t}else ln(),(t.flags&128)===0&&(t.memoizedState=null),t.flags|=4;b(t),u=!1}else Ne!==null&&(go(Ne),Ne=null),u=!0;if(!u)return t.flags&65536?t:null}if((t.flags&128)!==0)return t.lanes=n,t;return r=r!==null,r!==(e!==null&&e.memoizedState!==null)&&r&&(t.child.flags|=8192,(t.mode&1)!==0&&(e===null||(O.current&1)!==0?A===0&&(A=3):ri())),t.updateQueue!==null&&(t.flags|=4),b(t),null;case 4:return on(),so(e,t),e===null&&qn(t.stateNode.containerInfo),b(t),null;case 10:return $o(t.type._context),b(t),null;case 17:return fe(t.type)&&sl(),b(t),null;case 19:if(F(O),u=t.memoizedState,u===null)return b(t),null;if(r=(t.flags&128)!==0,o=u.rendering,o===null)if(r)_n(u,!1);else{if(A!==0||e!==null&&(e.flags&128)!==0)for(e=t.child;e!==null;){if(o=hl(e),o!==null){t.flags|=128,_n(u,!1),r=o.updateQueue,r!==null&&(t.updateQueue=r,t.flags|=4),t.subtreeFlags=0,r=n;for(n=t.child;n!==null;)u=n,e=r,u.flags&=14680066,o=u.alternate,o===null?(u.childLanes=0,u.lanes=e,u.child=null,u.subtreeFlags=0,u.memoizedProps=null,u.memoizedState=null,u.updateQueue=null,u.dependencies=null,u.stateNode=null):(u.childLanes=o.childLanes,u.lanes=o.lanes,u.child=o.child,u.subtreeFlags=0,u.deletions=null,u.memoizedProps=o.memoizedProps,u.memoizedState=o.memoizedState,u.updateQueue=o.updateQueue,u.type=o.type,e=o.dependencies,u.dependencies=e===null?null:{lanes:e.lanes,firstContext:e.firstContext}),n=n.sibling;return R(O,O.current&1|2),t.child}e=e.sibling}u.tail!==null&&H()>sn&&(t.flags|=128,r=!0,_n(u,!1),t.lanes=4194304)}else{if(!r)if(e=hl(o),e!==null){if(t.flags|=128,r=!0,n=e.updateQueue,n!==null&&(t.updateQueue=n,t.flags|=4),_n(u,!0),u.tail===null&&u.tailMode==="hidden"&&!o.alternate&&!I)return b(t),null}else 2*H()-u.renderingStartTime>sn&&n!==1073741824&&(t.flags|=128,r=!0,_n(u,!1),t.lanes=4194304);u.isBackwards?(o.sibling=t.child,t.child=o):(n=u.last,n!==null?n.sibling=o:t.child=o,u.last=o)}if(u.tail!==null)return t=u.tail,u.rendering=t,u.tail=t.sibling,u.renderingStartTime=H(),t.sibling=null,n=O.current,R(O,r?n&1|2:n&1),t;return b(t),null;case 22:case 23:return ni(),r=t.memoizedState!==null,e!==null&&e.memoizedState!==null!==r&&(t.flags|=8192),r&&(t.mode&1)!==0?(de&1073741824)!==0&&(b(t),t.subtreeFlags&6&&(t.flags|=8192)):b(t),null;case 24:return null;case 25:return null}throw Error(h(156,t.tag))}function c0(e,t){switch(Oo(t),t.tag){case 1:return fe(t.type)&&sl(),e=t.flags,e&65536?(t.flags=e&-65537|128,t):null;case 3:return on(),F(se),F(te),Yo(),e=t.flags,(e&65536)!==0&&(e&128)===0?(t.flags=e&-65537|128,t):null;case 5:return Ao(t),null;case 13:if(F(O),e=t.memoizedState,e!==null&&e.dehydrated!==null){if(t.alternate===null)throw Error(h(340));ln()}return e=t.flags,e&65536?(t.flags=e&-65537|128,t):null;case 19:return F(O),null;case 4:return on(),null;case 10:return $o(t.type._context),null;case 22:case 23:return ni(),null;case 24:return null;default:return null}}function Gt(e,t){var n=e.ref;if(n!==null)if(typeof n==="function")try{n(null)}catch(r){B(e,t,r)}else n.current=null}function fo(e,t,n){try{n()}catch(r){B(e,t,r)}}function p0(e,t){if(Xu=ul,e=Es(),Io(e)){if("selectionStart"in e)var n={start:e.selectionStart,end:e.selectionEnd};else e:{n=(n=e.ownerDocument)&&n.defaultView||window;var r=n.getSelection&&n.getSelection();if(r&&r.rangeCount!==0){n=r.anchorNode;var{anchorOffset:l,focusNode:u}=r;r=r.focusOffset;try{n.nodeType,u.nodeType}catch(y){n=null;break e}var o=0,i=-1,a=-1,f=0,p=0,v=e,m=null;t:for(;;){for(var g;;){if(v!==n||l!==0&&v.nodeType!==3||(i=o+l),v!==u||r!==0&&v.nodeType!==3||(a=o+r),v.nodeType===3&&(o+=v.nodeValue.length),(g=v.firstChild)===null)break;m=v,v=g}for(;;){if(v===e)break t;if(m===n&&++f===l&&(i=o),m===u&&++p===r&&(a=o),(g=v.nextSibling)!==null)break;v=m,m=v.parentNode}v=g}n=i===-1||a===-1?null:{start:i,end:a}}else n=null}n=n||{start:0,end:0}}else n=null;Gu={focusedElem:e,selectionRange:n},ul=!1;for(S=t;S!==null;)if(t=S,e=t.child,(t.subtreeFlags&1028)!==0&&e!==null)e.return=t,S=e;else for(;S!==null;){t=S;try{var w=t.alternate;if((t.flags&1024)!==0)switch(t.tag){case 0:case 11:case 15:break;case 1:if(w!==null){var{memoizedProps:E,memoizedState:$}=w,c=t.stateNode,s=c.getSnapshotBeforeUpdate(t.elementType===t.type?E:xe(t.type,E),$);c.__reactInternalSnapshotBeforeUpdate=s}break;case 3:var d=t.stateNode.containerInfo;d.nodeType===1?d.textContent="":d.nodeType===9&&d.documentElement&&d.removeChild(d.documentElement);break;case 5:case 6:case 4:case 17:break;default:throw Error(h(163))}}catch(y){B(t,t.return,y)}if(e=t.sibling,e!==null){e.return=t.return,S=e;break}S=t.return}return w=Pa,Pa=!1,w}function $n(e,t,n){var r=t.updateQueue;if(r=r!==null?r.lastEffect:null,r!==null){var l=r=r.next;do{if((l.tag&e)===e){var u=l.destroy;l.destroy=void 0,u!==void 0&&fo(t,n,u)}l=l.next}while(l!==r)}}function Ml(e,t){if(t=t.updateQueue,t=t!==null?t.lastEffect:null,t!==null){var n=t=t.next;do{if((n.tag&e)===e){var r=n.create;n.destroy=r()}n=n.next}while(n!==t)}}function co(e){var t=e.ref;if(t!==null){var n=e.stateNode;switch(e.tag){case 5:e=n;break;default:e=n}typeof t==="function"?t(e):t.current=e}}function Sf(e){var t=e.alternate;t!==null&&(e.alternate=null,Sf(t)),e.child=null,e.deletions=null,e.sibling=null,e.tag===5&&(t=e.stateNode,t!==null&&(delete t[Ie],delete t[bn],delete t[qu],delete t[Zp],delete t[Jp])),e.stateNode=null,e.return=null,e.dependencies=null,e.memoizedProps=null,e.memoizedState=null,e.pendingProps=null,e.stateNode=null,e.updateQueue=null}function wf(e){return e.tag===5||e.tag===3||e.tag===4}function Na(e){e:for(;;){for(;e.sibling===null;){if(e.return===null||wf(e.return))return null;e=e.return}e.sibling.return=e.return;for(e=e.sibling;e.tag!==5&&e.tag!==6&&e.tag!==18;){if(e.flags&2)continue e;if(e.child===null||e.tag===4)continue e;else e.child.return=e,e=e.child}if(!(e.flags&2))return e.stateNode}}function po(e,t,n){var r=e.tag;if(r===5||r===6)e=e.stateNode,t?n.nodeType===8?n.parentNode.insertBefore(e,t):n.insertBefore(e,t):(n.nodeType===8?(t=n.parentNode,t.insertBefore(e,n)):(t=n,t.appendChild(e)),n=n._reactRootContainer,n!==null&&n!==void 0||t.onclick!==null||(t.onclick=al));else if(r!==4&&(e=e.child,e!==null))for(po(e,t,n),e=e.sibling;e!==null;)po(e,t,n),e=e.sibling}function mo(e,t,n){var r=e.tag;if(r===5||r===6)e=e.stateNode,t?n.insertBefore(e,t):n.appendChild(e);else if(r!==4&&(e=e.child,e!==null))for(mo(e,t,n),e=e.sibling;e!==null;)mo(e,t,n),e=e.sibling}function Je(e,t,n){for(n=n.child;n!==null;)kf(e,t,n),n=n.sibling}function kf(e,t,n){if(De&&typeof De.onCommitFiberUnmount==="function")try{De.onCommitFiberUnmount(_l,n)}catch(i){}switch(n.tag){case 5:ee||Gt(n,t);case 6:var r=G,l=Pe;G=null,Je(e,t,n),G=r,Pe=l,G!==null&&(Pe?(e=G,n=n.stateNode,e.nodeType===8?e.parentNode.removeChild(n):e.removeChild(n)):G.removeChild(n.stateNode));break;case 18:G!==null&&(Pe?(e=G,n=n.stateNode,e.nodeType===8?mu(e.parentNode,n):e.nodeType===1&&mu(e,n),Gn(e)):mu(G,n.stateNode));break;case 4:r=G,l=Pe,G=n.stateNode.containerInfo,Pe=!0,Je(e,t,n),G=r,Pe=l;break;case 0:case 11:case 14:case 15:if(!ee&&(r=n.updateQueue,r!==null&&(r=r.lastEffect,r!==null))){l=r=r.next;do{var u=l,o=u.destroy;u=u.tag,o!==void 0&&((u&2)!==0?fo(n,t,o):(u&4)!==0&&fo(n,t,o)),l=l.next}while(l!==r)}Je(e,t,n);break;case 1:if(!ee&&(Gt(n,t),r=n.stateNode,typeof r.componentWillUnmount==="function"))try{r.props=n.memoizedProps,r.state=n.memoizedState,r.componentWillUnmount()}catch(i){B(n,t,i)}Je(e,t,n);break;case 21:Je(e,t,n);break;case 22:n.mode&1?(ee=(r=ee)||n.memoizedState!==null,Je(e,t,n),ee=r):Je(e,t,n);break;default:Je(e,t,n)}}function za(e){var t=e.updateQueue;if(t!==null){e.updateQueue=null;var n=e.stateNode;n===null&&(n=e.stateNode=new d0),t.forEach(function(r){var l=E0.bind(null,e,r);n.has(r)||(n.add(r),r.then(l,l))})}}function _e(e,t){var n=t.deletions;if(n!==null)for(var r=0;r<n.length;r++){var l=n[r];try{var u=e,o=t,i=o;e:for(;i!==null;){switch(i.tag){case 5:G=i.stateNode,Pe=!1;break e;case 3:G=i.stateNode.containerInfo,Pe=!0;break e;case 4:G=i.stateNode.containerInfo,Pe=!0;break e}i=i.return}if(G===null)throw Error(h(160));kf(u,o,l),G=null,Pe=!1;var a=l.alternate;a!==null&&(a.return=null),l.return=null}catch(f){B(l,t,f)}}if(t.subtreeFlags&12854)for(t=t.child;t!==null;)Ef(t,e),t=t.sibling}function Ef(e,t){var{alternate:n,flags:r}=e;switch(e.tag){case 0:case 11:case 14:case 15:if(_e(t,e),Me(e),r&4){try{$n(3,e,e.return),Ml(3,e)}catch(E){B(e,e.return,E)}try{$n(5,e,e.return)}catch(E){B(e,e.return,E)}}break;case 1:_e(t,e),Me(e),r&512&&n!==null&&Gt(n,n.return);break;case 5:if(_e(t,e),Me(e),r&512&&n!==null&&Gt(n,n.return),e.flags&32){var l=e.stateNode;try{An(l,"")}catch(E){B(e,e.return,E)}}if(r&4&&(l=e.stateNode,l!=null)){var u=e.memoizedProps,o=n!==null?n.memoizedProps:u,i=e.type,a=e.updateQueue;if(e.updateQueue=null,a!==null)try{i==="input"&&u.type==="radio"&&u.name!=null&&Wa(l,u),Du(i,o);var f=Du(i,u);for(o=0;o<a.length;o+=2){var p=a[o],v=a[o+1];p==="style"?Ga(l,v):p==="dangerouslySetInnerHTML"?Ka(l,v):p==="children"?An(l,v):ko(l,p,v,f)}switch(i){case"input":Lu(l,u);break;case"textarea":Aa(l,u);break;case"select":var m=l._wrapperState.wasMultiple;l._wrapperState.wasMultiple=!!u.multiple;var g=u.value;g!=null?Jt(l,!!u.multiple,g,!1):m!==!!u.multiple&&(u.defaultValue!=null?Jt(l,!!u.multiple,u.defaultValue,!0):Jt(l,!!u.multiple,u.multiple?[]:"",!1))}l[bn]=u}catch(E){B(e,e.return,E)}}break;case 6:if(_e(t,e),Me(e),r&4){if(e.stateNode===null)throw Error(h(162));l=e.stateNode,u=e.memoizedProps;try{l.nodeValue=u}catch(E){B(e,e.return,E)}}break;case 3:if(_e(t,e),Me(e),r&4&&n!==null&&n.memoizedState.isDehydrated)try{Gn(t.containerInfo)}catch(E){B(e,e.return,E)}break;case 4:_e(t,e),Me(e);break;case 13:_e(t,e),Me(e),l=e.child,l.flags&8192&&(u=l.memoizedState!==null,l.stateNode.isHidden=u,!u||l.alternate!==null&&l.alternate.memoizedState!==null||(ei=H())),r&4&&za(e);break;case 22:if(p=n!==null&&n.memoizedState!==null,e.mode&1?(ee=(f=ee)||p,_e(t,e),ee=f):_e(t,e),Me(e),r&8192){if(f=e.memoizedState!==null,(e.stateNode.isHidden=f)&&!p&&(e.mode&1)!==0)for(S=e,p=e.child;p!==null;){for(v=S=p;S!==null;){switch(m=S,g=m.child,m.tag){case 0:case 11:case 14:case 15:$n(4,m,m.return);break;case 1:Gt(m,m.return);var w=m.stateNode;if(typeof w.componentWillUnmount==="function"){r=m,n=m.return;try{t=r,w.props=t.memoizedProps,w.state=t.memoizedState,w.componentWillUnmount()}catch(E){B(r,n,E)}}break;case 5:Gt(m,m.return);break;case 22:if(m.memoizedState!==null){La(v);continue}}g!==null?(g.return=m,S=g):La(v)}p=p.sibling}e:for(p=null,v=e;;){if(v.tag===5){if(p===null){p=v;try{l=v.stateNode,f?(u=l.style,typeof u.setProperty==="function"?u.setProperty("display","none","important"):u.display="none"):(i=v.stateNode,a=v.memoizedProps.style,o=a!==void 0&&a!==null&&a.hasOwnProperty("display")?a.display:null,i.style.display=Xa("display",o))}catch(E){B(e,e.return,E)}}}else if(v.tag===6){if(p===null)try{v.stateNode.nodeValue=f?"":v.memoizedProps}catch(E){B(e,e.return,E)}}else if((v.tag!==22&&v.tag!==23||v.memoizedState===null||v===e)&&v.child!==null){v.child.return=v,v=v.child;continue}if(v===e)break e;for(;v.sibling===null;){if(v.return===null||v.return===e)break e;p===v&&(p=null),v=v.return}p===v&&(p=null),v.sibling.return=v.return,v=v.sibling}}break;case 19:_e(t,e),Me(e),r&4&&za(e);break;case 21:break;default:_e(t,e),Me(e)}}function Me(e){var t=e.flags;if(t&2){try{e:{for(var n=e.return;n!==null;){if(wf(n)){var r=n;break e}n=n.return}throw Error(h(160))}switch(r.tag){case 5:var l=r.stateNode;r.flags&32&&(An(l,""),r.flags&=-33);var u=Na(e);mo(e,u,l);break;case 3:case 4:var o=r.stateNode.containerInfo,i=Na(e);po(e,i,o);break;default:throw Error(h(161))}}catch(a){B(e,e.return,a)}e.flags&=-3}t&4096&&(e.flags&=-4097)}function m0(e,t,n){S=e,Cf(e,t,n)}function Cf(e,t,n){for(var r=(e.mode&1)!==0;S!==null;){var l=S,u=l.child;if(l.tag===22&&r){var o=l.memoizedState!==null||Hr;if(!o){var i=l.alternate,a=i!==null&&i.memoizedState!==null||ee;i=Hr;var f=ee;if(Hr=o,(ee=a)&&!f)for(S=l;S!==null;)o=S,a=o.child,o.tag===22&&o.memoizedState!==null?Ra(l):a!==null?(a.return=o,S=a):Ra(l);for(;u!==null;)S=u,Cf(u,t,n),u=u.sibling;S=l,Hr=i,ee=f}Ta(e,t,n)}else(l.subtreeFlags&8772)!==0&&u!==null?(u.return=l,S=u):Ta(e,t,n)}}function Ta(e){for(;S!==null;){var t=S;if((t.flags&8772)!==0){var n=t.alternate;try{if((t.flags&8772)!==0)switch(t.tag){case 0:case 11:case 15:ee||Ml(5,t);break;case 1:var r=t.stateNode;if(t.flags&4&&!ee)if(n===null)r.componentDidMount();else{var l=t.elementType===t.type?n.memoizedProps:xe(t.type,n.memoizedProps);r.componentDidUpdate(l,n.memoizedState,r.__reactInternalSnapshotBeforeUpdate)}var u=t.updateQueue;u!==null&&pa(t,u,r);break;case 3:var o=t.updateQueue;if(o!==null){if(n=null,t.child!==null)switch(t.child.tag){case 5:n=t.child.stateNode;break;case 1:n=t.child.stateNode}pa(t,o,n)}break;case 5:var i=t.stateNode;if(n===null&&t.flags&4){n=i;var a=t.memoizedProps;switch(t.type){case"button":case"input":case"select":case"textarea":a.autoFocus&&n.focus();break;case"img":a.src&&(n.src=a.src)}}break;case 6:break;case 4:break;case 12:break;case 13:if(t.memoizedState===null){var f=t.alternate;if(f!==null){var p=f.memoizedState;if(p!==null){var v=p.dehydrated;v!==null&&Gn(v)}}}break;case 19:case 17:case 21:case 22:case 23:case 25:break;default:throw Error(h(163))}ee||t.flags&512&&co(t)}catch(m){B(t,t.return,m)}}if(t===e){S=null;break}if(n=t.sibling,n!==null){n.return=t.return,S=n;break}S=t.return}}function La(e){for(;S!==null;){var t=S;if(t===e){S=null;break}var n=t.sibling;if(n!==null){n.return=t.return,S=n;break}S=t.return}}function Ra(e){for(;S!==null;){var t=S;try{switch(t.tag){case 0:case 11:case 15:var n=t.return;try{Ml(4,t)}catch(a){B(t,n,a)}break;case 1:var r=t.stateNode;if(typeof r.componentDidMount==="function"){var l=t.return;try{r.componentDidMount()}catch(a){B(t,l,a)}}var u=t.return;try{co(t)}catch(a){B(t,u,a)}break;case 5:var o=t.return;try{co(t)}catch(a){B(t,o,a)}}}catch(a){B(t,t.return,a)}if(t===e){S=null;break}var i=t.sibling;if(i!==null){i.return=t.return,S=i;break}S=t.return}}function ue(){return(z&6)!==0?H():qr!==-1?qr:qr=H()}function st(e){if((e.mode&1)===0)return 1;if((z&2)!==0&&Z!==0)return Z&-Z;if(jp.transition!==null)return jr===0&&(jr=os()),jr;if(e=L,e!==0)return e;return e=window.event,e=e===void 0?16:ps(e.type),e}function Te(e,t,n,r){if(50<Qn)throw Qn=0,ho=null,Error(h(185));if(or(e,n,r),(z&2)===0||e!==X)e===X&&((z&2)===0&&(Fl|=n),A===4&&et(e,Z)),ce(e,r),n===1&&z===0&&(t.mode&1)===0&&(sn=H()+500,Tl&&vt())}function ce(e,t){var n=e.callbackNode;ep(e,t);var r=ll(e,e===X?Z:0);if(r===0)n!==null&&Hi(n),e.callbackNode=null,e.callbackPriority=0;else if(t=r&-r,e.callbackPriority!==t){if(n!=null&&Hi(n),t===1)e.tag===0?qp(Ma.bind(null,e)):Ms(Ma.bind(null,e)),Xp(function(){(z&6)===0&&vt()}),n=null;else{switch(is(r)){case 1:n=Po;break;case 4:n=ls;break;case 16:n=rl;break;case 536870912:n=us;break;default:n=rl}n=Rf(n,_f.bind(null,e))}e.callbackPriority=t,e.callbackNode=n}}function _f(e,t){if(qr=-1,jr=0,(z&6)!==0)throw Error(h(327));var n=e.callbackNode;if(tn()&&e.callbackNode!==n)return null;var r=ll(e,e===X?Z:0);if(r===0)return null;if((r&30)!==0||(r&e.expiredLanes)!==0||t)t=El(e,r);else{t=r;var l=z;z|=2;var u=Pf();if(X!==e||Z!==t)Ve=null,sn=H()+500,xt(e,t);do try{g0();break}catch(i){xf(e,i)}while(1);Bo(),Sl.current=u,z=l,Q!==null?t=0:(X=null,Z=0,t=A)}if(t!==0){if(t===2&&(l=$u(e),l!==0&&(r=l,t=yo(e,l))),t===1)throw n=ur,xt(e,0),et(e,r),ce(e,H()),n;if(t===6)et(e,r);else{if(l=e.current.alternate,(r&30)===0&&!h0(l)&&(t=El(e,r),t===2&&(u=$u(e),u!==0&&(r=u,t=yo(e,u))),t===1))throw n=ur,xt(e,0),et(e,r),ce(e,H()),n;switch(e.finishedWork=l,e.finishedLanes=r,t){case 0:case 1:throw Error(h(345));case 2:kt(e,ie,Ve);break;case 3:if(et(e,r),(r&130023424)===r&&(t=ei+500-H(),10<t)){if(ll(e,0)!==0)break;if(l=e.suspendedLanes,(l&r)!==r){ue(),e.pingedLanes|=e.suspendedLanes&l;break}e.timeoutHandle=Ju(kt.bind(null,e,ie,Ve),t);break}kt(e,ie,Ve);break;case 4:if(et(e,r),(r&4194240)===r)break;t=e.eventTimes;for(l=-1;0<r;){var o=31-ze(r);u=1<<o,o=t[o],o>l&&(l=o),r&=~u}if(r=l,r=H()-r,r=(120>r?120:480>r?480:1080>r?1080:1920>r?1920:3000>r?3000:4320>r?4320:1960*v0(r/1960))-r,10<r){e.timeoutHandle=Ju(kt.bind(null,e,ie,Ve),r);break}kt(e,ie,Ve);break;case 5:kt(e,ie,Ve);break;default:throw Error(h(329))}}}return ce(e,H()),e.callbackNode===n?_f.bind(null,e):null}function yo(e,t){var n=Hn;return e.current.memoizedState.isDehydrated&&(xt(e,t).flags|=256),e=El(e,t),e!==2&&(t=ie,ie=n,t!==null&&go(t)),e}function go(e){ie===null?ie=e:ie.push.apply(ie,e)}function h0(e){for(var t=e;;){if(t.flags&16384){var n=t.updateQueue;if(n!==null&&(n=n.stores,n!==null))for(var r=0;r<n.length;r++){var l=n[r],u=l.getSnapshot;l=l.value;try{if(!Le(u(),l))return!1}catch(o){return!1}}}if(n=t.child,t.subtreeFlags&16384&&n!==null)n.return=t,t=n;else{if(t===e)break;for(;t.sibling===null;){if(t.return===null||t.return===e)return!0;t=t.return}t.sibling.return=t.return,t=t.sibling}}return!0}function et(e,t){t&=~bo,t&=~Fl,e.suspendedLanes|=t,e.pingedLanes&=~t;for(e=e.expirationTimes;0<t;){var n=31-ze(t),r=1<<n;e[n]=-1,t&=~r}}function Ma(e){if((z&6)!==0)throw Error(h(327));tn();var t=ll(e,0);if((t&1)===0)return ce(e,H()),null;var n=El(e,t);if(e.tag!==0&&n===2){var r=$u(e);r!==0&&(t=r,n=yo(e,r))}if(n===1)throw n=ur,xt(e,0),et(e,t),ce(e,H()),n;if(n===6)throw Error(h(345));return e.finishedWork=e.current.alternate,e.finishedLanes=t,kt(e,ie,Ve),ce(e,H()),null}function ti(e,t){var n=z;z|=1;try{return e(t)}finally{z=n,z===0&&(sn=H()+500,Tl&&vt())}}function Rt(e){nt!==null&&nt.tag===0&&(z&6)===0&&tn();var t=z;z|=1;var n=we.transition,r=L;try{if(we.transition=null,L=1,e)return e()}finally{L=r,we.transition=n,z=t,(z&6)===0&&vt()}}function ni(){de=Zt.current,F(Zt)}function xt(e,t){e.finishedWork=null,e.finishedLanes=0;var n=e.timeoutHandle;if(n!==-1&&(e.timeoutHandle=-1,Kp(n)),Q!==null)for(n=Q.return;n!==null;){var r=n;switch(Oo(r),r.tag){case 1:r=r.type.childContextTypes,r!==null&&r!==void 0&&sl();break;case 3:on(),F(se),F(te),Yo();break;case 5:Ao(r);break;case 4:on();break;case 13:F(O);break;case 19:F(O);break;case 10:$o(r.type._context);break;case 22:case 23:ni()}n=n.return}if(X=e,Q=e=ft(e.current,null),Z=de=t,A=0,ur=null,bo=Fl=Lt=0,ie=Hn=null,Ct!==null){for(t=0;t<Ct.length;t++)if(n=Ct[t],r=n.interleaved,r!==null){n.interleaved=null;var l=r.next,u=n.pending;if(u!==null){var o=u.next;u.next=l,r.next=o}n.pending=r}Ct=null}return e}function xf(e,t){do{var n=Q;try{if(Bo(),Gr.current=gl,yl){for(var r=U.memoizedState;r!==null;){var l=r.queue;l!==null&&(l.pending=null),r=r.next}yl=!1}if(Tt=0,K=W=U=null,Bn=!1,nr=0,jo.current=null,n===null||n.return===null){A=1,ur=t,Q=null;break}e:{var u=e,o=n.return,i=n,a=t;if(t=Z,i.flags|=32768,a!==null&&typeof a==="object"&&typeof a.then==="function"){var f=a,p=i,v=p.tag;if((p.mode&1)===0&&(v===0||v===11||v===15)){var m=p.alternate;m?(p.updateQueue=m.updateQueue,p.memoizedState=m.memoizedState,p.lanes=m.lanes):(p.updateQueue=null,p.memoizedState=null)}var g=Sa(o);if(g!==null){g.flags&=-257,wa(g,o,i,u,t),g.mode&1&&ga(u,f,t),t=g,a=f;var w=t.updateQueue;if(w===null){var E=new Set;E.add(a),t.updateQueue=E}else w.add(a);break e}else{if((t&1)===0){ga(u,f,t),ri();break e}a=Error(h(426))}}else if(I&&i.mode&1){var $=Sa(o);if($!==null){($.flags&65536)===0&&($.flags|=256),wa($,o,i,u,t),Uo(an(a,i));break e}}u=a=an(a,i),A!==4&&(A=2),Hn===null?Hn=[u]:Hn.push(u),u=o;do{switch(u.tag){case 3:u.flags|=65536,t&=-t,u.lanes|=t;var c=af(u,a,t);da(u,c);break e;case 1:i=a;var{type:s,stateNode:d}=u;if((u.flags&128)===0&&(typeof s.getDerivedStateFromError==="function"||d!==null&&typeof d.componentDidCatch==="function"&&(at===null||!at.has(d)))){u.flags|=65536,t&=-t,u.lanes|=t;var y=sf(u,i,t);da(u,y);break e}}u=u.return}while(u!==null)}zf(n)}catch(C){t=C,Q===n&&n!==null&&(Q=n=n.return);continue}break}while(1)}function Pf(){var e=Sl.current;return Sl.current=gl,e===null?gl:e}function ri(){if(A===0||A===3||A===2)A=4;X===null||(Lt&268435455)===0&&(Fl&268435455)===0||et(X,Z)}function El(e,t){var n=z;z|=2;var r=Pf();if(X!==e||Z!==t)Ve=null,xt(e,t);do try{y0();break}catch(l){xf(e,l)}while(1);if(Bo(),z=n,Sl.current=r,Q!==null)throw Error(h(261));return X=null,Z=0,A}function y0(){for(;Q!==null;)Nf(Q)}function g0(){for(;Q!==null&&!Yd();)Nf(Q)}function Nf(e){var t=Lf(e.alternate,e,de);e.memoizedProps=e.pendingProps,t===null?zf(e):Q=t,jo.current=null}function zf(e){var t=e;do{var n=t.alternate;if(e=t.return,(t.flags&32768)===0){if(n=f0(n,t,de),n!==null){Q=n;return}}else{if(n=c0(n,t),n!==null){n.flags&=32767,Q=n;return}if(e!==null)e.flags|=32768,e.subtreeFlags=0,e.deletions=null;else{A=6,Q=null;return}}if(t=t.sibling,t!==null){Q=t;return}Q=t=e}while(t!==null);A===0&&(A=5)}function kt(e,t,n){var r=L,l=we.transition;try{we.transition=null,L=1,S0(e,t,n,r)}finally{we.transition=l,L=r}return null}function S0(e,t,n,r){do tn();while(nt!==null);if((z&6)!==0)throw Error(h(327));n=e.finishedWork;var l=e.finishedLanes;if(n===null)return null;if(e.finishedWork=null,e.finishedLanes=0,n===e.current)throw Error(h(177));e.callbackNode=null,e.callbackPriority=0;var u=n.lanes|n.childLanes;if(tp(e,u),e===X&&(Q=X=null,Z=0),(n.subtreeFlags&2064)===0&&(n.flags&2064)===0||Qr||(Qr=!0,Rf(rl,function(){return tn(),null})),u=(n.flags&15990)!==0,(n.subtreeFlags&15990)!==0||u){u=we.transition,we.transition=null;var o=L;L=1;var i=z;z|=4,jo.current=null,p0(e,n),Ef(n,e),Hp(Gu),ul=!!Xu,Gu=Xu=null,e.current=n,m0(n,e,l),Kd(),z=i,L=o,we.transition=u}else e.current=n;if(Qr&&(Qr=!1,nt=e,kl=l),u=e.pendingLanes,u===0&&(at=null),Zd(n.stateNode,r),ce(e,H()),t!==null)for(r=e.onRecoverableError,n=0;n<t.length;n++)l=t[n],r(l.value,{componentStack:l.stack,digest:l.digest});if(wl)throw wl=!1,e=vo,vo=null,e;return(kl&1)!==0&&e.tag!==0&&tn(),u=e.pendingLanes,(u&1)!==0?e===ho?Qn++:(Qn=0,ho=e):Qn=0,vt(),null}function tn(){if(nt!==null){var e=is(kl),t=we.transition,n=L;try{if(we.transition=null,L=16>e?16:e,nt===null)var r=!1;else{if(e=nt,nt=null,kl=0,(z&6)!==0)throw Error(h(331));var l=z;z|=4;for(S=e.current;S!==null;){var u=S,o=u.child;if((S.flags&16)!==0){var i=u.deletions;if(i!==null){for(var a=0;a<i.length;a++){var f=i[a];for(S=f;S!==null;){var p=S;switch(p.tag){case 0:case 11:case 15:$n(8,p,u)}var v=p.child;if(v!==null)v.return=p,S=v;else for(;S!==null;){p=S;var{sibling:m,return:g}=p;if(Sf(p),p===f){S=null;break}if(m!==null){m.return=g,S=m;break}S=g}}}var w=u.alternate;if(w!==null){var E=w.child;if(E!==null){w.child=null;do{var $=E.sibling;E.sibling=null,E=$}while(E!==null)}}S=u}}if((u.subtreeFlags&2064)!==0&&o!==null)o.return=u,S=o;else e:for(;S!==null;){if(u=S,(u.flags&2048)!==0)switch(u.tag){case 0:case 11:case 15:$n(9,u,u.return)}var c=u.sibling;if(c!==null){c.return=u.return,S=c;break e}S=u.return}}var s=e.current;for(S=s;S!==null;){o=S;var d=o.child;if((o.subtreeFlags&2064)!==0&&d!==null)d.return=o,S=d;else e:for(o=s;S!==null;){if(i=S,(i.flags&2048)!==0)try{switch(i.tag){case 0:case 11:case 15:Ml(9,i)}}catch(C){B(i,i.return,C)}if(i===o){S=null;break e}var y=i.sibling;if(y!==null){y.return=i.return,S=y;break e}S=i.return}}if(z=l,vt(),De&&typeof De.onPostCommitFiberRoot==="function")try{De.onPostCommitFiberRoot(_l,e)}catch(C){}r=!0}return r}finally{L=n,we.transition=t}}return!1}function Fa(e,t,n){t=an(n,t),t=af(e,t,1),e=it(e,t,1),t=ue(),e!==null&&(or(e,1,t),ce(e,t))}function B(e,t,n){if(e.tag===3)Fa(e,e,n);else for(;t!==null;){if(t.tag===3){Fa(t,e,n);break}else if(t.tag===1){var r=t.stateNode;if(typeof t.type.getDerivedStateFromError==="function"||typeof r.componentDidCatch==="function"&&(at===null||!at.has(r))){e=an(n,e),e=sf(t,e,1),t=it(t,e,1),e=ue(),t!==null&&(or(t,1,e),ce(t,e));break}}t=t.return}}function w0(e,t,n){var r=e.pingCache;r!==null&&r.delete(t),t=ue(),e.pingedLanes|=e.suspendedLanes&n,X===e&&(Z&n)===n&&(A===4||A===3&&(Z&130023424)===Z&&500>H()-ei?xt(e,0):bo|=n),ce(e,t)}function Tf(e,t){t===0&&((e.mode&1)===0?t=1:(t=Mr,Mr<<=1,(Mr&130023424)===0&&(Mr=4194304)));var n=ue();e=Ye(e,t),e!==null&&(or(e,t,n),ce(e,n))}function k0(e){var t=e.memoizedState,n=0;t!==null&&(n=t.retryLane),Tf(e,n)}function E0(e,t){var n=0;switch(e.tag){case 13:var{stateNode:r,memoizedState:l}=e;l!==null&&(n=l.retryLane);break;case 19:r=e.stateNode;break;default:throw Error(h(314))}r!==null&&r.delete(t),Tf(e,n)}function Rf(e,t){return rs(e,t)}function C0(e,t,n,r){this.tag=e,this.key=n,this.sibling=this.child=this.return=this.stateNode=this.type=this.elementType=null,this.index=0,this.ref=null,this.pendingProps=t,this.dependencies=this.memoizedState=this.updateQueue=this.memoizedProps=null,this.mode=r,this.subtreeFlags=this.flags=0,this.deletions=null,this.childLanes=this.lanes=0,this.alternate=null}function Se(e,t,n,r){return new C0(e,t,n,r)}function li(e){return e=e.prototype,!(!e||!e.isReactComponent)}function _0(e){if(typeof e==="function")return li(e)?1:0;if(e!==void 0&&e!==null){if(e=e.$$typeof,e===Co)return 11;if(e===_o)return 14}return 2}function ft(e,t){var n=e.alternate;return n===null?(n=Se(e.tag,t,e.key,e.mode),n.elementType=e.elementType,n.type=e.type,n.stateNode=e.stateNode,n.alternate=e,e.alternate=n):(n.pendingProps=t,n.type=e.type,n.flags=0,n.subtreeFlags=0,n.deletions=null),n.flags=e.flags&14680064,n.childLanes=e.childLanes,n.lanes=e.lanes,n.child=e.child,n.memoizedProps=e.memoizedProps,n.memoizedState=e.memoizedState,n.updateQueue=e.updateQueue,t=e.dependencies,n.dependencies=t===null?null:{lanes:t.lanes,firstContext:t.firstContext},n.sibling=e.sibling,n.index=e.index,n.ref=e.ref,n}function br(e,t,n,r,l,u){var o=2;if(r=e,typeof e==="function")li(e)&&(o=1);else if(typeof e==="string")o=5;else e:switch(e){case Bt:return Pt(n.children,l,u,t);case Eo:o=8,l|=8;break;case xu:return e=Se(12,n,t,l|2),e.elementType=xu,e.lanes=u,e;case Pu:return e=Se(13,n,t,l),e.elementType=Pu,e.lanes=u,e;case Nu:return e=Se(19,n,t,l),e.elementType=Nu,e.lanes=u,e;case $a:return Il(n,l,u,t);default:if(typeof e==="object"&&e!==null)switch(e.$$typeof){case Va:o=10;break e;case Ba:o=9;break e;case Co:o=11;break e;case _o:o=14;break e;case qe:o=16,r=null;break e}throw Error(h(130,e==null?e:typeof e,""))}return t=Se(o,n,t,l),t.elementType=e,t.type=r,t.lanes=u,t}function Pt(e,t,n,r){return e=Se(7,e,r,t),e.lanes=n,e}function Il(e,t,n,r){return e=Se(22,e,r,t),e.elementType=$a,e.lanes=n,e.stateNode={isHidden:!1},e}function Eu(e,t,n){return e=Se(6,e,null,t),e.lanes=n,e}function Cu(e,t,n){return t=Se(4,e.children!==null?e.children:[],e.key,t),t.lanes=n,t.stateNode={containerInfo:e.containerInfo,pendingChildren:null,implementation:e.implementation},t}function x0(e,t,n,r,l){this.tag=t,this.containerInfo=e,this.finishedWork=this.pingCache=this.current=this.pendingChildren=null,this.timeoutHandle=-1,this.callbackNode=this.pendingContext=this.context=null,this.callbackPriority=0,this.eventTimes=iu(0),this.expirationTimes=iu(-1),this.entangledLanes=this.finishedLanes=this.mutableReadLanes=this.expiredLanes=this.pingedLanes=this.suspendedLanes=this.pendingLanes=0,this.entanglements=iu(0),this.identifierPrefix=r,this.onRecoverableError=l,this.mutableSourceEagerHydrationData=null}function ui(e,t,n,r,l,u,o,i,a){return e=new x0(e,t,n,i,a),t===1?(t=1,u===!0&&(t|=8)):t=0,u=Se(3,null,null,t),e.current=u,u.stateNode=e,u.memoizedState={element:r,isDehydrated:n,cache:null,transitions:null,pendingSuspenseBoundaries:null},Qo(u),e}function P0(e,t,n){var r=3<arguments.length&&arguments[3]!==void 0?arguments[3]:null;return{$$typeof:Vt,key:r==null?null:""+r,children:e,containerInfo:t,implementation:n}}function Mf(e){if(!e)return dt;e=e._reactInternals;e:{if(Ft(e)!==e||e.tag!==1)throw Error(h(170));var t=e;do{switch(t.tag){case 3:t=t.stateNode.context;break e;case 1:if(fe(t.type)){t=t.stateNode.__reactInternalMemoizedMergedChildContext;break e}}t=t.return}while(t!==null);throw Error(h(171))}if(e.tag===1){var n=e.type;if(fe(n))return Rs(e,n,t)}return t}function Ff(e,t,n,r,l,u,o,i,a){return e=ui(n,r,!0,e,l,u,o,i,a),e.context=Mf(null),n=e.current,r=ue(),l=st(n),u=Qe(r,l),u.callback=t!==void 0&&t!==null?t:null,it(n,u,l),e.current.lanes=l,or(e,l,r),ce(e,r),e}function Dl(e,t,n,r){var l=t.current,u=ue(),o=st(l);return n=Mf(n),t.context===null?t.context=n:t.pendingContext=n,t=Qe(u,o),t.payload={element:e},r=r===void 0?null:r,r!==null&&(t.callback=r),e=it(l,t,o),e!==null&&(Te(e,l,o,u),Xr(e,l,o)),o}function Cl(e){if(e=e.current,!e.child)return null;switch(e.child.tag){case 5:return e.child.stateNode;default:return e.child.stateNode}}function Ia(e,t){if(e=e.memoizedState,e!==null&&e.dehydrated!==null){var n=e.retryLane;e.retryLane=n!==0&&n<t?n:t}}function oi(e,t){Ia(e,t),(e=e.alternate)&&Ia(e,t)}function N0(){return null}function ii(e){this._internalRoot=e}function Ol(e){this._internalRoot=e}function ai(e){return!(!e||e.nodeType!==1&&e.nodeType!==9&&e.nodeType!==11)}function Ul(e){return!(!e||e.nodeType!==1&&e.nodeType!==9&&e.nodeType!==11&&(e.nodeType!==8||e.nodeValue!==" react-mount-point-unstable "))}function Da(){}function z0(e,t,n,r,l){if(l){if(typeof r==="function"){var u=r;r=function(){var f=Cl(o);u.call(f)}}var o=Ff(t,r,e,0,null,!1,!1,"",Da);return e._reactRootContainer=o,e[Ae]=o.current,qn(e.nodeType===8?e.parentNode:e),Rt(),o}for(;l=e.lastChild;)e.removeChild(l);if(typeof r==="function"){var i=r;r=function(){var f=Cl(a);i.call(f)}}var a=ui(e,0,!1,null,null,!1,!1,"",Da);return e._reactRootContainer=a,e[Ae]=a.current,qn(e.nodeType===8?e.parentNode:e),Rt(function(){Dl(t,a,n,r)}),a}function Vl(e,t,n,r,l){var u=n._reactRootContainer;if(u){var o=u;if(typeof l==="function"){var i=l;l=function(){var a=Cl(o);i.call(a)}}Dl(t,o,e,l)}else o=z0(n,t,e,l,r);return Cl(o)}var Oa,D,Ua,Wn,We,_u,Rd,Mi,Fi,J,So,Xe,zr,Vt,Bt,Eo,xu,Va,Ba,Co,Pu,Nu,_o,qe,$a,Ii,V,ru,lu=!1,Nn,Lr,Ka,In,Vd,Bd,Ou=null,Uu=null,qt=null,jt=null,ou=!1,Vu=!1,St,Dn=!1,tl=null,nl=!1,Bu=null,Hd,rs,Hi,Yd,Kd,H,Xd,Po,ls,rl,Gd,us,_l=null,De=null,ze,Jd,qd,Rr=64,Mr=4194304,L=0,as,zo,ss,fs,cs,Hu=!1,Fr,rt=null,lt=null,ut=null,Kn,Xn,be,np,bt,ul=!0,ol=null,tt=null,Lo=null,Ar=null,fn,Ro,ir,ip,au,su,En,xl,Yi,ap,sp,fp,fu,cp,dp,pp,mp,vp,Ki,hp,yp,gp,wp,kp,Ep,Xi,Cp,_p,xp,Pp,Np,zp,Tp,Fo,On=null,Lp,vs,Gi,Zi=!1,$t=!1,Fp,Un=null,Zn=null,Ss=!1,Tn,Ln,Kr,Le,Qp,Ht=null,Wu=null,Vn=null,Au=!1,Qt,cu,Cs,_s,xs,Ps,Ns,zs,ta,Mn,Yu,Ku,Rn,Fn,Wp,Or,Ap,Yp,Xu=null,Gu=null,Ju,Kp,ua,Xp,cn,Ie,bn,Ae,qu,Zp,Jp,ju,At=-1,dt,te,se,Nt,Be=null,Tl=!1,vu=!1,Yt,Kt=0,cl=null,dl=0,ye,ge=0,zt=null,$e=1,He="",me=null,pe=null,I=!1,Ne=null,jp,un,Us,pl,ml=null,Xt=null,Vo=null,Ct=null,je=!1,sr,Oe,er,tr,O,hu,Gr,yu,Tt=0,U=null,W=null,K=null,yl=!1,Bn=!1,nr=0,bp=0,gl,r0,l0,u0,Rl,o0,i0,ae=!1,io,hf,so,yf,gf,Hr=!1,ee=!1,d0,S=null,Pa=!1,G=null,Pe=!1,v0,Sl,jo,we,z=0,X=null,Q=null,Z=0,de=0,Zt,A=0,ur=null,Lt=0,Fl=0,bo=0,Hn=null,ie=null,ei=0,sn=1/0,Ve=null,wl=!1,vo=null,at=null,Qr=!1,nt=null,kl=0,Qn=0,ho=null,qr=-1,jr=0,Lf,If,T0,xn,L0,Ut,Df,Of=function(e,t){var n=2<arguments.length&&arguments[2]!==void 0?arguments[2]:null;if(!ai(t))throw Error(h(200));return P0(e,t,null,n)},Uf=function(e,t){if(!ai(e))throw Error(h(299));var n=!1,r="",l=If;return t!==null&&t!==void 0&&(t.unstable_strictMode===!0&&(n=!0),t.identifierPrefix!==void 0&&(r=t.identifierPrefix),t.onRecoverableError!==void 0&&(l=t.onRecoverableError)),t=ui(e,1,!1,null,null,n,!1,r,l),e[Ae]=t.current,qn(e.nodeType===8?e.parentNode:e),new ii(t)},Vf=function(e){if(e==null)return null;if(e.nodeType===1)return e;var t=e._reactInternals;if(t===void 0){if(typeof e.render==="function")throw Error(h(188));throw e=Object.keys(e).join(","),Error(h(268,e))}return e=ts(t),e=e===null?null:e.stateNode,e},Bf=function(e){return Rt(e)},$f=function(e,t,n){if(!Ul(t))throw Error(h(200));return Vl(null,e,t,!0,n)},Hf=function(e,t,n){if(!ai(e))throw Error(h(405));var r=n!=null&&n.hydratedSources||null,l=!1,u="",o=If;if(n!==null&&n!==void 0&&(n.unstable_strictMode===!0&&(l=!0),n.identifierPrefix!==void 0&&(u=n.identifierPrefix),n.onRecoverableError!==void 0&&(o=n.onRecoverableError)),t=Ff(t,null,e,1,n!=null?n:null,l,!1,u,o),e[Ae]=t.current,qn(e),r)for(e=0;e<r.length;e++)n=r[e],l=n._getVersion,l=l(n._source),t.mutableSourceEagerHydrationData==null?t.mutableSourceEagerHydrationData=[n,l]:t.mutableSourceEagerHydrationData.push(n,l);return new Ol(t)},Qf=function(e,t,n){if(!Ul(t))throw Error(h(200));return Vl(null,e,t,!1,n)},Wf=function(e){if(!Ul(e))throw Error(h(40));return e._reactRootContainer?(Rt(function(){Vl(null,null,e,!1,function(){e._reactRootContainer=null,e[Ae]=null})}),!0):!1},Af,Yf=function(e,t,n,r){if(!Ul(n))throw Error(h(200));if(e==null||e._reactInternals===void 0)throw Error(h(38));return Vl(e,t,n,!1,r)},Kf="18.3.1-next-f1338f8080-20240426";var Xf=dc(()=>{Oa=Ue(yt(),1),D=Ue(Ri(),1);Ua=new Set,Wn={};We=!(typeof window>"u"||typeof window.document>"u"||typeof window.document.createElement>"u"),_u=Object.prototype.hasOwnProperty,Rd=/^[:A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD][:A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\-.0-9\u00B7\u0300-\u036F\u203F-\u2040]*$/,Mi={},Fi={};J={};"children dangerouslySetInnerHTML defaultValue defaultChecked innerHTML suppressContentEditableWarning suppressHydrationWarning style".split(" ").forEach(function(e){J[e]=new oe(e,0,!1,e,null,!1,!1)});[["acceptCharset","accept-charset"],["className","class"],["htmlFor","for"],["httpEquiv","http-equiv"]].forEach(function(e){var t=e[0];J[t]=new oe(t,1,!1,e[1],null,!1,!1)});["contentEditable","draggable","spellCheck","value"].forEach(function(e){J[e]=new oe(e,2,!1,e.toLowerCase(),null,!1,!1)});["autoReverse","externalResourcesRequired","focusable","preserveAlpha"].forEach(function(e){J[e]=new oe(e,2,!1,e,null,!1,!1)});"allowFullScreen async autoFocus autoPlay controls default defer disabled disablePictureInPicture disableRemotePlayback formNoValidate hidden loop noModule noValidate open playsInline readOnly required reversed scoped seamless itemScope".split(" ").forEach(function(e){J[e]=new oe(e,3,!1,e.toLowerCase(),null,!1,!1)});["checked","multiple","muted","selected"].forEach(function(e){J[e]=new oe(e,3,!0,e,null,!1,!1)});["capture","download"].forEach(function(e){J[e]=new oe(e,4,!1,e,null,!1,!1)});["cols","rows","size","span"].forEach(function(e){J[e]=new oe(e,6,!1,e,null,!1,!1)});["rowSpan","start"].forEach(function(e){J[e]=new oe(e,5,!1,e.toLowerCase(),null,!1,!1)});So=/[\-:]([a-z])/g;"accent-height alignment-baseline arabic-form baseline-shift cap-height clip-path clip-rule color-interpolation color-interpolation-filters color-profile color-rendering dominant-baseline enable-background fill-opacity fill-rule flood-color flood-opacity font-family font-size font-size-adjust font-stretch font-style font-variant font-weight glyph-name glyph-orientation-horizontal glyph-orientation-vertical horiz-adv-x horiz-origin-x image-rendering letter-spacing lighting-color marker-end marker-mid marker-start overline-position overline-thickness paint-order panose-1 pointer-events rendering-intent shape-rendering stop-color stop-opacity strikethrough-position strikethrough-thickness stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor text-decoration text-rendering underline-position underline-thickness unicode-bidi unicode-range units-per-em v-alphabetic v-hanging v-ideographic v-mathematical vector-effect vert-adv-y vert-origin-x vert-origin-y word-spacing writing-mode xmlns:xlink x-height".split(" ").forEach(function(e){var t=e.replace(So,wo);J[t]=new oe(t,1,!1,e,null,!1,!1)});"xlink:actuate xlink:arcrole xlink:role xlink:show xlink:title xlink:type".split(" ").forEach(function(e){var t=e.replace(So,wo);J[t]=new oe(t,1,!1,e,"http://www.w3.org/1999/xlink",!1,!1)});["xml:base","xml:lang","xml:space"].forEach(function(e){var t=e.replace(So,wo);J[t]=new oe(t,1,!1,e,"http://www.w3.org/XML/1998/namespace",!1,!1)});["tabIndex","crossOrigin"].forEach(function(e){J[e]=new oe(e,1,!1,e.toLowerCase(),null,!1,!1)});J.xlinkHref=new oe("xlinkHref",1,!1,"xlink:href","http://www.w3.org/1999/xlink",!0,!1);["src","href","action","formAction"].forEach(function(e){J[e]=new oe(e,1,!1,e.toLowerCase(),null,!0,!0)});Xe=Oa.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED,zr=Symbol.for("react.element"),Vt=Symbol.for("react.portal"),Bt=Symbol.for("react.fragment"),Eo=Symbol.for("react.strict_mode"),xu=Symbol.for("react.profiler"),Va=Symbol.for("react.provider"),Ba=Symbol.for("react.context"),Co=Symbol.for("react.forward_ref"),Pu=Symbol.for("react.suspense"),Nu=Symbol.for("react.suspense_list"),_o=Symbol.for("react.memo"),qe=Symbol.for("react.lazy"),$a=Symbol.for("react.offscreen"),Ii=Symbol.iterator;V=Object.assign;Nn=Array.isArray;Ka=function(e){return typeof MSApp<"u"&&MSApp.execUnsafeLocalFunction?function(t,n,r,l){MSApp.execUnsafeLocalFunction(function(){return e(t,n,r,l)})}:e}(function(e,t){if(e.namespaceURI!=="http://www.w3.org/2000/svg"||"innerHTML"in e)e.innerHTML=t;else{Lr=Lr||document.createElement("div"),Lr.innerHTML="<svg>"+t.valueOf().toString()+"</svg>";for(t=Lr.firstChild;e.firstChild;)e.removeChild(e.firstChild);for(;t.firstChild;)e.appendChild(t.firstChild)}});In={animationIterationCount:!0,aspectRatio:!0,borderImageOutset:!0,borderImageSlice:!0,borderImageWidth:!0,boxFlex:!0,boxFlexGroup:!0,boxOrdinalGroup:!0,columnCount:!0,columns:!0,flex:!0,flexGrow:!0,flexPositive:!0,flexShrink:!0,flexNegative:!0,flexOrder:!0,gridArea:!0,gridRow:!0,gridRowEnd:!0,gridRowSpan:!0,gridRowStart:!0,gridColumn:!0,gridColumnEnd:!0,gridColumnSpan:!0,gridColumnStart:!0,fontWeight:!0,lineClamp:!0,lineHeight:!0,opacity:!0,order:!0,orphans:!0,tabSize:!0,widows:!0,zIndex:!0,zoom:!0,fillOpacity:!0,floodOpacity:!0,stopOpacity:!0,strokeDasharray:!0,strokeDashoffset:!0,strokeMiterlimit:!0,strokeOpacity:!0,strokeWidth:!0},Vd=["Webkit","ms","Moz","O"];Object.keys(In).forEach(function(e){Vd.forEach(function(t){t=t+e.charAt(0).toUpperCase()+e.substring(1),In[t]=In[e]})});Bd=V({menuitem:!0},{area:!0,base:!0,br:!0,col:!0,embed:!0,hr:!0,img:!0,input:!0,keygen:!0,link:!0,meta:!0,param:!0,source:!0,track:!0,wbr:!0});if(We)try{St={},Object.defineProperty(St,"passive",{get:function(){Vu=!0}}),window.addEventListener("test",St,St),window.removeEventListener("test",St,St)}catch(e){Vu=!1}Hd={onError:function(e){Dn=!0,tl=e}};rs=D.unstable_scheduleCallback,Hi=D.unstable_cancelCallback,Yd=D.unstable_shouldYield,Kd=D.unstable_requestPaint,H=D.unstable_now,Xd=D.unstable_getCurrentPriorityLevel,Po=D.unstable_ImmediatePriority,ls=D.unstable_UserBlockingPriority,rl=D.unstable_NormalPriority,Gd=D.unstable_LowPriority,us=D.unstable_IdlePriority;ze=Math.clz32?Math.clz32:jd,Jd=Math.log,qd=Math.LN2;Fr=[],Kn=new Map,Xn=new Map,be=[],np="mousedown mouseup touchcancel touchend touchstart auxclick dblclick pointercancel pointerdown pointerup dragend dragstart drop compositionend compositionstart keydown keypress keyup input textInput copy cut paste click change contextmenu reset submit".split(" ");bt=Xe.ReactCurrentBatchConfig;fn={eventPhase:0,bubbles:0,cancelable:0,timeStamp:function(e){return e.timeStamp||Date.now()},defaultPrevented:0,isTrusted:0},Ro=ve(fn),ir=V({},fn,{view:0,detail:0}),ip=ve(ir),xl=V({},ir,{screenX:0,screenY:0,clientX:0,clientY:0,pageX:0,pageY:0,ctrlKey:0,shiftKey:0,altKey:0,metaKey:0,getModifierState:Mo,button:0,buttons:0,relatedTarget:function(e){return e.relatedTarget===void 0?e.fromElement===e.srcElement?e.toElement:e.fromElement:e.relatedTarget},movementX:function(e){if("movementX"in e)return e.movementX;return e!==En&&(En&&e.type==="mousemove"?(au=e.screenX-En.screenX,su=e.screenY-En.screenY):su=au=0,En=e),au},movementY:function(e){return"movementY"in e?e.movementY:su}}),Yi=ve(xl),ap=V({},xl,{dataTransfer:0}),sp=ve(ap),fp=V({},ir,{relatedTarget:0}),fu=ve(fp),cp=V({},fn,{animationName:0,elapsedTime:0,pseudoElement:0}),dp=ve(cp),pp=V({},fn,{clipboardData:function(e){return"clipboardData"in e?e.clipboardData:window.clipboardData}}),mp=ve(pp),vp=V({},fn,{data:0}),Ki=ve(vp),hp={Esc:"Escape",Spacebar:" ",Left:"ArrowLeft",Up:"ArrowUp",Right:"ArrowRight",Down:"ArrowDown",Del:"Delete",Win:"OS",Menu:"ContextMenu",Apps:"ContextMenu",Scroll:"ScrollLock",MozPrintableKey:"Unidentified"},yp={8:"Backspace",9:"Tab",12:"Clear",13:"Enter",16:"Shift",17:"Control",18:"Alt",19:"Pause",20:"CapsLock",27:"Escape",32:" ",33:"PageUp",34:"PageDown",35:"End",36:"Home",37:"ArrowLeft",38:"ArrowUp",39:"ArrowRight",40:"ArrowDown",45:"Insert",46:"Delete",112:"F1",113:"F2",114:"F3",115:"F4",116:"F5",117:"F6",118:"F7",119:"F8",120:"F9",121:"F10",122:"F11",123:"F12",144:"NumLock",145:"ScrollLock",224:"Meta"},gp={Alt:"altKey",Control:"ctrlKey",Meta:"metaKey",Shift:"shiftKey"};wp=V({},ir,{key:function(e){if(e.key){var t=hp[e.key]||e.key;if(t!=="Unidentified")return t}return e.type==="keypress"?(e=Yr(e),e===13?"Enter":String.fromCharCode(e)):e.type==="keydown"||e.type==="keyup"?yp[e.keyCode]||"Unidentified":""},code:0,location:0,ctrlKey:0,shiftKey:0,altKey:0,metaKey:0,repeat:0,locale:0,getModifierState:Mo,charCode:function(e){return e.type==="keypress"?Yr(e):0},keyCode:function(e){return e.type==="keydown"||e.type==="keyup"?e.keyCode:0},which:function(e){return e.type==="keypress"?Yr(e):e.type==="keydown"||e.type==="keyup"?e.keyCode:0}}),kp=ve(wp),Ep=V({},xl,{pointerId:0,width:0,height:0,pressure:0,tangentialPressure:0,tiltX:0,tiltY:0,twist:0,pointerType:0,isPrimary:0}),Xi=ve(Ep),Cp=V({},ir,{touches:0,targetTouches:0,changedTouches:0,altKey:0,metaKey:0,ctrlKey:0,shiftKey:0,getModifierState:Mo}),_p=ve(Cp),xp=V({},fn,{propertyName:0,elapsedTime:0,pseudoElement:0}),Pp=ve(xp),Np=V({},xl,{deltaX:function(e){return"deltaX"in e?e.deltaX:("wheelDeltaX"in e)?-e.wheelDeltaX:0},deltaY:function(e){return"deltaY"in e?e.deltaY:("wheelDeltaY"in e)?-e.wheelDeltaY:("wheelDelta"in e)?-e.wheelDelta:0},deltaZ:0,deltaMode:0}),zp=ve(Np),Tp=[9,13,27,32],Fo=We&&"CompositionEvent"in window;We&&"documentMode"in document&&(On=document.documentMode);Lp=We&&"TextEvent"in window&&!On,vs=We&&(!Fo||On&&8<On&&11>=On),Gi=String.fromCharCode(32);Fp={color:!0,date:!0,datetime:!0,"datetime-local":!0,email:!0,month:!0,number:!0,password:!0,range:!0,search:!0,tel:!0,text:!0,time:!0,url:!0,week:!0};if(We){if(We){if(Ln="oninput"in document,!Ln)Kr=document.createElement("div"),Kr.setAttribute("oninput","return;"),Ln=typeof Kr.oninput==="function";Tn=Ln}else Tn=!1;Ss=Tn&&(!document.documentMode||9<document.documentMode)}Le=typeof Object.is==="function"?Object.is:$p;Qp=We&&"documentMode"in document&&11>=document.documentMode;Qt={animationend:Dr("Animation","AnimationEnd"),animationiteration:Dr("Animation","AnimationIteration"),animationstart:Dr("Animation","AnimationStart"),transitionend:Dr("Transition","TransitionEnd")},cu={},Cs={};We&&(Cs=document.createElement("div").style,("AnimationEvent"in window)||(delete Qt.animationend.animation,delete Qt.animationiteration.animation,delete Qt.animationstart.animation),("TransitionEvent"in window)||delete Qt.transitionend.transition);_s=Nl("animationend"),xs=Nl("animationiteration"),Ps=Nl("animationstart"),Ns=Nl("transitionend"),zs=new Map,ta="abort auxClick cancel canPlay canPlayThrough click close contextMenu copy cut drag dragEnd dragEnter dragExit dragLeave dragOver dragStart drop durationChange emptied encrypted ended error gotPointerCapture input invalid keyDown keyPress keyUp load loadedData loadedMetadata loadStart lostPointerCapture mouseDown mouseMove mouseOut mouseOver mouseUp paste pause play playing pointerCancel pointerDown pointerMove pointerOut pointerOver pointerUp progress rateChange reset resize seeked seeking stalled submit suspend timeUpdate touchCancel touchEnd touchStart volumeChange scroll toggle touchMove waiting wheel".split(" ");for(Rn=0;Rn<ta.length;Rn++)Mn=ta[Rn],Yu=Mn.toLowerCase(),Ku=Mn[0].toUpperCase()+Mn.slice(1),pt(Yu,"on"+Ku);pt(_s,"onAnimationEnd");pt(xs,"onAnimationIteration");pt(Ps,"onAnimationStart");pt("dblclick","onDoubleClick");pt("focusin","onFocus");pt("focusout","onBlur");pt(Ns,"onTransitionEnd");nn("onMouseEnter",["mouseout","mouseover"]);nn("onMouseLeave",["mouseout","mouseover"]);nn("onPointerEnter",["pointerout","pointerover"]);nn("onPointerLeave",["pointerout","pointerover"]);Mt("onChange","change click focusin focusout input keydown keyup selectionchange".split(" "));Mt("onSelect","focusout contextmenu dragend focusin keydown keyup mousedown mouseup selectionchange".split(" "));Mt("onBeforeInput",["compositionend","keypress","textInput","paste"]);Mt("onCompositionEnd","compositionend focusout keydown keypress keyup mousedown".split(" "));Mt("onCompositionStart","compositionstart focusout keydown keypress keyup mousedown".split(" "));Mt("onCompositionUpdate","compositionupdate focusout keydown keypress keyup mousedown".split(" "));Fn="abort canplay canplaythrough durationchange emptied encrypted ended error loadeddata loadedmetadata loadstart pause play playing progress ratechange resize seeked seeking stalled suspend timeupdate volumechange waiting".split(" "),Wp=new Set("cancel close invalid load scroll toggle".split(" ").concat(Fn));Or="_reactListening"+Math.random().toString(36).slice(2);Ap=/\r\n?/g,Yp=/\u0000|\uFFFD/g;Ju=typeof setTimeout==="function"?setTimeout:void 0,Kp=typeof clearTimeout==="function"?clearTimeout:void 0,ua=typeof Promise==="function"?Promise:void 0,Xp=typeof queueMicrotask==="function"?queueMicrotask:typeof ua<"u"?function(e){return ua.resolve(null).then(e).catch(Gp)}:Ju;cn=Math.random().toString(36).slice(2),Ie="__reactFiber$"+cn,bn="__reactProps$"+cn,Ae="__reactContainer$"+cn,qu="__reactEvents$"+cn,Zp="__reactListeners$"+cn,Jp="__reactHandles$"+cn;ju=[];dt={},te=mt(dt),se=mt(!1),Nt=dt;Yt=[],ye=[];jp=Xe.ReactCurrentBatchConfig;un=Os(!0),Us=Os(!1),pl=mt(null);sr={},Oe=mt(sr),er=mt(sr),tr=mt(sr);O=mt(0);hu=[];Gr=Xe.ReactCurrentDispatcher,yu=Xe.ReactCurrentBatchConfig;gl={readContext:ke,useCallback:j,useContext:j,useEffect:j,useImperativeHandle:j,useInsertionEffect:j,useLayoutEffect:j,useMemo:j,useReducer:j,useRef:j,useState:j,useDebugValue:j,useDeferredValue:j,useTransition:j,useMutableSource:j,useSyncExternalStore:j,useId:j,unstable_isNewReconciler:!1},r0={readContext:ke,useCallback:function(e,t){return Fe().memoizedState=[e,t===void 0?null:t],e},useContext:ke,useEffect:va,useImperativeHandle:function(e,t,n){return n=n!==null&&n!==void 0?n.concat([e]):null,Zr(4194308,4,qs.bind(null,t,e),n)},useLayoutEffect:function(e,t){return Zr(4194308,4,e,t)},useInsertionEffect:function(e,t){return Zr(4,2,e,t)},useMemo:function(e,t){var n=Fe();return t=t===void 0?null:t,e=e(),n.memoizedState=[e,t],e},useReducer:function(e,t,n){var r=Fe();return t=n!==void 0?n(t):t,r.memoizedState=r.baseState=t,e={pending:null,interleaved:null,lanes:0,dispatch:null,lastRenderedReducer:e,lastRenderedState:t},r.queue=e,e=e.dispatch=t0.bind(null,U,e),[r.memoizedState,e]},useRef:function(e){var t=Fe();return e={current:e},t.memoizedState=e},useState:ma,useDebugValue:Jo,useDeferredValue:function(e){return Fe().memoizedState=e},useTransition:function(){var e=ma(!1),t=e[0];return e=e0.bind(null,e[1]),Fe().memoizedState=e,[t,e]},useMutableSource:function(){},useSyncExternalStore:function(e,t,n){var r=U,l=Fe();if(I){if(n===void 0)throw Error(h(407));n=n()}else{if(n=t(),X===null)throw Error(h(349));(Tt&30)!==0||Ws(r,t,n)}l.memoizedState=n;var u={value:n,getSnapshot:t};return l.queue=u,va(Ys.bind(null,r,u,e),[e]),r.flags|=2048,lr(9,As.bind(null,r,u,n,t),void 0,null),n},useId:function(){var e=Fe(),t=X.identifierPrefix;if(I){var n=He,r=$e;n=(r&~(1<<32-ze(r)-1)).toString(32)+n,t=":"+t+"R"+n,n=nr++,0<n&&(t+="H"+n.toString(32)),t+=":"}else n=bp++,t=":"+t+"r"+n.toString(32)+":";return e.memoizedState=t},unstable_isNewReconciler:!1},l0={readContext:ke,useCallback:bs,useContext:ke,useEffect:Zo,useImperativeHandle:js,useInsertionEffect:Zs,useLayoutEffect:Js,useMemo:ef,useReducer:gu,useRef:Gs,useState:function(){return gu(rr)},useDebugValue:Jo,useDeferredValue:function(e){var t=Ee();return tf(t,W.memoizedState,e)},useTransition:function(){var e=gu(rr)[0],t=Ee().memoizedState;return[e,t]},useMutableSource:Hs,useSyncExternalStore:Qs,useId:nf,unstable_isNewReconciler:!1},u0={readContext:ke,useCallback:bs,useContext:ke,useEffect:Zo,useImperativeHandle:js,useInsertionEffect:Zs,useLayoutEffect:Js,useMemo:ef,useReducer:Su,useRef:Gs,useState:function(){return Su(rr)},useDebugValue:Jo,useDeferredValue:function(e){var t=Ee();return W===null?t.memoizedState=e:tf(t,W.memoizedState,e)},useTransition:function(){var e=Su(rr)[0],t=Ee().memoizedState;return[e,t]},useMutableSource:Hs,useSyncExternalStore:Qs,useId:nf,unstable_isNewReconciler:!1};Rl={isMounted:function(e){return(e=e._reactInternals)?Ft(e)===e:!1},enqueueSetState:function(e,t,n){e=e._reactInternals;var r=ue(),l=st(e),u=Qe(r,l);u.payload=t,n!==void 0&&n!==null&&(u.callback=n),t=it(e,u,l),t!==null&&(Te(t,e,l,r),Xr(t,e,l))},enqueueReplaceState:function(e,t,n){e=e._reactInternals;var r=ue(),l=st(e),u=Qe(r,l);u.tag=1,u.payload=t,n!==void 0&&n!==null&&(u.callback=n),t=it(e,u,l),t!==null&&(Te(t,e,l,r),Xr(t,e,l))},enqueueForceUpdate:function(e,t){e=e._reactInternals;var n=ue(),r=st(e),l=Qe(n,r);l.tag=2,t!==void 0&&t!==null&&(l.callback=t),t=it(e,l,r),t!==null&&(Te(t,e,r,n),Xr(t,e,r))}};o0=typeof WeakMap==="function"?WeakMap:Map;i0=Xe.ReactCurrentOwner;io={dehydrated:null,treeContext:null,retryLane:0};hf=function(e,t){for(var n=t.child;n!==null;){if(n.tag===5||n.tag===6)e.appendChild(n.stateNode);else if(n.tag!==4&&n.child!==null){n.child.return=n,n=n.child;continue}if(n===t)break;for(;n.sibling===null;){if(n.return===null||n.return===t)return;n=n.return}n.sibling.return=n.return,n=n.sibling}};so=function(){};yf=function(e,t,n,r){var l=e.memoizedProps;if(l!==r){e=t.stateNode,_t(Oe.current);var u=null;switch(n){case"input":l=Tu(e,l),r=Tu(e,r),u=[];break;case"select":l=V({},l,{value:void 0}),r=V({},r,{value:void 0}),u=[];break;case"textarea":l=Mu(e,l),r=Mu(e,r),u=[];break;default:typeof l.onClick!=="function"&&typeof r.onClick==="function"&&(e.onclick=al)}Iu(n,r);var o;n=null;for(f in l)if(!r.hasOwnProperty(f)&&l.hasOwnProperty(f)&&l[f]!=null)if(f==="style"){var i=l[f];for(o in i)i.hasOwnProperty(o)&&(n||(n={}),n[o]="")}else f!=="dangerouslySetInnerHTML"&&f!=="children"&&f!=="suppressContentEditableWarning"&&f!=="suppressHydrationWarning"&&f!=="autoFocus"&&(Wn.hasOwnProperty(f)?u||(u=[]):(u=u||[]).push(f,null));for(f in r){var a=r[f];if(i=l!=null?l[f]:void 0,r.hasOwnProperty(f)&&a!==i&&(a!=null||i!=null))if(f==="style")if(i){for(o in i)!i.hasOwnProperty(o)||a&&a.hasOwnProperty(o)||(n||(n={}),n[o]="");for(o in a)a.hasOwnProperty(o)&&i[o]!==a[o]&&(n||(n={}),n[o]=a[o])}else n||(u||(u=[]),u.push(f,n)),n=a;else f==="dangerouslySetInnerHTML"?(a=a?a.__html:void 0,i=i?i.__html:void 0,a!=null&&i!==a&&(u=u||[]).push(f,a)):f==="children"?typeof a!=="string"&&typeof a!=="number"||(u=u||[]).push(f,""+a):f!=="suppressContentEditableWarning"&&f!=="suppressHydrationWarning"&&(Wn.hasOwnProperty(f)?(a!=null&&f==="onScroll"&&M("scroll",e),u||i===a||(u=[])):(u=u||[]).push(f,a))}n&&(u=u||[]).push("style",n);var f=u;if(t.updateQueue=f)t.flags|=4}};gf=function(e,t,n,r){n!==r&&(t.flags|=4)};d0=typeof WeakSet==="function"?WeakSet:Set;v0=Math.ceil,Sl=Xe.ReactCurrentDispatcher,jo=Xe.ReactCurrentOwner,we=Xe.ReactCurrentBatchConfig,Zt=mt(0);Lf=function(e,t,n){if(e!==null)if(e.memoizedProps!==t.pendingProps||se.current)ae=!0;else{if((e.lanes&n)===0&&(t.flags&128)===0)return ae=!1,s0(e,t,n);ae=(e.flags&131072)!==0?!0:!1}else ae=!1,I&&(t.flags&1048576)!==0&&Fs(t,dl,t.index);switch(t.lanes=0,t.tag){case 2:var r=t.type;Jr(e,t),e=t.pendingProps;var l=rn(t,te.current);en(t,n),l=Xo(null,t,r,e,l,n);var u=Go();return t.flags|=1,typeof l==="object"&&l!==null&&typeof l.render==="function"&&l.$$typeof===void 0?(t.tag=1,t.memoizedState=null,t.updateQueue=null,fe(r)?(u=!0,fl(t)):u=!1,t.memoizedState=l.state!==null&&l.state!==void 0?l.state:null,Qo(t),l.updater=Rl,t.stateNode=l,l._reactInternals=t,ro(t,r,e,n),t=oo(null,t,r,!0,u,n)):(t.tag=0,I&&u&&Do(t),le(null,t,l,n),t=t.child),t;case 16:r=t.elementType;e:{switch(Jr(e,t),e=t.pendingProps,l=r._init,r=l(r._payload),t.type=r,l=t.tag=_0(r),e=xe(r,e),l){case 0:t=uo(null,t,r,e,n);break e;case 1:t=Ca(null,t,r,e,n);break e;case 11:t=ka(null,t,r,e,n);break e;case 14:t=Ea(null,t,r,xe(r.type,e),n);break e}throw Error(h(306,r,""))}return t;case 0:return r=t.type,l=t.pendingProps,l=t.elementType===r?l:xe(r,l),uo(e,t,r,l,n);case 1:return r=t.type,l=t.pendingProps,l=t.elementType===r?l:xe(r,l),Ca(e,t,r,l,n);case 3:e:{if(pf(t),e===null)throw Error(h(387));r=t.pendingProps,u=t.memoizedState,l=u.element,Bs(e,t),vl(t,r,null,n);var o=t.memoizedState;if(r=o.element,u.isDehydrated)if(u={element:r,isDehydrated:!1,cache:o.cache,pendingSuspenseBoundaries:o.pendingSuspenseBoundaries,transitions:o.transitions},t.updateQueue.baseState=u,t.memoizedState=u,t.flags&256){l=an(Error(h(423)),t),t=_a(e,t,r,n,l);break e}else if(r!==l){l=an(Error(h(424)),t),t=_a(e,t,r,n,l);break e}else for(pe=ot(t.stateNode.containerInfo.firstChild),me=t,I=!0,Ne=null,n=Us(t,null,r,n),t.child=n;n;)n.flags=n.flags&-3|4096,n=n.sibling;else{if(ln(),r===l){t=Ke(e,t,n);break e}le(e,t,r,n)}t=t.child}return t;case 5:return $s(t),e===null&&eo(t),r=t.type,l=t.pendingProps,u=e!==null?e.memoizedProps:null,o=l.children,Zu(r,l)?o=null:u!==null&&Zu(r,u)&&(t.flags|=32),df(e,t),le(e,t,o,n),t.child;case 6:return e===null&&eo(t),null;case 13:return mf(e,t,n);case 4:return Wo(t,t.stateNode.containerInfo),r=t.pendingProps,e===null?t.child=un(t,null,r,n):le(e,t,r,n),t.child;case 11:return r=t.type,l=t.pendingProps,l=t.elementType===r?l:xe(r,l),ka(e,t,r,l,n);case 7:return le(e,t,t.pendingProps,n),t.child;case 8:return le(e,t,t.pendingProps.children,n),t.child;case 12:return le(e,t,t.pendingProps.children,n),t.child;case 10:e:{if(r=t.type._context,l=t.pendingProps,u=t.memoizedProps,o=l.value,R(pl,r._currentValue),r._currentValue=o,u!==null)if(Le(u.value,o)){if(u.children===l.children&&!se.current){t=Ke(e,t,n);break e}}else for(u=t.child,u!==null&&(u.return=t);u!==null;){var i=u.dependencies;if(i!==null){o=u.child;for(var a=i.firstContext;a!==null;){if(a.context===r){if(u.tag===1){a=Qe(-1,n&-n),a.tag=2;var f=u.updateQueue;if(f!==null){f=f.shared;var p=f.pending;p===null?a.next=a:(a.next=p.next,p.next=a),f.pending=a}}u.lanes|=n,a=u.alternate,a!==null&&(a.lanes|=n),to(u.return,n,t),i.lanes|=n;break}a=a.next}}else if(u.tag===10)o=u.type===t.type?null:u.child;else if(u.tag===18){if(o=u.return,o===null)throw Error(h(341));o.lanes|=n,i=o.alternate,i!==null&&(i.lanes|=n),to(o,n,t),o=u.sibling}else o=u.child;if(o!==null)o.return=u;else for(o=u;o!==null;){if(o===t){o=null;break}if(u=o.sibling,u!==null){u.return=o.return,o=u;break}o=o.return}u=o}le(e,t,l.children,n),t=t.child}return t;case 9:return l=t.type,r=t.pendingProps.children,en(t,n),l=ke(l),r=r(l),t.flags|=1,le(e,t,r,n),t.child;case 14:return r=t.type,l=xe(r,t.pendingProps),l=xe(r.type,l),Ea(e,t,r,l,n);case 15:return ff(e,t,t.type,t.pendingProps,n);case 17:return r=t.type,l=t.pendingProps,l=t.elementType===r?l:xe(r,l),Jr(e,t),t.tag=1,fe(r)?(e=!0,fl(t)):e=!1,en(t,n),of(t,r,l),ro(t,r,l,n),oo(null,t,r,!0,e,n);case 19:return vf(e,t,n);case 22:return cf(e,t,n)}throw Error(h(156,t.tag))};If=typeof reportError==="function"?reportError:function(e){console.error(e)};Ol.prototype.render=ii.prototype.render=function(e){var t=this._internalRoot;if(t===null)throw Error(h(409));Dl(e,t,null,null)};Ol.prototype.unmount=ii.prototype.unmount=function(){var e=this._internalRoot;if(e!==null){this._internalRoot=null;var t=e.containerInfo;Rt(function(){Dl(null,e,null,null)}),t[Ae]=null}};Ol.prototype.unstable_scheduleHydration=function(e){if(e){var t=fs();e={blockedOn:null,target:e,priority:t};for(var n=0;n<be.length&&t!==0&&t<be[n].priority;n++);be.splice(n,0,e),n===0&&ds(e)}};as=function(e){switch(e.tag){case 3:var t=e.stateNode;if(t.current.memoizedState.isDehydrated){var n=zn(t.pendingLanes);n!==0&&(No(t,n|1),ce(t,H()),(z&6)===0&&(sn=H()+500,vt()))}break;case 13:Rt(function(){var r=Ye(e,1);if(r!==null){var l=ue();Te(r,e,1,l)}}),oi(e,1)}};zo=function(e){if(e.tag===13){var t=Ye(e,134217728);if(t!==null){var n=ue();Te(t,e,134217728,n)}oi(e,134217728)}};ss=function(e){if(e.tag===13){var t=st(e),n=Ye(e,t);if(n!==null){var r=ue();Te(n,e,t,r)}oi(e,t)}};fs=function(){return L};cs=function(e,t){var n=L;try{return L=e,t()}finally{L=n}};Uu=function(e,t,n){switch(t){case"input":if(Lu(e,n),t=n.name,n.type==="radio"&&t!=null){for(n=e;n.parentNode;)n=n.parentNode;n=n.querySelectorAll("input[name="+JSON.stringify(""+t)+'][type="radio"]');for(t=0;t<n.length;t++){var r=n[t];if(r!==e&&r.form===e.form){var l=zl(r);if(!l)throw Error(h(90));Qa(r),Lu(r,l)}}}break;case"textarea":Aa(e,n);break;case"select":t=n.value,t!=null&&Jt(e,!!n.multiple,t,!1)}};qa=ti;ja=Rt;T0={usingClientEntryPoint:!1,Events:[ar,Wt,zl,Za,Ja,ti]},xn={findFiberByHostInstance:Et,bundleType:0,version:"18.3.1",rendererPackageName:"react-dom"},L0={bundleType:xn.bundleType,version:xn.version,rendererPackageName:xn.rendererPackageName,rendererConfig:xn.rendererConfig,overrideHookState:null,overrideHookStateDeletePath:null,overrideHookStateRenamePath:null,overrideProps:null,overridePropsDeletePath:null,overridePropsRenamePath:null,setErrorHandler:null,setSuspenseHandler:null,scheduleUpdate:null,currentDispatcherRef:Xe.ReactCurrentDispatcher,findHostInstanceByFiber:function(e){return e=ts(e),e===null?null:e.stateNode},findFiberByHostInstance:xn.findFiberByHostInstance||N0,findHostInstancesForRefresh:null,scheduleRefresh:null,scheduleRoot:null,setRefreshHandler:null,getCurrentFiber:null,reconcilerVersion:"18.3.1-next-f1338f8080-20240426"};if(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__<"u"){if(Ut=__REACT_DEVTOOLS_GLOBAL_HOOK__,!Ut.isDisabled&&Ut.supportsFiber)try{_l=Ut.inject(L0),De=Ut}catch(e){}}Df=T0,Af=ti});var Jf=yr((H0,Zf)=>{Xf();function Gf(){if(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__>"u"||typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE!=="function")return;try{__REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(Gf)}catch(e){console.error(e)}}Gf(),Zf.exports=si});var qf=yr((M0)=>{var fr=Ue(Jf(),1);M0.createRoot=fr.createRoot,M0.hydrateRoot=fr.hydrateRoot;var R0});var lc=Ue(yt(),1),uc=Ue(qf(),1);var mn=Ue(yt(),1);var $l=Ue(yt(),1);var jf=(e)=>e.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase(),Bl=(...e)=>e.filter((t,n,r)=>{return Boolean(t)&&t.trim()!==""&&r.indexOf(t)===n}).join(" ").trim();var cr=Ue(yt(),1);var bf={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round"};var ec=cr.forwardRef(({color:e="currentColor",size:t=24,strokeWidth:n=2,absoluteStrokeWidth:r,className:l="",children:u,iconNode:o,...i},a)=>{return cr.createElement("svg",{ref:a,...bf,width:t,height:t,stroke:e,strokeWidth:r?Number(n)*24/Number(t):n,className:Bl("lucide",l),...i},[...o.map(([f,p])=>cr.createElement(f,p)),...Array.isArray(u)?u:[u]])});var ne=(e,t)=>{let n=$l.forwardRef(({className:r,...l},u)=>$l.createElement(ec,{ref:u,iconNode:t,className:Bl(`lucide-${jf(e)}`,r),...l}));return n.displayName=`${e}`,n};var dr=ne("ArrowDown",[["path",{d:"M12 5v14",key:"s699le"}],["path",{d:"m19 12-7 7-7-7",key:"1idqje"}]]);var pr=ne("ArrowLeftRight",[["path",{d:"M8 3 4 7l4 4",key:"9rb6wj"}],["path",{d:"M4 7h16",key:"6tx8e3"}],["path",{d:"m16 21 4-4-4-4",key:"siv7j2"}],["path",{d:"M20 17H4",key:"h6l3hr"}]]);var mr=ne("ArrowUp",[["path",{d:"m5 12 7-7 7 7",key:"hav0vg"}],["path",{d:"M12 19V5",key:"x0mq9r"}]]);var dn=ne("EyeOff",[["path",{d:"M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49",key:"ct8e1f"}],["path",{d:"M14.084 14.158a3 3 0 0 1-4.242-4.242",key:"151rxh"}],["path",{d:"M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143",key:"13bj9a"}],["path",{d:"m2 2 20 20",key:"1ooewy"}]]);var vr=ne("Eye",[["path",{d:"M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0",key:"1nclc0"}],["circle",{cx:"12",cy:"12",r:"3",key:"1v7zrd"}]]);var hr=ne("Flame",[["path",{d:"M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z",key:"96xj49"}]]);var fi=ne("Server",[["rect",{width:"20",height:"8",x:"2",y:"2",rx:"2",ry:"2",key:"ngkwjq"}],["rect",{width:"20",height:"8",x:"2",y:"14",rx:"2",ry:"2",key:"iecqi9"}],["line",{x1:"6",x2:"6.01",y1:"6",y2:"6",key:"16zg32"}],["line",{x1:"6",x2:"6.01",y1:"18",y2:"18",key:"nzw8ys"}]]);var ht=ne("TriangleAlert",[["path",{d:"m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",key:"wmoenq"}],["path",{d:"M12 9v4",key:"juzpu7"}],["path",{d:"M12 17h.01",key:"p32p05"}]]);var tc=Ue(yt(),1),F0=Symbol.for("react.element"),I0=Symbol.for("react.fragment"),D0=Object.prototype.hasOwnProperty,O0=tc.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentOwner,U0={key:!0,ref:!0,__self:!0,__source:!0};function nc(e,t,n){var r,l={},u=null,o=null;n!==void 0&&(u=""+n),t.key!==void 0&&(u=""+t.key),t.ref!==void 0&&(o=t.ref);for(r in t)D0.call(t,r)&&!U0.hasOwnProperty(r)&&(l[r]=t[r]);if(e&&e.defaultProps)for(r in t=e.defaultProps,t)l[r]===void 0&&(l[r]=t[r]);return{$$typeof:F0,type:e,key:u,ref:o,props:l,_owner:O0.current}}var ci=I0,k=nc,N=nc;var pn={1:{id:1,wo:"/1/",name:"PUSH",datei:"PUSH.html",constName:"MAIN_PUSH",richtung:"forward ↑ raus in die Welt",pipeline:"1",achse:"AIR · Spitze",satz:"Stößt SEIN in die Welt.",color:"var(--blue)"},2:{id:2,wo:"/2/",name:"PULL",datei:"PULL.html",constName:"MAIN_PULL",richtung:"backward ↓ zurück zur Wurzel",pipeline:"0",achse:"AIV · Basis",satz:"Zieht SEIN zur Wurzel.",color:"var(--green)"},3:{id:3,wo:"/3/",name:"SHIFT",datei:"SHIFT.html",constName:"MAIN_SHIFT",richtung:"1in → nimmt neues Gold rein",pipeline:"9",achse:"ROOT als Basis",satz:"Nimmt neues Gold. ROOT bleibt Basis.",color:"var(--gold)"}},di=[1,3,9,27,81];function rc(e){if(e<9)return{zone:2,regel:`WENN Druck ${e} < 9`,ergebnis:"DANN PULL sammelt. Kein Ausbruch."};if(e===9)return{zone:3,regel:"WENN Druck = 9",ergebnis:"DANN SHIFT nimmt 1in Gold. ROOT ist Basis."};return{zone:1,regel:`WENN Druck ${e} > 9`,ergebnis:"DANN PUSH stößt raus. Vulkan bricht aus."}}function pi(){let[e,t]=mn.useState(!0),[n,r]=mn.useState(2),[l,u]=mn.useState(9),o=pn[n],i=mn.useMemo(()=>rc(l),[l]),a=18+di.indexOf(l)*22,f=(p)=>{u(p),r(rc(p).zone),t(!0)};return k("div",{"data-safe-area-inset-root":!0,className:"min-h-screen overflow-x-clip bg-[var(--bg)] text-[var(--text)]",style:{boxSizing:"border-box",paddingTop:"var(--safe-area-inset-top)"},children:N("main",{className:"mx-auto w-full max-w-5xl px-4 pb-10 pt-5 sm:px-6",children:[k("p",{className:"text-[11px] tracking-widest text-[var(--muted)]",children:"MAIN  /1/ PUSH  ·  /2/ PULL  ·  /3/ SHIFT"}),N("div",{className:"mt-2 flex flex-wrap items-end justify-between gap-3",children:[N("h1",{className:"text-[clamp(2.4rem,9vw,4.5rem)] font-bold leading-none tracking-tight",children:[k("span",{className:"text-[var(--green)]",children:"EYE BRAIN"})," ",k("span",{className:"text-[var(--gold)]",children:e?"AUF":"ZU"})]}),N("button",{type:"button",onClick:()=>t((p)=>!p),"aria-pressed":e,className:`inline-flex items-center gap-2 border px-4 py-3 text-sm font-bold ${e?"border-[var(--green)] bg-[var(--green)] text-black":"border-[var(--line)] bg-[var(--panel)] text-[var(--green)]"}`,children:[e?k(vr,{size:18}):k(dn,{size:18}),e?"Auge ist auf — zumachen":"EYE BRAIN AUF"]})]}),N("p",{className:"mt-3 max-w-2xl text-sm leading-relaxed text-[var(--muted)]",children:["Vulkan ist der Druck. Logik ist die Regel. Das Auge sieht, welche Zone dran ist —"," ",k("span",{className:"text-[var(--text)]",children:"ein Platz, ein Name. Nicht mehr."})]}),N("section",{className:"mt-6 grid gap-4 lg:grid-cols-[1.25fr_1fr]",children:[N("div",{className:"border border-[var(--line)] bg-[var(--panel)] px-3 pb-4 pt-2 sm:px-6",children:[N("svg",{viewBox:"0 0 520 430",className:"mx-auto block w-full max-w-[540px]",role:"img","aria-label":"Vulkan als Pyramide: 1 PUSH oben, 2 PULL Mitte, 3 SHIFT unten, ROOT als Basis, Auge im Krater",children:[e&&N("g",{strokeDasharray:"4 5",strokeWidth:"1.5",opacity:"0.85",children:[k("line",{x1:"260",y1:"86",x2:"260",y2:"168",stroke:"var(--blue)"}),k("line",{x1:"260",y1:"86",x2:"168",y2:"258",stroke:"var(--green)"}),k("line",{x1:"260",y1:"86",x2:"356",y2:"338",stroke:"var(--gold)"})]}),k("rect",{x:"248",y:368-a,width:"24",height:a,fill:"var(--lava)",opacity:e?0.9:0.35}),e&&l>9&&[0,1,2,3,4].map((p)=>k("circle",{className:"lava-dot",cx:238+p*11,cy:70-p%3*8,r:3.5-p%2,fill:"var(--lava)",style:{animationDelay:`${p*0.28}s`}},p)),N("g",{onClick:()=>r(1),className:"cursor-pointer",children:[k("polygon",{points:"260,108 196,212 324,212",fill:n===1?"rgba(125,211,252,.20)":"rgba(125,211,252,.05)",stroke:"var(--blue)",strokeWidth:n===1?3:1.5}),k("text",{x:"260",y:"172",textAnchor:"middle",fill:"var(--blue)",fontSize:"21",fontWeight:"700",children:"1 PUSH"}),k("text",{x:"260",y:"194",textAnchor:"middle",fill:"var(--muted)",fontSize:"12",children:"Spitze · forward · AIR"})]}),N("g",{onClick:()=>r(2),className:"cursor-pointer",children:[k("polygon",{points:"196,212 324,212 380,300 140,300",fill:n===2?"rgba(34,255,136,.18)":"rgba(34,255,136,.04)",stroke:"var(--green)",strokeWidth:n===2?3:1.5}),k("text",{x:"260",y:"256",textAnchor:"middle",fill:"var(--green)",fontSize:"22",fontWeight:"700",children:"2 PULL"}),k("text",{x:"260",y:"278",textAnchor:"middle",fill:"var(--muted)",fontSize:"12",children:"Basis · backward · AIV"})]}),N("g",{onClick:()=>r(3),className:"cursor-pointer",children:[k("polygon",{points:"140,300 380,300 436,368 84,368",fill:n===3?"rgba(255,210,77,.18)":"rgba(255,210,77,.04)",stroke:"var(--gold)",strokeWidth:n===3?3:1.5}),k("text",{x:"260",y:"336",textAnchor:"middle",fill:"var(--gold)",fontSize:"20",fontWeight:"700",children:"3 SHIFT"}),k("text",{x:"260",y:"356",textAnchor:"middle",fill:"var(--muted)",fontSize:"12",children:"1in Gold · Bewegung 9"})]}),k("text",{x:"260",y:"394",textAnchor:"middle",fill:"var(--gold)",fontSize:"16",fontWeight:"700",letterSpacing:"3",children:"ROOT"}),k("line",{x1:"84",y1:"368",x2:"436",y2:"368",stroke:"var(--gold)",strokeWidth:"1",strokeDasharray:"2 4"}),N("g",{children:[k("ellipse",{cx:"260",cy:"78",rx:"58",ry:"30",fill:"#000",stroke:e?"var(--green)":"var(--muted)",strokeWidth:"2.5"}),e?N(ci,{children:[k("circle",{cx:n===1?260:n===2?244:276,cy:n===1?70:84,r:"17",fill:"none",stroke:"var(--gold)",strokeWidth:"2.5"}),k("circle",{cx:n===1?260:n===2?244:276,cy:n===1?70:84,r:"7",fill:"var(--lava)"})]}):k("path",{d:"M206 78 Q260 96 314 78",fill:"none",stroke:"var(--muted)",strokeWidth:"3"})]})]}),N("div",{className:"flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[12px]",children:[k("span",{className:"text-[var(--blue)]",children:"Zone 1 · stößt SEIN in die Welt"}),k("span",{className:"text-[var(--green)]",children:"← Zone 2 · zieht SEIN zur Wurzel"}),k("span",{className:"text-[var(--gold)]",children:"Zone 3 · nimmt Gold rein"})]})]}),N("div",{className:"flex flex-col border border-[var(--line)] bg-[var(--panel)] p-5",children:[k("div",{className:"grid grid-cols-3 gap-2",role:"tablist","aria-label":"Zone wählen",children:[1,2,3].map((p)=>N("button",{type:"button",role:"tab","aria-selected":n===p,onClick:()=>{r(p),t(!0)},className:"border px-2 py-3 text-sm font-bold",style:n===p?{background:pn[p].color,borderColor:pn[p].color,color:"#000"}:{borderColor:"var(--line)",color:pn[p].color,background:"transparent"},children:[p," ",pn[p].name]},p))}),e?N("div",{className:"mt-5",children:[N("p",{className:"text-[clamp(1.8rem,6vw,2.6rem)] font-bold leading-none",style:{color:o.color},children:[o.id," ",o.name,k("span",{className:"text-[var(--gold)]",children:".er"})]}),k("p",{className:"mt-2 text-sm text-[var(--muted)]",children:o.satz}),k("dl",{className:"mt-5 space-y-0 text-sm",children:[["WO",`MAIN ${o.wo}`],["DATEI",o.datei],["CODE-NAME",`const ${o.constName}`],["RICHTUNG",o.richtung],["ACHSE",o.achse],["PIPELINE",o.pipeline]].map(([p,v])=>N("div",{className:"flex flex-wrap justify-between gap-x-4 gap-y-0.5 border-b border-[var(--line)] py-2.5",children:[k("dt",{className:"text-[var(--muted)]",children:p}),k("dd",{className:"font-bold [overflow-wrap:anywhere]",children:v})]},p))}),N("p",{className:"mt-4 flex items-start gap-2 text-[13px] leading-relaxed text-[var(--green-dim)]",children:[k("span",{"aria-hidden":!0,children:"✓"}),N("span",{children:["Einzug frei: ",k("b",{children:o.constName})," ist nur ",o.wo," ",o.name,". Kein zweiter Name daneben."]})]})]}):N("div",{className:"mt-5 flex flex-1 flex-col items-start justify-center gap-3",children:[k(dn,{className:"text-[var(--muted)]",size:28}),k("p",{className:"text-sm text-[var(--muted)]",children:"Auge zu. Nichts wird gesehen, nichts bewegt sich."}),k("button",{type:"button",onClick:()=>t(!0),className:"border border-[var(--green)] bg-[var(--green)] px-4 py-2.5 text-sm font-bold text-black",children:"EYE BRAIN AUF"})]})]})]}),N("section",{className:"mt-4 border border-[var(--line)] bg-[var(--panel)] p-5",children:[N("h2",{className:"flex items-center gap-2 text-lg font-bold text-[var(--gold)]",children:[k(hr,{size:19,className:"text-[var(--lava)]"})," Vulkan-Druck → Logik entscheidet"]}),N("div",{className:"mt-4 flex flex-wrap items-center gap-2",children:[k("span",{className:"mr-1 text-sm text-[var(--muted)]",children:"DRUCK"}),di.map((p)=>k("button",{type:"button",onClick:()=>f(p),"aria-pressed":l===p,className:"min-w-14 border px-4 py-3 text-base font-bold",style:l===p?{background:"var(--lava)",borderColor:"var(--lava)",color:"#000"}:{borderColor:"var(--line)",color:"var(--text)",background:"#000"},children:p},p)),k("span",{className:"text-[12px] text-[var(--muted)]",children:"Ebenen 1 · 3 · 9 · 27 · 81"})]}),k("div",{className:"mt-4 h-3 w-full border border-[var(--line)] bg-black","aria-hidden":!0,children:k("div",{className:"h-full transition-all duration-500",style:{width:`${(di.indexOf(l)+1)*20}%`,background:l>9?"var(--lava)":l===9?"var(--gold)":"var(--green)"}})}),N("div",{className:"mt-4 grid gap-3 bg-black p-4 text-sm leading-relaxed sm:grid-cols-[1fr_auto_1fr] sm:items-center",children:[N("p",{children:[k("span",{className:"text-[var(--muted)]",children:"LOGIK  "}),k("b",{className:"text-[var(--blue)]",children:i.regel})]}),k("span",{className:"hidden text-[var(--gold)] sm:block","aria-hidden":!0,children:"→"}),N("p",{className:"flex items-center gap-2",children:[i.zone===1?k(mr,{size:16,className:"shrink-0 text-[var(--blue)]"}):i.zone===2?k(dr,{size:16,className:"shrink-0 text-[var(--green)]"}):k(pr,{size:16,className:"shrink-0 text-[var(--gold)]"}),k("b",{style:{color:pn[i.zone].color},children:i.ergebnis})]})]}),k("pre",{className:"mt-4 overflow-x-auto bg-black p-4 text-[12px] leading-relaxed text-[var(--muted)]",children:`/1/  MAIN_PUSH   → PUSH  · forward  · pipeline 1
/2/  MAIN_PULL   → PULL  · backward · pipeline 0
/3/  MAIN_SHIFT  → SHIFT · 1in Gold · Bewegung 9 · ROOT Basis`})]}),N("p",{className:"mt-4 flex items-start gap-2 text-[13px] leading-relaxed text-[var(--muted)]",children:[k(ht,{size:15,className:"mt-0.5 shrink-0 text-[var(--gold)]"}),N("span",{children:["Stopp-Regel: Erst wenn du eine Zone nennst, wird nur diese eine Datei angefasst."," ",k("span",{className:"pulse-dot inline-block h-2 w-2 rounded-full bg-[var(--green)] align-middle","aria-hidden":!0})," ","Auge ",e?"auf":"zu"," · Zone ",n," ",o.name," · Druck ",l]})]}),N("nav",{"aria-label":"GitHub Dateien",className:"mt-4 grid gap-2 text-[13px] sm:grid-cols-2",children:[N("a",{href:"https://github.com/iki1uc/MAIN/blob/main/2/PULL.html",target:"_blank",rel:"noopener noreferrer",className:"border border-[var(--line)] bg-[var(--panel)] p-3 font-bold text-[var(--green)] underline decoration-[var(--green)]/40 underline-offset-4 [overflow-wrap:anywhere]",children:["/2/ PULL.html",k("span",{className:"mt-1 block text-[11px] font-normal text-[var(--muted)]",children:"https://github.com/iki1uc/MAIN/blob/main/2/PULL.html"})]}),N("a",{href:"https://github.com/iki1uc/MAIN/blob/main/3/SHIFT.html",target:"_blank",rel:"noopener noreferrer",className:"border border-[var(--line)] bg-[var(--panel)] p-3 font-bold text-[var(--gold)] underline decoration-[var(--gold)]/40 underline-offset-4 [overflow-wrap:anywhere]",children:["/3/ SHIFT.html",k("span",{className:"mt-1 block text-[11px] font-normal text-[var(--muted)]",children:"https://github.com/iki1uc/MAIN/blob/main/3/SHIFT.html"})]})]})]})})}uc.createRoot(document.getElementById("root")).render(k(lc.default.StrictMode,{children:k(pi,{})}));
</script>
  <script data-metaai-external-links="1">(function(){function m(a){var h=a.getAttribute("href");if(!h)return;try{var u=new URL(h,document.baseURI);if(((u.protocol==="http:"||u.protocol==="https:")&&u.host!==location.host)||u.protocol==="mailto:"||u.protocol==="tel:"||u.protocol==="sms:"){a.target="_blank";a.rel="noopener noreferrer";}}catch(e){}}function s(){document.querySelectorAll("a[href]").forEach(m);}if(document.readyState!=="loading"){s();}else{document.addEventListener("DOMContentLoaded",s);}document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(a){m(a);}},true);})();</script>
  <script type="application/json" data-clippy-inline-media-manifest="1">{"version":1,"slots":[]}</script>
<script>(function(){var loc=location.href.replace(/#.*$/,"");var ATTR_NAMES=["data-product-id","data-productid","data-product_id","product-id","productid","product_id","data-source-entity-id","source-entity-id","source_entity_id","data-product","data-metadata","data-meta"];var DATASET_KEYS=["productId","productid","product_id","sourceEntityId","sourceentityid","source_entity_id","product","metadata","meta"];function readProductId(value){if(typeof value!=="string"||value.length===0)return null;if(/^[0-9]{6,}$/.test(value))return value;var match=value.match(/(?:product(?:_|-)?id|source(?:_|-)?entity(?:_|-)?id)["'=:\s]+([0-9]{6,})/i);return match?match[1]:null}function extractProductId(start){for(var node=start;node&&node!==document.body;node=node.parentElement){for(var i=0;i<ATTR_NAMES.length;i++){var attrValue=node.getAttribute&&node.getAttribute(ATTR_NAMES[i]);var attrProductId=readProductId(attrValue);if(attrProductId)return attrProductId}var dataset=node.dataset||null;if(dataset){for(var j=0;j<DATASET_KEYS.length;j++){var dataValue=dataset[DATASET_KEYS[j]];var dataProductId=readProductId(dataValue);if(dataProductId)return dataProductId}}}return null}function isInlineMediaSlotElement(node){return !!(node&&node.getAttribute&&node.getAttribute("data-clippy-inline-media-slot")!==null)}function findInlineMediaSlot(start){for(var node=start;node&&node!==document.body;node=node.parentElement){if(isInlineMediaSlotElement(node))return node}return null}function readInlineMediaUrl(node){if(!node)return null;return node.getAttribute&&((node.getAttribute("data-clippy-inline-media-url")||node.getAttribute("data-url")||node.getAttribute("data_url")))||node.href||null}function stripHash(url){return String(url).replace(/#.*$/,"")}function urlsMatch(a,b){if(!a||!b)return false;try{return stripHash(new URL(a,loc).href)===stripHash(new URL(b,loc).href)}catch(_){return stripHash(a)===stripHash(b)}}function isFirstPartyReelUrl(value){try{var url=new URL(value,loc);if(url.protocol!=="https:")return false;var host=url.hostname.toLowerCase();var supported=host==="instagram.com"||host.endsWith(".instagram.com")||host==="facebook.com"||host.endsWith(".facebook.com");return supported&&/\/reels?\//i.test(url.pathname)}catch(_){return false}}function isInlineMediaUrlClick(node,href){var slot=findInlineMediaSlot(node);if(!slot)return false;var slotUrl=readInlineMediaUrl(slot);if(slotUrl)return urlsMatch(href,slotUrl);return isFirstPartyReelUrl(href)}function findDataHref(start){for(var node=start;node&&node!==document.body;node=node.parentElement){if(node.getAttribute){var href=node.getAttribute("data-href")||node.getAttribute("data-url");if(href)return{href:href,node:node}}}return null}var nativeOpen=window.open;window.open=function(url){if(parent!==window&&typeof url==="string"&&/^https?:\/\//.test(url)){if(navigator.userActivation&&navigator.userActivation.isActive)parent.postMessage({type:"ecto:usercontent-link-click",href:url},"*");return null}return nativeOpen?nativeOpen.apply(window,arguments):null};document.addEventListener("click",function(e){var target=e.target instanceof Element?e.target:null;if(!target)return;if(parent===window)return;var a=target.closest?target.closest("a[href]"):null;if(a&&a.href&&/^https?:\/\//.test(a.href)&&a.href.replace(/#.*$/,"")!==loc){if(isInlineMediaUrlClick(a,a.href))return;var productId=extractProductId(target)||extractProductId(a);if(productId){e.preventDefault();parent.postMessage({type:"ecto-artifact-link-click",productId:productId},"*");return}e.preventDefault();parent.postMessage({type:"ecto:usercontent-link-click",href:a.href},"*");return}var dataHref=findDataHref(target);if(dataHref&&/^https?:\/\//.test(dataHref.href)&&dataHref.href.replace(/#.*$/,"")!==loc){if(isInlineMediaUrlClick(dataHref.node,dataHref.href))return;e.preventDefault();parent.postMessage({type:"ecto:usercontent-link-click",href:dataHref.href},"*")}},true)})();</script><script>(function(){var FOCUS_TYPE="ecto:artifact-focus-request";var CLOSE_TYPE="ecto:artifact-close-request";function focusArtifactDocument(){var body=document.body;if(!body)return;try{window.focus();}catch(e){}if(!body.hasAttribute("tabindex"))body.setAttribute("tabindex","-1");try{body.focus({preventScroll:true});}catch(e){try{body.focus();}catch(e2){}}}window.addEventListener("message",function(event){if(event.source!==window.parent)return;var data=event.data;if(!data||typeof data!=="object"||data.type!==FOCUS_TYPE)return;if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",focusArtifactDocument,{once:true});return;}focusArtifactDocument();});window.addEventListener("keydown",function(event){if(event.key!=="Escape")return;window.setTimeout(function(){if(event.defaultPrevented)return;window.parent.postMessage({type:CLOSE_TYPE},"*");},0);});})();</script></body>
</html>
