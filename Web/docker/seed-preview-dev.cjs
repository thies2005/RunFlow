const bcrypt = require('bcryptjs');
const { Client } = require('pg');

async function seedPreviewDev() {
    const databaseUrl = new URL(process.env.DATABASE_URL);
    if (!/^db-pr-[1-9]\d*$/.test(databaseUrl.hostname)) {
        console.log('Skipping dev account setup outside a Coolify PR database.');
        return;
    }

    const password = process.env.PREVIEW_DEV_PASSWORD;
    if (!password || password.length < 24 || Buffer.byteLength(password) > 72) {
        throw new Error('PREVIEW_DEV_PASSWORD must be at least 24 characters and at most 72 bytes.');
    }

    const client = new Client({ connectionString: databaseUrl.toString() });
    const passwordHash = await bcrypt.hash(password, 12);
    await client.connect();
    try {
        const result = await client.query(
            `INSERT INTO "User" (id, email, name, "emailVerified", "passwordHash", "authMethod", "updatedAt")
             VALUES ('runflow-preview-dev', 'dev@runflow.test', 'RunFlow Dev', now(), $1, 'email', now())
             ON CONFLICT (email) DO UPDATE SET "passwordHash" = excluded."passwordHash", "updatedAt" = now()
             WHERE "User".id = excluded.id AND "User"."isAdmin" = false`,
            [passwordHash],
        );
        if (result.rowCount !== 1) {
            throw new Error('An existing user conflicts with the configured preview dev account.');
        }
    } finally {
        await client.end();
    }

    console.log('Preview dev account ready: dev@runflow.test');
}

seedPreviewDev().catch((error) => {
    if (error.code) {
        console.error('Preview dev account setup failed (database error %s).', error.code);
    } else {
        console.error('Preview dev account setup failed:', error.message);
    }
    process.exitCode = 1;
});
