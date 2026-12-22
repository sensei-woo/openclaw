// Drives an installed Windows desktop app against mock.mjs through each WebView2's
// own DevTools port. Usage: node e2e.mjs <variant> <app.exe> <proof dir>
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [variant, exe, out] = process.argv.slice(2);
const GATEWAY = "https://gateway.openclaw-mock.test:8443", LOGIN = "https://login.openclaw-mock.test:8443", SITE = "https://site.openclaw-mock.test:8443";
fs.mkdirSync(out, { recursive: true });
const results = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const note = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`); fs.writeFileSync(path.join(out, `${variant}-results.json`), JSON.stringify(results, null, 2)); };
const powershell = (command) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", timeout: 60000 }).trim();
const roots = [path.join(process.env.LOCALAPPDATA, "ai.openclaw.linux")];

function portFiles(dir, depth = 0) {
  if (depth > 5) return [];
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((entry) => entry.name === "DevToolsActivePort" ? [path.join(dir, entry.name)]
    : entry.isDirectory() && !["Default", "Cache", "component_crx_cache"].includes(entry.name) ? portFiles(path.join(dir, entry.name), depth + 1) : []);
}
// Some WebView2 versions write no port file, so also ask Windows which ports its processes hold.
function webviewPorts() {
  try {
    const run = (file, args) => execFileSync(file, args, { encoding: "utf8", timeout: 10000 });
    const pids = new Set([...run("tasklist.exe", ["/FI", "IMAGENAME eq msedgewebview2.exe", "/FO", "CSV", "/NH"]).matchAll(/^"[^"]+","(\d+)"/gm)].map((match) => match[1]));
    return [...run("netstat.exe", ["-ano", "-p", "TCP"]).matchAll(/127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING\s+(\d+)/g)].filter((match) => pids.has(match[2])).map((match) => match[1]);
  } catch { return []; }
}
async function targets() {
  const found = [];
  const ports = new Map(webviewPorts().map((port) => [port, "unknown"]));
  for (const file of roots.flatMap((root) => portFiles(root))) ports.set(fs.readFileSync(file, "utf8").split("\n")[0].trim(), file);
  for (const [port, file] of ports) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json();
      found.push(...list.filter((target) => target.type === "page").map((target) => ({ ...target, store: file === "unknown" ? file : path.relative(process.env.LOCALAPPDATA, path.dirname(file)) })));
    } catch { /* a closed browser process leaves its port file behind */ }
  }
  return found;
}
async function evaluate(target, expression) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("CDP connect")); setTimeout(() => reject(new Error("CDP timeout")), 5000); });
    const reply = await new Promise((resolve, reject) => {
      socket.onmessage = (event) => resolve(JSON.parse(event.data)); socket.onclose = () => reject(new Error("target closed")); setTimeout(() => reject(new Error("CDP timeout")), 8000);
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true, userGesture: true } }));
    });
    if (reply.result?.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails).slice(0, 300));
    return reply.result?.result?.value;
  } finally { socket.close(); }
}
async function until(description, probe, seconds = 30) {
  const end = Date.now() + seconds * 1000; let last;
  while (Date.now() < end) { try { const value = await probe(); if (value) return value; } catch (error) { last = error; } await delay(400); }
  throw new Error(`timed out: ${description}${last ? ` (${last.message})` : ""}; pages: ${(await targets()).map((target) => target.url.slice(0, 80)).join(", ")}`);
}
const pageAt = (prefix, seconds) => until(`page ${prefix}`, async () => (await targets()).find((target) => target.url.startsWith(prefix)), seconds);
const text = (target) => evaluate(target, `(() => { const seen=[]; const walk=(root)=>{ for (const node of root.querySelectorAll("*")) if (node.shadowRoot) walk(node.shadowRoot); seen.push(root.body?.innerText ?? root.textContent ?? ""); }; walk(document); return seen.join("\\n"); })()`);
const find = `(match) => { const all=[]; const walk=(root)=>{ for (const node of root.querySelectorAll("*")) { all.push(node); if (node.shadowRoot) walk(node.shadowRoot); } }; walk(document); return all.filter(match); }`;
const click = (target, match) => until(`click ${match}`, () => evaluate(target, `(() => { const node=(${find})(${match}).filter((n)=>n.getClientRects().length).pop(); if (!node) return false; node.click(); return true; })()`), 15);

function screenshot(name) {
  const file = path.join(out, `${variant}-${name}.png`);
  try {
    powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`);
  } catch (error) { console.log("screenshot failed", error.message.slice(0, 200)); }
}
function start() {
  const log = fs.openSync(path.join(out, `${variant}-app.log`), "a");
  const child = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0" }, stdio: ["ignore", log, log] });
  child.on("exit", (code) => console.log("app exited", code));
  return child;
}
async function stop() {
  // Closing only hides the app in the tray, so end it the way sign-out or shutdown would.
  try { powershell("Get-Process openclaw-desktop -ErrorAction SilentlyContinue | Stop-Process"); } catch {}
  await delay(4000);
}
async function signIn() {
  const page = await pageAt(LOGIN, 40);
  screenshot("login");
  await evaluate(page, `(() => { document.querySelector("[name=email]").value="guest@openclaw-mock.test"; document.querySelector("[name=password]").value="synthetic-password"; document.querySelector("#go").click(); })()`);
}
const connected = (seconds = 60) => until("dashboard connected as guest", async () => { const page = (await targets()).find((target) => target.url.startsWith(GATEWAY)); return page && /Connected/.test(await evaluate(page, `(${find})((n)=>/app menu for/i.test(n.getAttribute?.("aria-label") ?? "")).map((n)=>n.getAttribute("aria-label")).join()`)) && page; }, seconds);
async function step(name, run) { try { note(name, true, await run() ?? ""); return true; } catch (error) { screenshot(`failed-${results.length}`); note(name, false, error.message.slice(0, 700)); return false; } }

console.log(`Windows ${os.release()} ${os.arch()}, app ${powershell(`(Get-Item '${exe}').VersionInfo.ProductVersion`)}`);
start();
await delay(6000);
console.log("WEBVIEW", powershell("Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object { $_.CommandLine -match 'user-data-dir' -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.ExecutablePath + ' ' + $_.CommandLine } | Out-String -Width 4000").slice(0, 2500), "PORTS", webviewPorts().join());
const local = /^https?:\/\/tauri\.localhost/;
if (variant === "patched") {
  await step("first run opens setup, not a local install", async () => {
    const page = await until("setup page", async () => (await targets()).find((target) => local.test(target.url)), 40);
    await click(page, `(n)=>n.id==="welcome-continue"`);
    await delay(800); screenshot("setup");
    const view = await evaluate(page, `({ local: !document.querySelector("#connection-local").classList.contains("hidden"), auth: document.querySelector("#remote-auth-method").value, credential: !document.querySelector("#remote-credential").classList.contains("hidden") })`);
    if (view.local || view.auth !== "web" || view.credential) throw new Error(JSON.stringify(view));
    await evaluate(page, `(() => { document.querySelector("#remote-url").value=${JSON.stringify(GATEWAY)}; })()`);
    screenshot("setup-filled");
    await evaluate(page, `document.querySelector("#remote-connect").click()`).catch(() => {});
  });
  await step("sign-in page of the other host opens in the app", signIn);
  await step("dashboard connects as the limited person", async () => { const page = await connected(); await delay(1500); screenshot("dashboard"); return `store ${page.store}`; });
  await step("a link in a chat opens an in-app browser tab", async () => {
    const page = await connected(10);
    await evaluate(page, `location.href=${JSON.stringify(GATEWAY + "/new")}`).catch(() => {});
    await delay(5000);
    const chat = await connected(30);
    await until("composer", () => evaluate(chat, `(() => { const box=(${find})((n)=>n.tagName==="TEXTAREA").filter((n)=>n.getClientRects().length)[0]; if (!box) return false; box.focus(); return document.execCommand("insertText", false, "show me the page"); })()`), 20);
    await delay(700);
    await evaluate(chat, `(() => { const box=(${find})((n)=>n.tagName==="TEXTAREA").filter((n)=>n.getClientRects().length)[0]; box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, composed: true, cancelable: true })); })()`);
    await click(await connected(30), `(n)=>n.tagName==="A" && n.href.startsWith(${JSON.stringify(SITE)})`).catch(async () => { await delay(15000); await click(await connected(30), `(n)=>n.tagName==="A" && n.href.startsWith(${JSON.stringify(SITE)})`); });
    const tab = await pageAt(SITE, 25);
    await delay(2500); screenshot("browser-tab");
    if (!/Mock website/.test(await text(tab))) throw new Error("tab content missing");
    return `store ${tab.store}`;
  });
  for (const round of [1, 2]) {
    await stop(); start();
    await step(`restart ${round}: still signed in, no sign-in page`, async () => { await connected(60); await delay(1000); screenshot(`restart-${round}`); });
  }
  await step("no local Gateway, node or runtime on the PC", async () => {
    const home = path.join(os.homedir(), ".openclaw");
    const files = fs.existsSync(home) ? fs.readdirSync(home) : [];
    const runtime = fs.existsSync(path.join(roots[0], "browser-runtime")) ? fs.readdirSync(path.join(roots[0], "browser-runtime")) : [];
    const app = JSON.parse(powershell("ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Where-Object CreationDate | Select-Object ProcessId,ParentProcessId,Name,@{n='Born';e={$_.CreationDate.ToFileTimeUtc()}})"));
    const ids = new Set(app.filter((entry) => entry.Name === "openclaw-desktop.exe").map((entry) => entry.ProcessId));
    // Windows reuses process ids, so an older process can name one of ours as its parent.
    const born = new Map(app.map((entry) => [entry.ProcessId, entry.Born]));
    if (!ids.size) throw new Error("the app is not running");
    for (let grew = true; grew;) { grew = false; for (const entry of app) if (ids.has(entry.ParentProcessId) && !ids.has(entry.ProcessId) && entry.Born >= born.get(entry.ParentProcessId)) { ids.add(entry.ProcessId); grew = true; } }
    const children = [...new Set(app.filter((entry) => ids.has(entry.ProcessId)).map((entry) => entry.Name))];
    const services = powershell("@(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -match 'openclaw' }).Count + @(Get-Service | Where-Object { $_.Name -match 'openclaw' }).Count; exit 0");
    const summary = `~/.openclaw: ${files.join() || "absent or empty"}; browser-runtime: ${runtime.join() || "absent or empty"}; app processes: ${children.join()}; services and tasks: ${services}`;
    if (files.length || runtime.length || services !== "0" || children.some((name) => !["openclaw-desktop.exe", "msedgewebview2.exe"].includes(name))) throw new Error(summary);
    return summary;
  });
} else if (variant === "stock-primary") {
  await step("remote form accepts the address with no token", async () => {
    const page = await until("setup page", async () => (await targets()).find((target) => local.test(target.url)), 40);
    await delay(6000); screenshot("first-run");
    await evaluate(page, `document.querySelector("#welcome-continue").click()`);
    await delay(500);
    await evaluate(page, `(() => { document.querySelector("#connection-remote").click(); document.querySelector("#remote-url").value=${JSON.stringify(GATEWAY)}; })()`);
    screenshot("form");
    await evaluate(page, `document.querySelector("#remote-connect").click()`).catch(() => {});
  });
  await step("sign-in page opens", signIn);
  await step("dashboard connects", async () => { await connected(45); screenshot("dashboard"); });
  console.log("PAGES", JSON.stringify(await Promise.all((await targets()).map(async (target) => [target.url.slice(0, 120), (await text(target).catch(() => "")).slice(0, 500)]))));
  screenshot("end");
} else {
  // Same machine, same Windows credential: the patched run already saved this Gateway.
  await step("saved Gateway opens the sign-in page again (nothing kept)", async () => { await signIn(); });
  await step("dashboard connects after signing in", async () => { const page = await connected(); await delay(1000); screenshot("dashboard"); return `store ${page.store}`; });
  await stop(); start();
  await step("restart: signed out again", async () => { await pageAt(LOGIN, 60); screenshot("restart"); });
}
await stop();
if (variant !== "stock-primary" && results.some((result) => !result.ok)) process.exitCode = 1;
