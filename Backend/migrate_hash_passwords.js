// ── migrate_hash_passwords.js ──────────────────────────────
// สคริปต์รันครั้งเดียว: แฮชรหัสผ่านที่ยังเป็น plaintext ในตาราง users ให้เป็น bcrypt
// idempotent — แถวที่เป็นแฮชอยู่แล้วจะถูกข้าม
// รันในคอนเทนเนอร์ backend (DB_* env มีอยู่แล้ว) หรือรันในเครื่องด้วยการตั้ง env DB_*
//   node migrate_hash_passwords.js
const bcrypt = require('bcryptjs');
const dbPool = require('./config/db');

const BCRYPT_ROUNDS = 10;
function isBcryptHash(s) { return typeof s === 'string' && /^\$2[aby]\$/.test(s); }

(async () => {
    let hashed = 0;
    let skipped = 0;
    try {
        const [rows] = await dbPool.execute('SELECT id, password FROM users');
        for (const row of rows) {
            if (isBcryptHash(row.password)) {
                skipped++;
                continue;
            }
            const newHash = await bcrypt.hash(row.password, BCRYPT_ROUNDS);
            await dbPool.execute('UPDATE users SET password = ? WHERE id = ?', [newHash, row.id]);
            hashed++;
        }
        console.log(`✅ เสร็จสิ้น: hashed ${hashed} / skipped ${skipped}`);
    } catch (err) {
        console.error('❌ migration ล้มเหลว:', err.message);
        process.exitCode = 1;
    } finally {
        await dbPool.end();
    }
})();
