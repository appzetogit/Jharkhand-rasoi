/**
 * Go-live data cleanup.
 *
 * Wipes orders, payments, tickets, logs etc. and removes every customer, restaurant and
 * delivery partner except the ones registered with KEEP_PHONE. App configuration (admins,
 * settings, zones, categories, banners, plans, commission rules, offers) is kept.
 *
 * Dry run (default) only prints what would be deleted:
 *   node scripts/go-live-cleanup.js
 * Real run (dbName must match the connected database, as printed by the dry run):
 *   node scripts/go-live-cleanup.js --confirm=<dbName>
 * Restaurant kept (must be registered with KEEP_PHONE): --restaurant="Birsa Biryani" (default)
 * Everything created since --keep-since=YYYY-MM-DD (IST, default today) is kept.
 *
 * Every deleted document is first exported to backups/go-live-cleanup-<timestamp>/<collection>.json (EJSON).
 * Override the target DB with CLEANUP_MONGO_URI=... if needed.
 */
import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from '../src/config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KEEP_PHONE = '6261387233';
const PHONE_RE = new RegExp(`${KEEP_PHONE}$`);

// Collections emptied completely.
const WIPE_ALL = [
    'food_orders',
    'payment_food_transactions',
    'payment_transactions',
    'payment_intents',
    'payment_webhook_events',
    'payment_reconciliation_reports',
    'payment_job_locks',
    'payment_payout_accounts',
    'payment_restaurant_withdrawals',
    'food_restaurant_adjustments',
    'payment_delivery_withdrawals',
    'payment_delivery_cash_deposits',
    'payment_delivery_bonus_transactions',
    'food_earning_addon_history',
    'food_referral_logs',
    'food_offer_usages',
    'food_support_tickets',
    'food_restaurant_support_tickets',
    'food_delivery_support_tickets',
    'food_notifications',
    'food_notification_broadcasts',
    'food_delivery_location_logs',
    'food_dining_bookings',
    'food_dining_requests',
    'food_safety_emergency_reports',
    'food_feedback_experiences',
    'account_deletions',
    'food_user_subscriptions',
    'food_franchise_daily_reports',
    'food_franchise_stocks',
    'food_otps',
    'food_refresh_tokens',
    'food_admin_reset_otps',
    'food_delivery_acceptance_locks',
    // Legacy money collections (older schema, may still exist in older databases).
    'food_transactions',
    'food_restaurant_withdrawals',
    'food_delivery_withdrawals',
    'food_delivery_bonus_transactions',
    'food_delivery_cash_deposits',
    'food_price_adjustment_logs',
    'transactions',
    'payments',
    'refunds',
    'settlements',
];

// Legacy wallets: [collection, owner field, keep-ids key, fields zeroed on the kept wallet].
const LEGACY_WALLETS = [
    ['food_user_wallets', 'userId', 'users', ['balance', 'balancePaise', 'referralEarnings', 'referralEarningsPaise', 'totalAdded', 'totalSpent']],
    ['food_restaurant_wallets', 'restaurantId', 'restaurants', ['balance', 'lockedAmount', 'totalEarnings', 'totalSettled']],
    ['food_delivery_wallets', 'deliveryPartnerId', 'partners', ['balance', 'lockedAmount', 'cashInHand', 'totalEarnings', 'totalBonus', 'totalSettled', 'totalDeliveries']],
];

// Collections whose docs belong to a restaurant: docs of removed restaurants are deleted.
const BY_RESTAURANT = [
    ['food_restaurant_menus', ['restaurantId']],
    ['food_restaurant_commissions', ['restaurantId']],
    ['food_items', ['restaurantId']],
    ['food_addons', ['restaurantId']],
    ['food_combos', ['restaurantId']],
    ['food_restaurant_outlet_timings', ['restaurantId']],
    ['payment_restaurant_commissions', ['restaurantId']],
    ['food_dining_restaurants', ['restaurantId']],
    ['food_gourmet_restaurants', ['restaurantId']],
    ['appintroads', ['restaurantId']],
    ['food_offers', ['restaurantId']],
    ['promocodes', ['restaurantId']],
    ['food_categories', ['restaurantId', 'createdByRestaurantId']],
];

// Array fields holding restaurant ids: removed restaurants are pulled out, the doc stays.
const PULL_RESTAURANT_IDS = [
    ['food_hero_banners', 'linkedRestaurantIds'],
    ['food_dining_categories', 'restaurantIds'],
    ['food_landing_settings', 'recommendedRestaurantIds'],
];

const KNOWN = new Set([
    ...WIPE_ALL, ...BY_RESTAURANT.map(([c]) => c), ...PULL_RESTAURANT_IDS.map(([c]) => c), ...LEGACY_WALLETS.map(([c]) => c),
    'food_admin_wallets', 'food_users', 'payment_user_wallets', 'food_restaurants', 'food_delivery_partners',
]);

const argValue = (name) => {
    const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
    return arg ? arg.slice(name.length + 3).trim() : null;
};
const confirmDb = argValue('confirm');
// Restaurant kept among those registered with KEEP_PHONE (several may share the number).
const keepRestaurantName = argValue('restaurant') || 'Birsa Biryani';
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const idVariants = (ids) => ids.flatMap((id) => [id, String(id)]);
const notKept = (field, keptIds) => ({ [field]: { $exists: true, $nin: [null, '', ...idVariants(keptIds)] } });

// Data created on/after this IST date is never deleted (default: today in IST).
const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const keepSinceDate = argValue('keep-since') || todayIst;
const keepSince = new Date(`${keepSinceDate}T00:00:00+05:30`);
if (Number.isNaN(keepSince.getTime())) throw new Error('--keep-since must be YYYY-MM-DD');

const numericFields = (d) => JSON.stringify(Object.fromEntries(Object.entries(d).filter(([k, v]) => typeof v === 'number' && k !== '__v')));

async function main() {
    const uri = process.env.CLEANUP_MONGO_URI || config.mongodbUri;
    if (!uri) throw new Error('No Mongo URI: set CLEANUP_MONGO_URI or the backend .env');
    await mongoose.connect(uri);
    const db = mongoose.connection.db;
    const dbName = db.databaseName;
    const host = uri.replace(/\/\/[^@]*@/, '//<credentials>@').split('/')[2];
    const dryRun = confirmDb !== dbName;
    if (confirmDb && confirmDb !== dbName) throw new Error(`--confirm=${confirmDb} does not match connected DB "${dbName}"`);

    console.log(`\nDatabase: ${dbName} @ ${host}`);
    console.log(dryRun ? 'MODE: DRY RUN (nothing is changed)' : 'MODE: DELETING');
    console.log(`Keeping everything created since ${keepSinceDate} 00:00 IST\n`);

    const existing = new Set((await db.listCollections().toArray()).map((c) => c.name));
    const col = (name) => db.collection(name);
    const keepSinceOid = mongoose.Types.ObjectId.createFromTime(Math.floor(keepSince.getTime() / 1000));
    const newConditions = [{ createdAt: { $gte: keepSince } }, { _id: { $gte: keepSinceOid } }];
    const isNew = { $or: newConditions };
    const isOld = { $nor: newConditions };
    const newIds = async (name) => (existing.has(name) ? (await col(name).find(isNew, { projection: { _id: 1 } }).toArray()).map((d) => d._id) : []);

    const keptUsers = await col('food_users').find({ phone: PHONE_RE }, { projection: { name: 1, phone: 1 } }).toArray();
    const keptRestaurants = await col('food_restaurants').find(
        {
            $or: [{ ownerPhoneLast10: KEEP_PHONE }, { ownerPhone: PHONE_RE }, { primaryContactNumber: PHONE_RE }],
            restaurantName: new RegExp(`^\\s*${escapeRegex(keepRestaurantName)}\\s*$`, 'i'),
        },
        { projection: { restaurantName: 1, ownerPhone: 1 } },
    ).toArray();
    const keptPartners = await col('food_delivery_partners').find({ phone: PHONE_RE }, { projection: { name: 1, phone: 1 } }).toArray();

    console.log('KEEPING:');
    console.log('  customers:        ', keptUsers.map((u) => `${u.name || '-'} (${u.phone})`).join(', ') || 'NONE FOUND');
    console.log('  restaurants:      ', keptRestaurants.map((r) => `${r.restaurantName || '-'} (${r.ownerPhone})`).join(', ') || 'NONE FOUND');
    console.log('  delivery partners:', keptPartners.map((p) => `${p.name || '-'} (${p.phone})`).join(', ') || 'NONE FOUND');

    const missing = [
        !keptUsers.length && 'customer',
        keptRestaurants.length !== 1 && `exactly one restaurant "${keepRestaurantName}" (found ${keptRestaurants.length})`,
        !keptPartners.length && 'delivery partner',
    ].filter(Boolean);
    if (missing.length) {
        const sameNumber = await col('food_restaurants').find(
            { $or: [{ ownerPhoneLast10: KEEP_PHONE }, { ownerPhone: PHONE_RE }] }, { projection: { restaurantName: 1 } },
        ).toArray();
        console.log(`Restaurants registered with ${KEEP_PHONE}: ${sameNumber.map((r) => r.restaurantName).join(', ') || 'none'}`);
        const msg = `Could not find ${missing.join(', ')} with phone ${KEEP_PHONE}`;
        if (!dryRun) throw new Error(`${msg}. Nothing was deleted.`);
        console.log(`WARNING: ${msg}. A real run will refuse to delete.\n`);
    }

    // Accounts created since keepSince survive too, so their linked data must survive with them.
    const todayUsers = await newIds('food_users');
    const todayRestaurants = await newIds('food_restaurants');
    const todayPartners = await newIds('food_delivery_partners');
    console.log(`  + created today: ${todayUsers.length} customers, ${todayRestaurants.length} restaurants, ${todayPartners.length} delivery partners\n`);
    const userIds = [...keptUsers.map((d) => d._id), ...todayUsers];
    const restaurantIds = [...keptRestaurants.map((d) => d._id), ...todayRestaurants];
    const partnerIds = [...keptPartners.map((d) => d._id), ...todayPartners];

    const backupDir = path.resolve(__dirname, '../backups', `go-live-cleanup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    const { EJSON } = mongoose.mongo.BSON;
    const removeMatching = async (name, filter) => {
        if (!existing.has(name)) return;
        const oldFilter = { $and: [filter, isOld] };
        const [count, keptToday] = await Promise.all([
            col(name).countDocuments(oldFilter),
            col(name).countDocuments({ $and: [filter, isNew] }),
        ]);
        console.log(`  ${dryRun ? 'would delete' : 'deleting'} ${String(count).padStart(7)}  ${name}${keptToday ? `   (keeping ${keptToday} from today)` : ''}`);
        if (dryRun || count === 0) return;
        fs.mkdirSync(backupDir, { recursive: true });
        const docs = await col(name).find(oldFilter).toArray();
        fs.writeFileSync(path.join(backupDir, `${name}.json`), EJSON.stringify(docs, { relaxed: false }));
        await col(name).deleteMany({ _id: { $in: docs.map((d) => d._id) } });
    };

    console.log('DELETE ALL (except today):');
    for (const name of WIPE_ALL) await removeMatching(name, {});

    console.log('\nDELETE EXCEPT KEPT ACCOUNTS (and except today):');
    await removeMatching('food_users', { _id: { $nin: userIds } });
    await removeMatching('payment_user_wallets', { userId: { $nin: idVariants(userIds) } });
    await removeMatching('food_restaurants', { _id: { $nin: restaurantIds } });
    await removeMatching('food_delivery_partners', { _id: { $nin: partnerIds } });
    const keptBy = { users: userIds, restaurants: restaurantIds, partners: partnerIds };
    for (const [name, field, keepKey] of LEGACY_WALLETS) {
        await removeMatching(name, { [field]: { $nin: idVariants(keptBy[keepKey]) } });
    }
    for (const [name, fields] of BY_RESTAURANT) {
        await removeMatching(name, fields.length === 1 ? notKept(fields[0], restaurantIds) : { $or: fields.map((f) => notKept(f, restaurantIds)) });
    }

    console.log('\nUNLINK REMOVED RESTAURANTS:');
    for (const [name, field] of PULL_RESTAURANT_IDS) {
        if (!existing.has(name)) continue;
        const filter = { [field]: { $elemMatch: { $nin: idVariants(restaurantIds) } } };
        const count = await col(name).countDocuments(filter);
        console.log(`  ${dryRun ? 'would update' : 'updating'} ${String(count).padStart(7)}  ${name}.${field}`);
        if (!dryRun && count) await col(name).updateMany({}, { $pull: { [field]: { $nin: idVariants(restaurantIds) } } });
    }
    if (!dryRun) {
        await col('food_delivery_partners').updateMany(notKept('restaurantId', restaurantIds), { $set: { restaurantId: null } });
    }

    // Balances are reported, not reset, so today's real money is never touched.
    console.log('\nBALANCES LEFT ON KEPT ACCOUNTS (not changed):');
    const walletChecks = [
        ['payment_user_wallets', 'userId', keptUsers], ['food_user_wallets', 'userId', keptUsers],
        ['food_restaurant_wallets', 'restaurantId', keptRestaurants], ['food_delivery_wallets', 'deliveryPartnerId', keptPartners],
    ];
    for (const [name, field, owners] of walletChecks) {
        if (!existing.has(name) || !owners.length) continue;
        const docs = await col(name).find({ [field]: { $in: idVariants(owners.map((o) => o._id)) } }).toArray();
        docs.forEach((d) => console.log(`  ${name}: ${numericFields(d)}`));
    }
    if (existing.has('food_admin_wallets')) {
        (await col('food_admin_wallets').find().toArray()).forEach((d) => console.log(`  food_admin_wallets: ${numericFields(d)}`));
    }

    const untouched = [...existing].filter((n) => !KNOWN.has(n) && !n.startsWith('system.')).sort();
    const counts = await Promise.all(untouched.map((n) => col(n).estimatedDocumentCount()));
    console.log('\nNOT TOUCHED (settings / config / unknown):');
    untouched.forEach((n, i) => console.log(`  ${String(counts[i]).padStart(7)}  ${n}`));

    if (dryRun) console.log(`\nDry run only. To delete for real:\n  node scripts/go-live-cleanup.js --confirm=${dbName}\n`);
    else console.log(`\nDone. Backup of deleted documents: ${backupDir}\n`);
}

main()
    .catch((err) => { console.error('\nFAILED:', err.message); process.exitCode = 1; })
    .finally(() => mongoose.disconnect());
