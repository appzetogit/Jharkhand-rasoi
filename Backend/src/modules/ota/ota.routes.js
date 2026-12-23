/**
 * Self-hosted Expo OTA server. Mounted at /api/v1/ota (see app.js).
 *
 *   GET  /:app/manifest                         phones (expo-updates) — current update for their runtime
 *   GET  /:app/assets/:runtime/:updateId/*      phones — bundle + images of an update
 *   POST /:app/upload        (x-ota-token)      scripts/ota.mjs push — multipart `files` (+ runtimeVersion, message)
 *   GET  /:app/updates       (x-ota-token)      scripts/ota.mjs list
 *   POST /:app/rollback      (x-ota-token)      scripts/ota.mjs rollback
 */
import crypto from 'crypto';
import express from 'express';
import multer from 'multer';
import os from 'os';
import path from 'path';
import {
    OTA_APPS,
    assertSegment,
    assetFilePath,
    listRuntimes,
    listUpdates,
    publishUpdate,
    resolveCurrent,
    rollback,
} from './ota.service.js';

const router = express.Router();

const upload = multer({
    dest: path.join(os.tmpdir(), 'ota-upload'),
    preservePath: true, // keep "assets/abc123" / "_expo/static/js/android/x.hbc" relative paths
    limits: { fileSize: 60 * 1024 * 1024, files: 3000 },
});

router.param('app', (req, res, next, app) => {
    if (!OTA_APPS.includes(app)) return res.status(404).json({ error: 'Unknown app' });
    next();
});

const requireToken = (req, res, next) => {
    const expected = process.env.OTA_UPLOAD_TOKEN || '';
    if (!expected) return res.status(503).json({ error: 'OTA uploads disabled: set OTA_UPLOAD_TOKEN on the server' });
    const got = String(req.get('x-ota-token') || '');
    const a = Buffer.from(got);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Invalid OTA token' });
    next();
};

const publicBase = (req) => (process.env.OTA_PUBLIC_URL || `${req.protocol}://${req.get('host')}${req.baseUrl}`).replace(/\/+$/, '');

/** Expo Updates protocol response: multipart/mixed with a single named JSON part (+ extensions). */
function sendMultipart(res, protocolVersion, partName, body) {
    const boundary = `ota-${crypto.randomBytes(12).toString('hex')}`;
    const parts = [
        `--${boundary}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Disposition: form-data; name="${partName}"\r\n\r\n${JSON.stringify(body)}\r\n`,
        `--${boundary}\r\nContent-Type: application/json\r\nContent-Disposition: form-data; name="extensions"\r\n\r\n${JSON.stringify({ assetRequestHeaders: {} })}\r\n`,
        `--${boundary}--\r\n`,
    ];
    res.set({
        'expo-protocol-version': String(protocolVersion),
        'expo-sfv-version': '0',
        'cache-control': 'private, max-age=0',
        'content-type': `multipart/mixed; boundary=${boundary}`,
    });
    // Buffer, not string: Express would append "; charset=utf-8" after the boundary param
    res.status(200).send(Buffer.from(parts.join(''), 'utf8'));
}

router.get('/:app/manifest', async (req, res, next) => {
    try {
        const protocolVersion = Number(req.get('expo-protocol-version') || 0) >= 1 ? 1 : 0;
        const platform = String(req.get('expo-platform') || req.query.platform || '').toLowerCase();
        const runtimeVersion = String(req.get('expo-runtime-version') || req.query['runtime-version'] || '');
        if (!['android', 'ios'].includes(platform)) return res.status(400).json({ error: 'Missing or invalid expo-platform' });
        assertSegment(runtimeVersion, 'runtimeVersion');

        const current = await resolveCurrent(req.params.app, runtimeVersion, platform);
        const noUpdate = () =>
            protocolVersion === 1 ? sendMultipart(res, 1, 'directive', { type: 'noUpdateAvailable' }) : res.status(204).end();

        if (current.type === 'none') return noUpdate();
        if (current.type === 'rollback') {
            if (protocolVersion === 0) return res.status(204).end();
            return sendMultipart(res, 1, 'directive', { type: 'rollBackToEmbedded', parameters: { commitTime: current.createdAt } });
        }
        if (protocolVersion === 1 && req.get('expo-current-update-id') === current.updateId) return noUpdate();

        const base = `${publicBase(req)}/${req.params.app}/assets/${encodeURIComponent(runtimeVersion)}/${current.updateId}`;
        const withUrl = ({ path: p, ...a }) => ({ ...a, url: `${base}/${p.split('/').map(encodeURIComponent).join('/')}` });
        const m = current.manifest;
        return sendMultipart(res, protocolVersion, 'manifest', { ...m, launchAsset: withUrl(m.launchAsset), assets: m.assets.map(withUrl) });
    } catch (e) {
        next(e);
    }
});

router.get('/:app/assets/:runtime/:updateId/*', (req, res) => {
    let file;
    try {
        file = assetFilePath(req.params.app, req.params.runtime, req.params.updateId, req.params[0]);
    } catch {
        file = null;
    }
    if (!file) return res.status(404).end();
    // Files of an update never change (new update = new id), so phones/CDNs may cache them forever
    res.sendFile(file, { maxAge: '365d', immutable: true }, (err) => {
        if (err && !res.headersSent) res.status(err.statusCode || 404).end();
    });
});

router.post('/:app/upload', requireToken, upload.array('files'), async (req, res, next) => {
    try {
        const files = (req.files || []).map((f) => ({ relPath: f.originalname, tmpPath: f.path }));
        if (!files.length) return res.status(400).json({ error: 'No files uploaded' });
        const info = await publishUpdate(req.params.app, req.body.runtimeVersion, files, req.body.message);
        res.json({ success: true, app: req.params.app, runtimeVersion: req.body.runtimeVersion, ...info });
    } catch (e) {
        next(e);
    }
});

router.get('/:app/updates', requireToken, async (req, res, next) => {
    try {
        const runtimes = req.query.runtimeVersion ? [String(req.query.runtimeVersion)] : await listRuntimes(req.params.app);
        const out = {};
        for (const rt of runtimes) out[rt] = await listUpdates(req.params.app, rt);
        res.json({ success: true, app: req.params.app, runtimes: out });
    } catch (e) {
        next(e);
    }
});

router.post('/:app/rollback', requireToken, express.json(), async (req, res, next) => {
    try {
        const { runtimeVersion, target } = req.body || {};
        assertSegment(runtimeVersion, 'runtimeVersion');
        const result = await rollback(req.params.app, runtimeVersion, target || null);
        res.json({ success: true, app: req.params.app, runtimeVersion, ...result });
    } catch (e) {
        next(e);
    }
});

// Errors here go straight back as JSON (the app-wide handler expects its own error classes)
router.use((err, _req, res, _next) => {
    res.status(err.status || err.statusCode || (err.code?.startsWith?.('LIMIT_') ? 413 : 500)).json({ error: err.message || 'OTA error' });
});

export default router;
