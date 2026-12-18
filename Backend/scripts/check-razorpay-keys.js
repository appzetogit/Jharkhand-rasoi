// Prints which Razorpay key the backend actually uses (.env + admin DB overrides),
// and checks the key/secret pair against Razorpay. Secrets are masked.
// Run on the server:  cd Backend && NODE_ENV=production node scripts/check-razorpay-keys.js
import mongoose from 'mongoose';
import Razorpay from 'razorpay';
import { config, resolveRazorpayKeys } from '../src/config/env.js';
import EnvSetting from '../src/models/EnvSetting.js';
import { decrypt } from '../src/utils/encryption.js';

const mask = (v) => (v ? `${String(v).slice(0, 4)}…${String(v).slice(-4)} (len ${String(v).length})` : '(empty)');
const KEYS = ['RAZORPAY_MODE', 'RAZORPAY_TEST_MODE', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET',
    'RAZORPAY_LIVE_KEY_ID', 'RAZORPAY_LIVE_KEY_SECRET', 'RAZORPAY_TEST_KEY_ID', 'RAZORPAY_TEST_KEY_SECRET',
    'RAZORPAY_WEBHOOK_SECRET'];
const show = (k, v) => (/SECRET/.test(k) ? mask(v) : v || '(empty)');

console.log('--- From .env (before DB overrides) ---');
for (const k of KEYS) console.log(k.padEnd(26), show(k, process.env[k]));

await mongoose.connect(config.mongodbUri);
const rows = await EnvSetting.find({ key: { $in: KEYS } }).lean();
console.log('\n--- Saved from Admin > Env Management (DB) ---');
if (!rows.length) console.log('(none)');
for (const r of rows) {
    const v = r.isEncrypted ? decrypt(r.value) : r.value;
    process.env[r.key] = v;
    console.log(r.key.padEnd(26), show(r.key, v), ' updated', r.updatedAt?.toISOString?.() || '');
}
await mongoose.disconnect();

const { keyId, keySecret, isLive } = resolveRazorpayKeys();
console.log('\n--- EFFECTIVE (what checkout uses) ---');
console.log('mode       ', isLive ? 'LIVE' : 'TEST');
console.log('key_id     ', keyId || '(empty)');
console.log('key_secret ', mask(keySecret));

if (keyId && keySecret) {
    try {
        await new Razorpay({ key_id: keyId, key_secret: keySecret }).orders.all({ count: 1 });
        console.log('auth check  OK - key and secret match');
    } catch (e) {
        console.log('auth check  FAILED -', e?.error?.description || e?.message || e);
    }
}
