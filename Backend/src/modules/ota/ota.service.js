/**
 * Self-hosted OTA updates for the three Expo apps (Expo Updates protocol v0/v1).
 *
 * Storage layout (OTA_STORAGE_DIR, default Backend/ota-updates):
 *   <app>/<runtimeVersion>/<updateId>/            files from `expo export` + expoConfig.json
 *   <app>/<runtimeVersion>/<updateId>/info.json   { id, createdAt, message, platforms }
 *   <app>/<runtimeVersion>/<updateId>/manifest-<platform>.json   precomputed manifest (asset urls relative)
 *   <app>/<runtimeVersion>/current.json           { updateId } | { rollbackToEmbedded: true, createdAt }
 *
 * Phones ask GET /api/v1/ota/<app>/manifest with expo-runtime-version / expo-platform headers and get the
 * update that current.json points to. Rollback = point current.json at an older update (or at the embedded bundle).
 */
import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

export const OTA_APPS = ['user', 'restaurant', 'delivery'];
const PLATFORMS = ['android', 'ios'];
const KEEP_UPDATES = 10; // per app + runtime; older ones are deleted on upload

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export const storageRoot = () => path.resolve(process.env.OTA_STORAGE_DIR || path.join(process.cwd(), 'ota-updates'));

export function assertSegment(value, label) {
    const v = String(value || '');
    if (!SAFE_SEGMENT.test(v) || v === '.' || v === '..') {
        const err = new Error(`Invalid ${label}`);
        err.status = 400;
        throw err;
    }
    return v;
}

const runtimeDir = (app, runtimeVersion) => path.join(storageRoot(), app, runtimeVersion);
const updateDir = (app, runtimeVersion, updateId) => path.join(runtimeDir(app, runtimeVersion), updateId);

const readJson = async (file) => JSON.parse(await fsp.readFile(file, 'utf8'));
const writeJsonAtomic = async (file, data) => {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data));
    await fsp.rename(tmp, file);
};

const base64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    svg: 'image/svg+xml', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
    mp4: 'video/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', json: 'application/json', lottie: 'application/json',
};

async function assetMeta(dir, relPath, ext, isLaunchAsset) {
    const buf = await fsp.readFile(path.join(dir, relPath));
    return {
        hash: base64url(crypto.createHash('sha256').update(buf).digest()),
        key: crypto.createHash('md5').update(buf).digest('hex'),
        fileExtension: isLaunchAsset ? '.bundle' : `.${ext}`,
        contentType: isLaunchAsset ? 'application/javascript' : MIME[String(ext).toLowerCase()] || 'application/octet-stream',
        path: relPath.split(path.sep).join('/'), // turned into a full url when served
    };
}

/** Build and store manifest-<platform>.json for an uploaded update folder. */
async function buildManifests(dir, { id, createdAt, runtimeVersion }) {
    const metadata = await readJson(path.join(dir, 'metadata.json'));
    let expoClient = {};
    try {
        expoClient = await readJson(path.join(dir, 'expoConfig.json'));
    } catch {
        // optional — Constants.expoConfig falls back to the embedded config
    }

    const platforms = [];
    for (const platform of PLATFORMS) {
        const meta = metadata?.fileMetadata?.[platform];
        if (!meta?.bundle) continue;
        const launchAsset = await assetMeta(dir, meta.bundle, 'bundle', true);
        const assets = [];
        for (const a of meta.assets || []) assets.push(await assetMeta(dir, a.path, a.ext, false));
        const manifest = { id, createdAt, runtimeVersion, launchAsset, assets, metadata: {}, extra: { expoClient } };
        await writeJsonAtomic(path.join(dir, `manifest-${platform}.json`), manifest);
        platforms.push(platform);
    }
    if (!platforms.length) {
        const err = new Error('metadata.json has no android/ios bundle — upload the output of `expo export`');
        err.status = 400;
        throw err;
    }
    return platforms;
}

/**
 * Store an uploaded update. `files` = [{ relPath, tmpPath }] from multer; the update goes live immediately.
 */
export async function publishUpdate(app, runtimeVersion, files, message = '') {
    assertSegment(runtimeVersion, 'runtimeVersion');
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const dir = updateDir(app, runtimeVersion, id);

    try {
        for (const f of files) {
            const rel = path.normalize(String(f.relPath || '')).replace(/^([/\\])+/, '');
            const dest = path.join(dir, rel);
            if (!rel || rel.startsWith('..') || !dest.startsWith(dir + path.sep)) {
                const err = new Error(`Invalid file path: ${f.relPath}`);
                err.status = 400;
                throw err;
            }
            await fsp.mkdir(path.dirname(dest), { recursive: true });
            await fsp.rename(f.tmpPath, dest).catch(async () => {
                await fsp.copyFile(f.tmpPath, dest);
                await fsp.unlink(f.tmpPath).catch(() => {});
            });
        }
        const platforms = await buildManifests(dir, { id, createdAt, runtimeVersion });
        const info = { id, createdAt, message: String(message || '').slice(0, 500), platforms };
        await writeJsonAtomic(path.join(dir, 'info.json'), info);
        await writeJsonAtomic(path.join(runtimeDir(app, runtimeVersion), 'current.json'), { updateId: id });
        await pruneOldUpdates(app, runtimeVersion, id);
        return info;
    } catch (e) {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        throw e;
    }
}

export async function listUpdates(app, runtimeVersion) {
    const root = runtimeDir(app, assertSegment(runtimeVersion, 'runtimeVersion'));
    let entries = [];
    try {
        entries = await fsp.readdir(root, { withFileTypes: true });
    } catch {
        return { current: null, updates: [] };
    }
    const updates = [];
    for (const e of entries) {
        if (!e.isDirectory()) continue;
        try {
            updates.push(await readJson(path.join(root, e.name, 'info.json')));
        } catch {
            // half-written / broken folder — ignore
        }
    }
    updates.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    let current = null;
    try {
        current = await readJson(path.join(root, 'current.json'));
    } catch {}
    return { current, updates };
}

export async function listRuntimes(app) {
    try {
        const entries = await fsp.readdir(path.join(storageRoot(), app), { withFileTypes: true });
        return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    } catch {
        return [];
    }
}

async function pruneOldUpdates(app, runtimeVersion, keepId) {
    const { updates } = await listUpdates(app, runtimeVersion);
    const stale = updates.slice(KEEP_UPDATES).filter((u) => u.id !== keepId);
    for (const u of stale) await fsp.rm(updateDir(app, runtimeVersion, u.id), { recursive: true, force: true }).catch(() => {});
}

/** Point the live update at an older one, or at the bundle embedded in the APK/AAB (`target = 'embedded'`). */
export async function rollback(app, runtimeVersion, target) {
    const { current, updates } = await listUpdates(app, runtimeVersion);
    const file = path.join(runtimeDir(app, runtimeVersion), 'current.json');
    if (target === 'embedded') {
        const data = { rollbackToEmbedded: true, createdAt: new Date().toISOString() };
        await writeJsonAtomic(file, data);
        return data;
    }
    let chosen;
    if (target) chosen = updates.find((u) => u.id === target);
    else {
        // default: the update before the current one (or the newest, after a rollback to embedded)
        const idx = updates.findIndex((u) => u.id === current?.updateId);
        chosen = idx >= 0 ? updates[idx + 1] : updates[0];
    }
    if (!chosen) {
        const err = new Error(target ? 'Update not found' : 'No older update to roll back to');
        err.status = 404;
        throw err;
    }
    await writeJsonAtomic(file, { updateId: chosen.id });
    return { updateId: chosen.id, message: chosen.message, createdAt: chosen.createdAt };
}

/** Manifest cache: manifests are immutable per update id, so read each from disk once per process. */
const manifestCache = new Map();

export async function resolveCurrent(app, runtimeVersion, platform) {
    let current;
    try {
        current = await readJson(path.join(runtimeDir(app, runtimeVersion), 'current.json'));
    } catch {
        return { type: 'none' };
    }
    if (current?.rollbackToEmbedded) return { type: 'rollback', createdAt: current.createdAt };
    const id = current?.updateId;
    if (!id || !SAFE_SEGMENT.test(id)) return { type: 'none' };

    const key = `${app}/${runtimeVersion}/${id}/${platform}`;
    if (!manifestCache.has(key)) {
        const file = path.join(updateDir(app, runtimeVersion, id), `manifest-${platform}.json`);
        if (!fs.existsSync(file)) return { type: 'none' };
        manifestCache.set(key, await readJson(file));
    }
    return { type: 'update', updateId: id, manifest: manifestCache.get(key) };
}

/** Absolute path of an asset file inside an update, or null if the path escapes the folder. */
export function assetFilePath(app, runtimeVersion, updateId, relPath) {
    const dir = updateDir(app, assertSegment(runtimeVersion, 'runtimeVersion'), assertSegment(updateId, 'updateId'));
    const full = path.resolve(dir, String(relPath || ''));
    return full.startsWith(dir + path.sep) ? full : null;
}
