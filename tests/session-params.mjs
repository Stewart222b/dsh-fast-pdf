// Regression cover for the hub-token failure in issue #1.
//
// A host that recognises the page by a token in its own URL (dsh-hub's
// `?token=`) decorates the requests its injected script can reach, but
// `import()` and `new Worker()` take no request headers. The token therefore
// has to ride on the URL itself — and two things quietly drop it:
//
//   1. resolving a *relative* specifier (`import "./pdf.mjs"`) discards the
//      referrer's query string, and
//   2. pdf.js builds cMap/font/wasm URLs by plain string concatenation,
//      `${baseUrl}${filename}`, so a query on a *directory* URL lands in the
//      middle of the file name.
//
// These checks pin the shape that survives both, and pin that a deployment
// with no session parameters is byte-for-byte unchanged.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLIC = join(ROOT, "public");

let failures = 0;
/** @param name - what the check proves; @param fn - the check. */
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL ${name}\n       ${error.message}`);
  }
}

/**
 * Mount the client half so its effects run, and return the `<link href>` values it appended.
 * @param pageHref - the page URL the host served.
 */
function linkedStylesheets(pageHref) {
  const links = [];
  let captured;
  const element = () => ({ dataset: {}, remove() {}, href: "" });
  globalThis.window = { __ModuleLoader__: { load: (m) => { captured = m; } } };
  globalThis.document = {
    baseURI: pageHref,
    // `applyStyles` appends both sheets in one call.
    head: { append: (...nodes) => links.push(...nodes) },
    createElement: element,
  };
  globalThis.location = { href: pageHref };
  new Function(readFileSync(join(ROOT, "client.js"), "utf8"))();
  const mod = captured.factory(() => ({
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Component: class {},
    useRef: (value) => ({ current: value }),
    useState: (value) => [value, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (fn) => fn,
  }));
  const ctx = {
    effect: (fn) => { const dispose = fn(); return typeof dispose === "function" ? dispose : () => {}; },
    locale: { bind: () => (key) => key, register: () => () => {} },
    documentPreviews: { register: () => () => {} },
    slots: { inject: (_name, fn) => fn(), register: () => () => {} },
  };
  mod.apply(ctx);
  return links;
}

console.log("session parameters on asset URLs");

/**
 * Evaluate the client's own URL helpers in isolation.
 *
 * They live inside the factory closure, so the observable route is to lift the
 * exact source out and run it — a stub would only prove what the stub does.
 * @param pageHref - the page URL the host served.
 */
function urlHelpers(pageHref) {
  const source = readFileSync(join(ROOT, "client.js"), "utf8");
  const lift = (from, to) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to);
    assert.ok(start > 0 && end > start, `the URL helpers must still be where this test lifts them from (${from})`);
    return source.slice(start, end);
  };
  // `moduleAssetUrl` sits beside the revision; `assetUrl` lives further down.
  const session = lift("let sessionParamsCache;", "let viewerModule;");
  const assetStart = source.indexOf("function assetUrl(path, base) {");
  assert.ok(assetStart > 0, "assetUrl must still be where this test lifts it from");
  const assetEnd = source.indexOf("\n    }", assetStart) + "\n    }".length;
  const asset = source.slice(assetStart, assetEnd);
  const factory = new Function(
    "document",
    `const ASSET_DIR = "fast-pdf/";
     let moduleRevision = "rev1";
     ${session}
     ${asset}
     return { assetUrl, moduleAssetUrl, sessionParams };`,
  );
  return factory({ baseURI: pageHref });
}

await check("the hub token reaches the module URL the client imports", async () => {
  // The page is the only place the token exists; everything the pane loads
  // lazily has to be asked for with it, or the host answers with its login page.
  const page = "https://hub.example:3080/?token=tab-abc123";
  globalThis.location = { href: page };
  const { moduleAssetUrl } = urlHelpers(page);
  const url = new URL(moduleAssetUrl("viewer.mjs", page));
  assert.equal(url.searchParams.get("token"), "tab-abc123",
    "the lazy module import must carry the page's token, or import() sends only a cookie");
  assert.equal(url.pathname, "/fast-pdf/viewer.mjs", "and it must still be the renderer");
  assert.equal(url.searchParams.get("plugin-rev"), "rev1", "cache-busting is unchanged");
});

await check("the token also reaches the stylesheets and route fetches", async () => {
  const page = "https://hub.example:3080/?token=tab-abc123";
  globalThis.location = { href: page };
  const { assetUrl } = urlHelpers(page);
  // `<link>` and the `fetch` calls share `assetUrl`; a `<link>` is not one of
  // the requests a host's injected script decorates either.
  const sheet = new URL(assetUrl("pdf_viewer.css", page));
  assert.equal(sheet.searchParams.get("token"), "tab-abc123");
  assert.equal(sheet.pathname, "/fast-pdf/pdf_viewer.css");
});

await check("a page with no session parameters produces byte-identical URLs", async () => {
  // The desktop shell and a direct single-user connection have no token, and
  // their asset URLs must not gain even an empty `?`.
  const page = "http://127.0.0.1:52858/";
  globalThis.location = { href: page };
  const { assetUrl, moduleAssetUrl } = urlHelpers(page);
  assert.equal(assetUrl("pdf_viewer.css", page), "http://127.0.0.1:52858/fast-pdf/pdf_viewer.css",
    "a deployment without a session must keep the exact URL it had");
  assert.equal(moduleAssetUrl("viewer.mjs", page), "http://127.0.0.1:52858/fast-pdf/viewer.mjs?plugin-rev=rev1",
    "and the module URL keeps only its own cache-busting");
});

await check("both stylesheets reach the page, still in pdf.js-first order", async () => {
  const links = linkedStylesheets("https://hub.example:3080/?token=tab-abc123");
  assert.equal(links.length, 2, "pdf.js's sheet and this plugin's sheet");
  // pdf.js's text-layer rules decide where every span sits; ours only overrides
  // the page box, so the order is not cosmetic.
  assert.match(links[0].href, /pdf_viewer\.css/u);
  assert.match(links[1].href, /\/viewer\.css/u);
  for (const link of links) {
    assert.match(link.href, /token=tab-abc123/u, "a <link> is not decorated by the host's injected script");
  }
});

await check("plugin-rev is not mistaken for a session parameter", async () => {
  // The host puts its own `plugin-*` parameters on the page for cache-busting.
  // Forwarding those would tell the host this plugin lives at another plugin's
  // revision, and they are not identity, so they must not be copied across.
  const page = "https://hub.example:3080/?token=t1&plugin-rev=zzz";
  globalThis.location = { href: page };
  const { assetUrl, moduleAssetUrl } = urlHelpers(page);
  const sheet = new URL(assetUrl("viewer.css", page));
  assert.equal(sheet.searchParams.get("token"), "t1", "the real token still rides along");
  assert.equal(sheet.searchParams.get("plugin-rev"), null, "another plugin's revision must not be copied");
  const mod = new URL(moduleAssetUrl("viewer.mjs", page));
  assert.equal(mod.searchParams.get("plugin-rev"), "rev1", "this plugin's own revision wins");
});

await check("the transport fallback base still gets the page's token", async () => {
  // `loadViewer`/`loadHelper` retry against the host's published origin when the
  // page base fails. That retry is an import() too, so it needs the token just
  // as much as the first attempt did.
  const page = "https://hub.example:3080/session/abc?token=tab-abc123";
  globalThis.location = { href: page };
  const { moduleAssetUrl } = urlHelpers(page);
  const fallback = new URL(moduleAssetUrl("viewer.mjs", "https://hub.example:3080/"));
  assert.equal(fallback.origin, "https://hub.example:3080", "the fallback picks the transport origin");
  assert.equal(fallback.pathname, "/fast-pdf/viewer.mjs");
  assert.equal(fallback.searchParams.get("token"), "tab-abc123", "and the credential has to survive the retry");
});

await check("no public module keeps a static relative import", async () => {
  // Every module under `public/` is fetched lazily by URL, so any of them may
  // arrive with session parameters on its own URL. A static relative import (or
  // re-export) resolves without the referrer's query string, so a helper loaded
  // that way loses the token — the same defect the renderer had.
  const { readdirSync } = await import("node:fs");
  const offenders = [];
  for (const name of readdirSync(PUBLIC)) {
    if (!name.endsWith(".mjs")) continue;
    const source = readFileSync(join(PUBLIC, name), "utf8");
    // Comments explain the rule and would otherwise match it.
    const code = source.replace(/^\s*\/\/.*$/gmu, "");
    if (/^\s*(?:import|export)\b[^;\n]*\bfrom\s*["']\.\//mu.test(code) || /^\s*import\s*["']\.\//mu.test(code)) {
      offenders.push(name);
    }
  }
  assert.deepEqual(offenders, [], `these modules would drop the session parameters: ${offenders.join(", ")}`);
});

await check("bubble-text.mjs carries the parameters onto its one helper", async () => {
  // It is loaded through `loadHelper` and pulls in `selection-text.mjs`.
  const source = readFileSync(join(PUBLIC, "bubble-text.mjs"), "utf8");
  assert.match(source, /helperUrl\.search = new URL\(import\.meta\.url\)\.search/u,
    "the sibling URL must take this module's query");
  assert.match(source, /await import\(helperUrl\.href\)/u, "and be imported from that URL");
});

console.log("session parameters on the renderer graph");

await check("viewer.mjs re-applies its own query to every sibling it loads", async () => {
  // Resolving `./pdf.mjs` against a referrer that has `?token=` yields a URL with
  // no query at all, so a static import would silently drop the credential.
  // Verified in node: `import "a.mjs?t=1"` importing "./b.mjs" requests b.mjs
  // with an empty search string.
  const source = readFileSync(join(PUBLIC, "viewer.mjs"), "utf8");
  assert.doesNotMatch(
    source,
    /^\s*(?:import|export)\b[^;\n]*\bfrom\s*["']\.\//mu,
    "no static relative import or re-export may remain: it cannot carry the query string",
  );
  assert.match(source, /function siblingUrl\(name\)/u, "siblings are rebuilt with the module's own search");
  assert.match(source, /url\.search = viewerUrl\.search/u, "the query is copied onto each sibling URL");
  assert.match(source, /GlobalWorkerOptions\.workerSrc = siblingUrl\("\.\/pdf\.worker\.mjs"\)/u,
    "the worker URL has to carry the same parameters, or `new Worker()` is unauthenticated");
});

await check("every sibling viewer.mjs needs is actually loaded through siblingUrl", async () => {
  const source = readFileSync(join(PUBLIC, "viewer.mjs"), "utf8");
  const loaded = [...source.matchAll(/siblingUrl\("\.\/([\w.-]+\.mjs)"\)/gu)].map((m) => m[1]);
  const expected = [
    "pdf.mjs",
    "pdf_viewer.mjs",
    "search.mjs",
    "pdf-viewport.mjs",
    "outline-active.mjs",
    "i18n.mjs",
    "history.mjs",
    "pdf.worker.mjs",
  ].sort();
  assert.deepEqual([...new Set(loaded)].sort(), expected,
    "a sibling loaded any other way would drop the session parameters");
});

await check("the worker URL stays same-origin, or pdf.js replaces it with a Blob", async () => {
  // `PDFWorker._initialize` only wraps the worker source in a Blob when it is
  // cross-origin, and a Blob URL carries no credential at all.
  const style = { setProperty() {}, getPropertyValue() { return ""; }, removeProperty() {} };
  const node = { style, append() {}, appendChild() {}, setAttribute() {}, dataset: {}, remove() {} };
  globalThis.document = {
    documentElement: { style },
    head: node,
    body: node,
    createElement: () => node,
    createTextNode: () => ({}),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = globalThis;
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  const pdfjs = await import(pathToFileURL(join(PUBLIC, "pdf.mjs")).href);
  const viewer = await import(pathToFileURL(join(PUBLIC, "viewer.mjs")).href);
  assert.equal(typeof viewer.PdfViewer, "function");
  const worker = new URL(pdfjs.GlobalWorkerOptions.workerSrc);
  const here = new URL("../public/", pathToFileURL(join(PUBLIC, "viewer.mjs")).href);
  assert.equal(worker.origin, here.origin, "a cross-origin worker source loses the token");
  assert.match(worker.pathname, /pdf\.worker\.mjs$/u, "and it must still point at the worker");
});

await check("factory directories stay concatenation-safe", async () => {
  // pdf.js builds these as `${baseUrl}${filename}`, so a query on the directory
  // would be spliced into the file name (`?token=t1UniGB.bcmap`).
  const source = readFileSync(join(PUBLIC, "viewer.mjs"), "utf8");
  for (const dir of ["cmaps/", "standard_fonts/", "wasm/", "iccs/"]) {
    const pattern = new RegExp(`new URL\\("\\./${dir.replace("/", "\\/")}", viewerUrl\\)\\.toString\\(\\)`, "u");
    assert.match(source, pattern, `${dir} must be resolved against the module URL with no query appended`);
  }
});

await check("the host route serves asset URLs that carry a query", async () => {
  // The whole fix is only usable if the route keys on the pathname. It does
  // (`index.js` builds `new URL(req.url).pathname` before resolving), and this
  // pins that — plus that a query cannot be used to walk out of `public/`, that
  // the 0.3.1 access fence still rejects, and that HEAD/405 are unchanged.
  const index = await import(pathToFileURL(join(ROOT, "index.js")).href);
  const routes = [];
  const mount = (rejection) => {
    routes.length = 0;
    index.apply({
      connection: { requestRejection: () => rejection },
      webServer: { register: (options) => { routes.push(options); } },
      effect: (fn) => { const dispose = fn(); return typeof dispose === "function" ? dispose : () => {}; },
    });
    return routes.find((route) => route.kind === "prefix" && route.path === "/fast-pdf");
  };
  const response = () => ({
    statusCode: 0,
    body: undefined,
    writeHead(status) { this.statusCode = status; },
    end(body) { this.body = body; },
  });

  const assets = mount(undefined);
  assert.ok(assets, "the asset route must register");

  const plain = response();
  await assets.handler({ method: "GET", url: "/fast-pdf/viewer.mjs", headers: {} }, plain);
  assert.equal(plain.statusCode, 200);

  const token = response();
  await assets.handler({ method: "GET", url: "/fast-pdf/viewer.mjs?token=tab-abc123&plugin-rev=r", headers: {} }, token);
  assert.equal(token.statusCode, 200, "a token on the URL must not become a 404");
  assert.equal(token.body.length, plain.body.length, "and the same bytes come back");

  const nested = response();
  await assets.handler({ method: "GET", url: "/fast-pdf/cmaps/UniGB-UCS2-H.bcmap?token=t", headers: {} }, nested);
  assert.equal(nested.statusCode, 200, "a concatenated sub-resource URL works too");

  for (const escape of ["/fast-pdf/../package.json?token=t", "/fast-pdf/..%2Fpackage.json?token=t"]) {
    const denied = response();
    await assets.handler({ method: "GET", url: escape, headers: {} }, denied);
    assert.equal(denied.statusCode, 404, `a query must not open a traversal hole: ${escape}`);
  }

  const head = response();
  await assets.handler({ method: "HEAD", url: "/fast-pdf/viewer.mjs?token=t", headers: {} }, head);
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, undefined, "HEAD carries no body");

  const post = response();
  await assets.handler({ method: "POST", url: "/fast-pdf/viewer.mjs?token=t", headers: {} }, post);
  assert.equal(post.statusCode, 405);

  // 0.3.1 hardened these routes; carrying a token must not become a way past it.
  const fenced = mount(403);
  const rejected = response();
  await fenced.handler({ method: "GET", url: "/fast-pdf/viewer.mjs?token=t", headers: {} }, rejected);
  assert.equal(rejected.statusCode, 403, "the access fence still rejects a token-bearing request");
});

console.log(failures === 0 ? "\nall session-parameter checks passed" : `\n${failures} failed`);
if (failures !== 0) process.exitCode = 1;
