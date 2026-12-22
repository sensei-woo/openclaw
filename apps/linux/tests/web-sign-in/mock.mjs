// A throwaway Gateway behind a stand-in for an identity-aware proxy (Cloudflare
// Access style): unauthenticated requests get a 302 to a sign-in page on another
// host, which hands back a cookie; the proxy then adds the identity headers.
// Everything here is synthetic. It never contacts a real Gateway.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";

const [work, pkg, cert, key] = process.argv.slice(2);
const PORT = 8443, GATEWAY_PORT = 28789, MODEL_PORT = 28790;
export const HOSTS = { gateway: "gateway.openclaw-mock.test", login: "login.openclaw-mock.test", site: "site.openclaw-mock.test" };
const USER = "guest@openclaw-mock.test", PASSWORD = "synthetic-password";
const origin = (name) => `https://${HOSTS[name]}:${PORT}`;
const log = (...parts) => {
  const line = `${new Date().toISOString()} ${parts.join(" ")}`;
  console.log(line);
  fs.appendFileSync(path.join(work, "proxy.log"), line + "\n");
};

const state = path.join(work, "gateway-state");
fs.mkdirSync(state, { recursive: true });
const config = path.join(state, "openclaw.json");
fs.writeFileSync(config, JSON.stringify({
  models: { providers: { mock: {
    baseUrl: `http://127.0.0.1:${MODEL_PORT}/v1`, apiKey: "synthetic", api: "openai-completions",
    models: [{ id: "echo", name: "Echo", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
  } } },
  agents: { defaults: { model: { primary: "mock/echo" }, skipBootstrap: true } },
  gateway: {
    mode: "local", port: GATEWAY_PORT, bind: "loopback",
    publicOrigin: origin("gateway"), trustedProxies: ["127.0.0.1", "::1"],
    controlUi: { allowedOrigins: [origin("gateway")] },
    auth: {
      mode: "trusted-proxy",
      identityScopes: { [USER]: ["operator.sessions.write"] },
      trustedProxy: {
        userHeader: "x-mock-user-email", requiredHeaders: ["x-mock-assertion"],
        allowLoopback: true, allowUsers: [USER],
        deviceAutoApprove: { enabled: true, scopes: ["operator.sessions.read", "operator.sessions.write"] },
      },
    },
    roles: {
      default: "guest",
      definitions: { guest: { sessions: { others: "none" }, agents: ["main"], scopes: ["operator.sessions.read", "operator.sessions.write"] } },
    },
  },
}, null, 2));

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^OPENCLAW_|TOKEN|KEY|SECRET|PASSWORD/i.test(name)));
Object.assign(env, { OPENCLAW_HOME: state, OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: config, OPENCLAW_SKIP_CHANNELS: "1", NO_COLOR: "1" });
const entry = path.join(pkg, "node_modules/openclaw/openclaw.mjs");
const out = fs.openSync(path.join(work, "gateway.log"), "a");
const gateway = spawn(process.execPath, [entry, "gateway", "run", "--allow-unconfigured"], { env, cwd: state, stdio: ["ignore", out, out] });
gateway.on("exit", (code) => log("gateway exited", code));

// A model that always answers with a link, so a chat can open a browser tab.
http.createServer((req, res) => {
  req.resume().on("end", () => {
    if (!req.url.endsWith("/chat/completions")) { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"object":"list","data":[{"id":"echo","object":"model"}]}'); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", created: 1, model: "echo", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant", content: `Here is the page you asked for: [Mock website](${origin("site")}/hello)` });
    chunk({}, "stop");
    res.end("data: [DONE]\n\n");
  });
}).listen(MODEL_PORT, "127.0.0.1");

const sessions = new Set(), grants = new Set();
const cookie = (req) => /(?:^|;\s*)MockAccess=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];
const signedIn = (req) => sessions.has(cookie(req));
const identity = (req) => {
  const headers = { ...req.headers };
  for (const name of Object.keys(headers)) if (/^(x-mock-|x-forwarded-|forwarded$|x-real-ip$)/.test(name)) delete headers[name];
  return { ...headers, "x-mock-user-email": USER, "x-mock-assertion": "synthetic", "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https", "x-forwarded-host": req.headers.host };
};
const loginUrl = (req) => `${origin("login")}/cdn-cgi/access/login?redirect_url=${encodeURIComponent(req.url)}`;
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:17px system-ui;background:#f4f5f7;display:grid;place-items:center;height:100vh;margin:0}main{background:#fff;padding:36px;border-radius:14px;box-shadow:0 2px 18px #0002;width:340px}input,button{display:block;width:100%;box-sizing:border-box;font:inherit;padding:11px;margin:10px 0;border-radius:8px;border:1px solid #bbb}button{background:#1769e0;color:#fff;border:0}</style><main>${body}</main>`;

const server = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, (req, res) => {
  const host = (req.headers.host ?? "").split(":")[0];
  const url = new URL(req.url, `https://${req.headers.host}`);
  const send = (status, body, headers = {}) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers }); res.end(body); };
  if (host === HOSTS.site) return send(200, page("Mock website", `<h2>Mock website</h2><p>This page is open in a browser tab inside the app.</p>`));
  if (host === HOSTS.login) {
    const redirect = url.searchParams.get("redirect_url") ?? "/";
    if (req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; }).on("end", () => {
        const form = new URLSearchParams(body);
        if (form.get("email") !== USER || form.get("password") !== PASSWORD) return send(403, page("Sign in", "<p>Wrong details</p>"));
        const grant = randomBytes(16).toString("hex"); grants.add(grant);
        log("login ok; returning to gateway host");
        send(302, "", { location: `${origin("gateway")}/cdn-cgi/access/authorized?grant=${grant}&redirect_url=${encodeURIComponent(redirect)}` });
      });
      return;
    }
    log("login page shown");
    return send(200, page("Mock sign in", `<h2>Mock sign-in page</h2><form method="post"><input name="email" placeholder="Email"><input name="password" type="password" placeholder="Password"><button id="go">Sign in</button></form>`));
  }
  if (host !== HOSTS.gateway) return send(404, "unknown host");
  if (url.pathname === "/cdn-cgi/access/authorized") {
    if (!grants.delete(url.searchParams.get("grant"))) return send(403, "bad grant");
    const id = randomBytes(24).toString("hex"); sessions.add(id);
    const back = url.searchParams.get("redirect_url") ?? "/";
    return send(302, "", { location: back.startsWith("/") && !back.startsWith("//") ? back : "/", "set-cookie": `MockAccess=${id}; Path=/; Secure; HttpOnly; SameSite=None; Expires=${new Date(Date.now() + 86400e3).toUTCString()}` });
  }
  if (!signedIn(req)) { log("302 to login", req.method, url.pathname, `ua=${/Edg\//.test(req.headers["user-agent"] ?? "") ? "webview2" : (req.headers["user-agent"] ?? "none").slice(0, 40)}`); return send(302, "", { location: loginUrl(req) }); }
  if (url.pathname === "/" || req.headers["sec-fetch-mode"] === "navigate") log("signed-in page", url.pathname);
  const upstream = http.request({ host: "127.0.0.1", port: GATEWAY_PORT, method: req.method, path: req.url, headers: identity(req) }, (reply) => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res); });
  upstream.on("error", (error) => send(502, String(error.message)));
  req.pipe(upstream);
});
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => {});
  if (!signedIn(req)) { log("302 on WebSocket", `ua=${(req.headers["user-agent"] ?? "none (native socket)").slice(0, 40)}`); socket.end(`HTTP/1.1 302 Found\r\nLocation: ${loginUrl(req)}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`); return; }
  log("signed-in WebSocket", req.url);
  const upstream = net.connect(GATEWAY_PORT, "127.0.0.1", () => {
    const headers = identity(req);
    upstream.write(`GET ${req.url} HTTP/1.1\r\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join("\r\n")}\r\n\r\n`);
    if (head.length) upstream.write(head);
    upstream.pipe(socket); socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("close", () => upstream.destroy());
});
server.listen(PORT, process.env.MOCK_LISTEN ?? "127.0.0.1", () => log("proxy ready", origin("gateway")));
const stop = () => { gateway.kill(); server.close(); process.exit(0); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
