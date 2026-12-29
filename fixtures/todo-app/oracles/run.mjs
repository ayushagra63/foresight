#!/usr/bin/env node
// Oracle harness for the golden fixture (SPEC.md, "Oracle harness"). Hashed in docs/acceptance.sha256.
//
//   node run.mjs <ticket> <preludeAppDir> <checkAppDir>
//
// Exit 0 = pass, 1 = assertion failed (red for the right reason), 2 = harness error.
// The app is driven only through its process and HTTP contract, over a unix socket,
// so the same oracle runs unchanged in every world.

import { AssertionError } from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const TZ = "America/New_York";
const START_MS = 15_000, PHASE_MS = 30_000, STOP_MS = 5_000;

class HarnessError extends Error {}

function startApp(appDir, env) {
  const entry = join(appDir, "src", "server.js");
  if (!existsSync(entry)) throw new HarnessError(`no ${entry}`);
  const child = spawn(process.execPath, [entry], {
    cwd: appDir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: appDir, TZ, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "", err = "";
  child.stderr.on("data", (b) => { if (err.length < 65536) err += b; });
  const ready = new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new HarnessError(`server did not print "listening" within ${START_MS} ms\n${err}`)), START_MS);
    child.stdout.on("data", (b) => {
      out += b;
      if (/^listening /m.test(out)) { clearTimeout(t); ok(); }
    });
    child.on("exit", (code, sig) => { clearTimeout(t); fail(new HarnessError(`server exited early (${code ?? sig})\n${err}`)); });
  });
  const stop = () => new Promise((ok) => {
    if (child.exitCode !== null || child.signalCode !== null) return ok();
    const t = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    child.once("exit", () => { clearTimeout(t); ok(); });
    child.kill("SIGTERM");
  });
  return { child, ready, stop, stderr: () => err };
}

function makeApi(socketPath) {
  const call = (method, path, body) => new Promise((ok, fail) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = request({ socketPath, method, path, headers: data ? { "content-type": "application/json", "content-length": data.length } : {} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json;
        try { json = text === "" ? undefined : JSON.parse(text); } catch { json = undefined; }
        ok({ status: res.statusCode, body: json, text });
      });
    });
    req.setTimeout(10_000, () => req.destroy(new HarnessError(`${method} ${path} timed out`)));
    req.on("error", (e) => fail(e instanceof HarnessError ? e : new HarnessError(`${method} ${path}: ${e.message}`)));
    if (data) req.write(data);
    req.end();
  });
  return {
    get: (p) => call("GET", p),
    post: (p, b) => call("POST", p, b),
    put: (p, b) => call("PUT", p, b),
    patch: (p, b) => call("PATCH", p, b),
    del: (p) => call("DELETE", p),
  };
}

async function phase(appDir, tmp, name, now, fn) {
  const socketPath = join(tmp, `${name}.sock`);
  const app = startApp(appDir, { SOCKET: socketPath, DATA_FILE: join(tmp, "data.json"), FAKE_NOW: now });
  let crashed = false;
  app.child.on("exit", () => { crashed = true; });
  try {
    await app.ready;
    let timer;
    const timeout = new Promise((_, fail) => { timer = setTimeout(() => fail(new HarnessError(`${name} phase exceeded ${PHASE_MS} ms`)), PHASE_MS); });
    try {
      return await Promise.race([fn(makeApi(socketPath)), timeout]);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    if (crashed && !(e instanceof AssertionError)) throw new HarnessError(`server crashed during ${name}\n${app.stderr()}`);
    throw e;
  } finally {
    await app.stop();
  }
}

export async function runOracle(ticket, preludeDir, checkDir) {
  const oracle = await import(pathToFileURL(join(HERE, `${ticket}.oracle.mjs`)).href);
  return runPhases(ticket, oracle, preludeDir, checkDir);
}

/** Runs an oracle module ({ prelude: { now, run }, check: { now, run } }) against two app dirs. */
export async function runPhases(ticket, oracle, preludeDir, checkDir) {
  const tmp = mkdtempSync("/tmp/fso-"); // short path: macOS caps unix socket paths at 104 bytes
  let at = "prelude";
  try {
    const ctx = await phase(resolve(preludeDir), tmp, "prelude", oracle.prelude.now, (api) => oracle.prelude.run(api));
    at = "check";
    await phase(resolve(checkDir), tmp, "check", oracle.check.now, (api) => oracle.check.run(api, ctx));
    return { ticket, ok: true, kind: "pass", phase: null, message: "" };
  } catch (e) {
    const kind = e instanceof AssertionError ? "assertion" : "harness";
    return { ticket, ok: false, kind, phase: at, message: String(e?.message ?? e).slice(0, 4000) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [ticket, preludeDir, checkDir] = process.argv.slice(2);
  if (!ticket || !preludeDir || !checkDir || !/^[A-Z][0-9]$/.test(ticket)) {
    console.error("usage: run.mjs <ticket> <preludeAppDir> <checkAppDir>");
    process.exit(2);
  }
  const r = await runOracle(ticket, preludeDir, checkDir);
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : r.kind === "assertion" ? 1 : 2);
}
