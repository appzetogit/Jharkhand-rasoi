#!/usr/bin/env node
/**
 * Push / list / roll back OTA updates on our own server (Backend /api/v1/ota).
 *
 *   node scripts/ota.mjs push user "Fixed cart bug"            one app
 *   node scripts/ota.mjs push all "Pull to refresh"            user + restaurant + delivery
 *   node scripts/ota.mjs push all "msg" --also-eas             also publish to Expo (for phones still on old Play builds)
 *   node scripts/ota.mjs list user                             history + which update is live
 *   node scripts/ota.mjs rollback user                         go back to the previous update
 *   node scripts/ota.mjs rollback user <updateId>              go back to a specific update
 *   node scripts/ota.mjs rollback user embedded                go back to the bundle inside the Play build
 *
 * Settings come from .ota.env in the repo root (copy .ota.env.example) or environment variables:
 *   OTA_URL=https://jharkhandrasoi.com/api/v1/ota
 *   OTA_UPLOAD_TOKEN=<same value as OTA_UPLOAD_TOKEN in the server's Backend/.env>
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPS = { user: 'mobile-user', restaurant: 'mobile-restaurant', delivery: 'mobile-delivery' };

function loadSettings() {
  const file = path.join(ROOT, '.ota.env');
  const vars = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !line.trim().startsWith('#')) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const url = (process.env.OTA_URL || vars.OTA_URL || '').replace(/\/+$/, '');
  const token = process.env.OTA_UPLOAD_TOKEN || vars.OTA_UPLOAD_TOKEN || '';
  if (!url || !token) fail('Set OTA_URL and OTA_UPLOAD_TOKEN in .ota.env (see .ota.env.example)');
  return { url, token };
}

function fail(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

function run(cmd, args, cwd, { capture = false, env = {} } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    shell: process.platform === 'win32', // npx is npx.cmd on Windows
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) fail(`${cmd} ${args.join(' ')} failed (exit ${r.status}) in ${cwd}`);
  return r.stdout;
}

function runtimeVersionOf(config) {
  const rv = config.android?.runtimeVersion ?? config.runtimeVersion;
  if (typeof rv === 'string') return rv;
  if (rv?.policy === 'appVersion') return config.version;
  if (rv?.policy === 'nativeVersion') return `${config.version}(${config.android?.versionCode})`;
  fail(`Unsupported runtimeVersion ${JSON.stringify(rv)} — use a string or { policy: "appVersion" }`);
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

async function api(settings, method, pathname, body) {
  const res = await fetch(`${settings.url}${pathname}`, {
    method,
    headers: { 'x-ota-token': settings.token, ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text.slice(0, 300) };
  }
  if (!res.ok) fail(`${method} ${pathname} → HTTP ${res.status}: ${data.error || text.slice(0, 300)}`);
  return data;
}

async function push(settings, app, message, alsoEas) {
  const dir = path.join(ROOT, APPS[app]);
  console.log(`\n━━━ ${app} (${APPS[app]}) ━━━`);

  const config = JSON.parse(run('npx', ['expo', 'config', '--json', '--type', 'public'], dir, { capture: true }));
  const runtimeVersion = runtimeVersionOf(config);
  console.log(`runtime ${runtimeVersion} • version ${config.version}`);

  const out = fs.mkdtempSync(path.join(os.tmpdir(), `ota-${app}-`));
  try {
    run('npx', ['expo', 'export', '--platform', 'android', '--output-dir', out], dir);
    fs.writeFileSync(path.join(out, 'expoConfig.json'), JSON.stringify(config));

    const files = walk(out);
    const form = new FormData();
    form.append('runtimeVersion', runtimeVersion);
    form.append('message', message);
    let bytes = 0;
    for (const rel of files) {
      const buf = fs.readFileSync(path.join(out, rel));
      bytes += buf.length;
      form.append('files', new Blob([buf]), rel);
    }
    console.log(`uploading ${files.length} files (${(bytes / 1048576).toFixed(1)} MB) to ${settings.url} ...`);
    const r = await api(settings, 'POST', `/${app}/upload`, form);
    console.log(`✔ live: update ${r.id} for runtime ${r.runtimeVersion} — "${r.message}"`);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }

  if (alsoEas) {
    console.log('also publishing to Expo (old Play builds) ...');
    run('npx', ['eas-cli', 'update', '--channel', 'production', '--environment', 'production', '--platform', 'android', '--non-interactive', '--message', JSON.stringify(message)], dir, {
      env: { OTA_PROVIDER: 'eas' },
    });
  }
}

async function list(settings, app) {
  const r = await api(settings, 'GET', `/${app}/updates`);
  const runtimes = Object.entries(r.runtimes || {});
  if (!runtimes.length) return console.log(`${app}: no updates yet`);
  for (const [rt, { current, updates }] of runtimes) {
    console.log(`\n${app} • runtime ${rt}${current?.rollbackToEmbedded ? '  (rolled back to embedded bundle)' : ''}`);
    for (const u of updates) {
      const live = current?.updateId === u.id ? ' ← LIVE' : '';
      console.log(`  ${u.createdAt}  ${u.id}  ${u.message}${live}`);
    }
  }
}

async function rollbackCmd(settings, app, target) {
  const r = await api(settings, 'GET', `/${app}/updates`);
  const runtimes = Object.keys(r.runtimes || {});
  if (!runtimes.length) fail(`${app}: no updates to roll back`);
  // newest runtime = the one current Play builds use
  const runtimeVersion = process.env.OTA_RUNTIME || runtimes.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
  const res = await api(settings, 'POST', `/${app}/rollback`, { runtimeVersion, target: target || null });
  console.log(res.rollbackToEmbedded ? `✔ ${app} ${runtimeVersion}: phones go back to the bundle inside the Play build` : `✔ ${app} ${runtimeVersion}: live update is now ${res.updateId} — "${res.message}"`);
}

const [cmd, target, ...rest] = process.argv.slice(2);
const appsFor = (t) => (t === 'all' ? Object.keys(APPS) : APPS[t] ? [t] : fail(`Unknown app "${t}" — use user, restaurant, delivery or all`));

const settings = cmd && cmd !== 'help' ? loadSettings() : null;
if (cmd === 'push') {
  const alsoEas = rest.includes('--also-eas');
  const message = rest.filter((a) => a !== '--also-eas').join(' ').trim();
  if (!message) fail('Give a message: node scripts/ota.mjs push user "what changed"');
  for (const app of appsFor(target)) await push(settings, app, message, alsoEas);
} else if (cmd === 'list') {
  for (const app of appsFor(target || 'all')) await list(settings, app);
} else if (cmd === 'rollback') {
  if (target === 'all' || !APPS[target]) fail('Roll back one app at a time: node scripts/ota.mjs rollback user [updateId|embedded]');
  await rollbackCmd(settings, target, rest[0]);
} else {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
}
