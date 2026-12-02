// node scripts/serve-static.mjs <dir> [--port 4340] [--base /outage-ops/]
// Serves a built site the way GitHub Pages does (gzip, about/ → about/index.html, 404.html for misses), so a
// Lighthouse run in CI measures what readers get. For local use only: it binds to 127.0.0.1.
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const k = args.indexOf(name);
  return k >= 0 && args[k + 1] ? args[k + 1] : fallback;
};
const root = resolve(args.find((a) => !a.startsWith("--") && !args[args.indexOf(a) - 1]?.startsWith("--")) ?? "packages/site/dist");
const port = Number(flag("--port", "4340"));
const base = `/${flag("--base", "/").replace(/^\/+|\/+$/g, "")}/`.replace(/^\/\/$/, "/");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".geojson": "application/geo+json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};
const compressed = new Map();

function fileFor(pathname) {
  if (!pathname.startsWith(base)) return undefined;
  const rel = decodeURIComponent(pathname.slice(base.length));
  const file = resolve(root, rel);
  if (file !== root && !file.startsWith(root + sep)) return undefined;
  if (existsSync(file) && statSync(file).isDirectory()) return { redirect: pathname.endsWith("/") ? undefined : `${pathname}/`, file: join(file, "index.html") };
  return { file };
}

createServer((req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  const found = fileFor(pathname);
  if (found?.redirect) {
    res.writeHead(301, { Location: found.redirect }).end();
    return;
  }
  let status = 200;
  let file = found?.file;
  if (!file || !existsSync(file)) {
    status = 404;
    file = join(root, "404.html");
  }
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  let body = readFileSync(file);
  const headers = { "Content-Type": type, "Cache-Control": "max-age=600" };
  if (/gzip/.test(String(req.headers["accept-encoding"])) && /text|json|javascript|xml|svg/.test(type)) {
    if (!compressed.has(file)) compressed.set(file, gzipSync(body));
    body = compressed.get(file);
    headers["Content-Encoding"] = "gzip";
  }
  res.writeHead(status, headers).end(body);
}).listen(port, "127.0.0.1", () => console.log(`Serving ${root} at http://127.0.0.1:${port}${base}`));
