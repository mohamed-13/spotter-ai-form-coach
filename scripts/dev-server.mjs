// Local dev server with no dependencies: serves the static app and runs the /api handlers
// the same way Vercel does (req.body parsed, res.status().json()).
// Usage: npm run dev   (reads keys from .env here, or from ../.env)

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT || 8000);

// ---- .env loading (tolerates "KEY = value" and quotes) --------------------
for (const file of [path.join(root, ".env"), path.join(root, "..", ".env")]) {
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  console.log(`Loaded keys from ${path.relative(process.cwd(), file) || file}`);
  break;
}

// Locally the eval harness makes hundreds of calls, so relax the per-IP limit.
process.env.RATE_LIMIT_PER_HOUR ||= "2000";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".mp4": "video/mp4", ".webm": "video/webm",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".md": "text/plain; charset=utf-8",
};

function wrapRes(res) {
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (obj) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 4.5 * 1024 * 1024) throw Object.assign(new Error("Body too large (Vercel limit is 4.5 MB)"), { status: 413 });
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return raw;
  }
}

function serveStatic(req, res, urlPath) {
  let file = path.join(root, decodeURIComponent(urlPath));
  if (!file.startsWith(root) || /[\\/](\.env|\.git|api[\\/]_lib|scripts)/.test(file.slice(root.length))) return res.status(404).end("Not found");
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file)) return res.status(404).end("Not found");
  const stat = fs.statSync(file);
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  const range = req.headers.range;
  if (range && type.startsWith("video/")) {
    // Videos need range requests for seeking.
    const [s, e] = range.replace("bytes=", "").split("-");
    const start = Number(s);
    const end = e ? Number(e) : stat.size - 1;
    res.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Content-Type": type });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}

http
  .createServer(async (req, res) => {
    wrapRes(res);
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      const name = url.pathname.slice(5).replace(/[^a-z-]/gi, "");
      const file = path.join(root, "api", `${name}.js`);
      if (!name || !fs.existsSync(file)) return res.status(404).json({ error: "No such API route." });
      try {
        req.body = req.method === "POST" ? await readBody(req) : undefined;
        const mod = await import(pathToFileURL(file).href);
        await mod.default(req, res);
      } catch (e) {
        console.error(e);
        if (!res.headersSent) res.status(e.status || 500).json({ error: e.message });
      }
      return;
    }
    serveStatic(req, res, url.pathname);
  })
  .listen(PORT, () => console.log(`Spotter running at http://localhost:${PORT}`));
