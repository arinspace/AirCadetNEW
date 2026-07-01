const express = require('express');
const cors = require('cors');
const dbPool = require('./config/db');

const app = express();
app.use(cors());
app.use(express.json());

// ── Middleware: ตรวจสอบสิทธิ์ admin/commander ──────────────
// อ่าน username ผู้เรียกจาก header 'x-username' แล้ว query role จริงจาก DB มาเช็คซ้ำ
async function requireAdmin(req, res, next) {
    const actorUsername = req.headers['x-username'];

    if (!actorUsername) {
        return res.status(401).json({ success: false, message: 'กรุณาระบุตัวตนผู้ใช้งาน (x-username header)' });
    }

    try {
        const [rows] = await dbPool.execute(
            'SELECT role FROM users WHERE username = ?',
            [actorUsername]
        );

        if (rows.length === 0) {
            return res.status(401).json({ success: false, message: 'ไม่พบผู้ใช้งานนี้ในระบบ' });
        }

        const actorRole = rows[0].role;
        if (actorRole !== 'admin' && actorRole !== 'commander') {
            return res.status(403).json({ success: false, message: 'ท่านไม่มีสิทธิ์ดำเนินการนี้' });
        }

        next();
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
}

// ── Middleware: อนุญาตเฉพาะเจ้าของบัญชี หรือ admin/commander ──
// ใช้กับ endpoint ที่ผู้ใช้ทั่วไปควรแก้ไขข้อมูลของ "ตัวเอง" ได้ (เช่น แก้โปรไฟล์)
// แต่ admin/commander ก็ยังสามารถแก้แทนได้เช่นกัน
async function requireSelfOrAdmin(req, res, next) {
    const actorUsername = req.headers['x-username'];
    const targetUsername = req.params.username;

    if (!actorUsername) {
        return res.status(401).json({ success: false, message: 'กรุณาระบุตัวตนผู้ใช้งาน (x-username header)' });
    }

    // เจ้าของบัญชีแก้ไขข้อมูลตัวเอง อนุญาตทันที
    if (actorUsername === targetUsername) {
        return next();
    }

    try {
        const [rows] = await dbPool.execute(
            'SELECT role FROM users WHERE username = ?',
            [actorUsername]
        );

        if (rows.length === 0) {
            return res.status(401).json({ success: false, message: 'ไม่พบผู้ใช้งานนี้ในระบบ' });
        }

        const actorRole = rows[0].role;
        if (actorRole !== 'admin' && actorRole !== 'commander') {
            return res.status(403).json({ success: false, message: 'ท่านไม่มีสิทธิ์ดำเนินการนี้' });
        }

        next();
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
}

// ── /api/register ──────────────────────────────────────────
app.post('/api/register', async (req, res) => {
    const {
        student_id, username, password, rank_title, first_name, last_name,
        nickname, citizen_id, phone, department, squadron_class, class_generation,
        chronic_disease, drug_food_allergies, blood_type, year, role, position
    } = req.body;

    try {
        const userSql = `
    INSERT INTO users
        (student_id, username, password, rank_title, first_name, last_name,
        nickname, citizen_id, blood_type, phone, department, squadron_class,
        year, class_generation, role, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

        const [userResult] = await dbPool.execute(userSql, [
        student_id, username, password, rank_title, first_name, last_name,
        nickname, citizen_id, blood_type, phone, department, squadron_class,
        year, class_generation, role, position || null
    ]);

        await dbPool.execute(
            `INSERT INTO health_profiles (user_id, chronic_disease, drug_food_allergies) VALUES (?, ?, ?)`,
            [userResult.insertId, chronic_disease, drug_food_allergies]
        );

        res.status(201).json({ success: true, message: 'ลงทะเบียนสำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'ฐานข้อมูลขัดข้อง หรือข้อมูลซ้ำซ้อน' });
    }
});

// ── /api/login ─────────────────────────────────────────────
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;

    try {
        const sql = `
            SELECT
                u.id, u.student_id, u.username,
                u.rank_title, u.first_name, u.last_name, u.nickname,
                u.citizen_id, u.blood_type,
                u.phone, u.department, u.squadron_class,
                u.class_generation, u.year, u.role, u.position,
                u.approved,
                h.chronic_disease, h.drug_food_allergies
            FROM users u
            LEFT JOIN health_profiles h ON u.id = h.user_id
            WHERE u.username = ? AND u.password = ?`;

        const [rows] = await dbPool.execute(sql, [username, password]);

        if (rows.length === 0) {
            return res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        }

        res.json({ success: true, user: rows[0] });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── /api/users/search (GET) ──────────────────────────────────
// ดูรายชื่อได้ทุกคนที่ login แล้ว (ไม่จำกัดเฉพาะ admin) เพราะหน้า cadet-status ใช้แสดงยอดกำลังพลทั่วไป
app.get('/api/users/search', async (req, res) => {
    const { q } = req.query;

    try {
        let sql = `
            SELECT
                id, student_id, username, rank_title, first_name, last_name,
                nickname, phone, department, squadron_class, year,
                class_generation, role, position, approved, current_status
            FROM users`;
        const params = [];

        if (q) {
            sql += `
            WHERE username LIKE ? OR student_id LIKE ?
               OR first_name LIKE ? OR last_name LIKE ? OR nickname LIKE ?`;
            const like = `%${q}%`;
            params.push(like, like, like, like, like);
        }

        sql += ' ORDER BY created_at DESC';

        const [rows] = await dbPool.execute(sql, params);
        res.json({ success: true, users: rows });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── /api/users/:username/approve (PUT) — เฉพาะ admin/commander ──
app.put('/api/users/:username/approve', requireAdmin, async (req, res) => {
    const { username } = req.params;

    try {
        const [result] = await dbPool.execute(
            'UPDATE users SET approved = TRUE WHERE username = ?',
            [username]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }

        res.json({ success: true, message: 'อนุมัติบัญชีสำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── /api/users/:username/role (PUT) — เฉพาะ admin/commander ────
app.put('/api/users/:username/role', requireAdmin, async (req, res) => {
    const { username } = req.params;
    const { role } = req.body;

    const allowedRoles = ['aircadet', 'admin', 'commander'];
    if (!allowedRoles.includes(role)) {
        return res.status(400).json({ success: false, message: 'role ไม่ถูกต้อง' });
    }

    try {
        const [result] = await dbPool.execute(
            'UPDATE users SET role = ? WHERE username = ?',
            [role, username]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }

        res.json({ success: true, message: 'เปลี่ยนสิทธิ์สำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── /api/users/:username/status (PUT) — เฉพาะ admin/commander ──
// ✅ ใหม่: ใช้บันทึกสถานะกำลังพลประจำวัน (ปกติ/ลา/ป่วย/ขาด) ลง DB จริง
app.put('/api/users/:username/status', requireAdmin, async (req, res) => {
    const { username } = req.params;
    const { current_status } = req.body;

    const allowedStatus = ['ปกติ', 'ลา', 'ป่วย', 'ขาด'];
    if (!allowedStatus.includes(current_status)) {
        return res.status(400).json({ success: false, message: 'สถานะไม่ถูกต้อง' });
    }

    try {
        const [result] = await dbPool.execute(
            'UPDATE users SET current_status = ? WHERE username = ?',
            [current_status, username]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }

        res.json({ success: true, message: 'บันทึกสถานะสำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── /api/users/:username/profile (PUT) — เจ้าของบัญชีหรือ admin/commander ──
// ✅ ใหม่ (แก้ BUG-10): endpoint สำหรับบันทึกโปรไฟล์ส่วนตัวลง DB จริง
// (ก่อนหน้านี้หน้า dashboard.html เขียนแค่ลง localStorage เท่านั้น ทำให้ข้อมูล
//  ไม่ sync กับเซิร์ฟเวอร์ และหายไปเมื่อ login จากอุปกรณ์ใหม่)
app.put('/api/users/:username/profile', requireSelfOrAdmin, async (req, res) => {
    const { username } = req.params;
    const {
        rank_title, first_name, last_name, phone, department,
        squadron_class, year, class_generation, position,
        chronic_disease, drug_food_allergies,
    } = req.body;

    // สร้าง SQL UPDATE แบบไดนามิก โดยอัปเดตเฉพาะฟิลด์ที่ถูกส่งมาจริง (ไม่ใช่ undefined)
    // เพื่อไม่ให้ค่าที่ไม่ได้ส่งมาถูกเขียนทับด้วยค่าว่าง
    const updatableFields = {
        rank_title, first_name, last_name, phone, department,
        squadron_class, year, class_generation, position,
    };

    const setClauses = [];
    const values = [];
    for (const [key, val] of Object.entries(updatableFields)) {
        if (val !== undefined) {
            setClauses.push(`${key} = ?`);
            values.push(val);
        }
    }

    try {
        // ต้องมีผู้ใช้นี้อยู่จริงก่อน
        const [userRows] = await dbPool.execute(
            'SELECT id FROM users WHERE username = ?',
            [username]
        );
        if (userRows.length === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }
        const userId = userRows[0].id;

        if (setClauses.length > 0) {
            values.push(username);
            const [result] = await dbPool.execute(
                `UPDATE users SET ${setClauses.join(', ')} WHERE username = ?`,
                values
            );
            if (result.affectedRows === 0) {
                return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
            }
        }

        // อัปเดต health_profiles เฉพาะเมื่อมีการส่งฟิลด์ที่เกี่ยวข้องมา
        // ใช้ INSERT ... ON DUPLICATE KEY UPDATE เพื่อรองรับทั้งกรณีที่ยังไม่มีแถวและมีอยู่แล้ว
        // (สมมติว่า health_profiles.user_id เป็นคีย์ที่ไม่ซ้ำ เหมือนที่ /api/register ใช้งาน)
        if (chronic_disease !== undefined || drug_food_allergies !== undefined) {
            const [existing] = await dbPool.execute(
                'SELECT chronic_disease, drug_food_allergies FROM health_profiles WHERE user_id = ?',
                [userId]
            );

            const nextChronic   = chronic_disease   !== undefined ? chronic_disease   : (existing[0]?.chronic_disease   ?? null);
            const nextAllergies = drug_food_allergies !== undefined ? drug_food_allergies : (existing[0]?.drug_food_allergies ?? null);

            if (existing.length > 0) {
                await dbPool.execute(
                    'UPDATE health_profiles SET chronic_disease = ?, drug_food_allergies = ? WHERE user_id = ?',
                    [nextChronic, nextAllergies, userId]
                );
            } else {
                await dbPool.execute(
                    'INSERT INTO health_profiles (user_id, chronic_disease, drug_food_allergies) VALUES (?, ?, ?)',
                    [userId, nextChronic, nextAllergies]
                );
            }
        }

        // ส่งข้อมูลผู้ใช้ล่าสุดกลับไป เพื่อให้ frontend sync กับ DB ได้ตรงกัน
        const [updatedRows] = await dbPool.execute(
            `SELECT
                u.id, u.student_id, u.username,
                u.rank_title, u.first_name, u.last_name, u.nickname,
                u.citizen_id, u.blood_type,
                u.phone, u.department, u.squadron_class,
                u.class_generation, u.year, u.role, u.position,
                u.approved,
                h.chronic_disease, h.drug_food_allergies
             FROM users u
             LEFT JOIN health_profiles h ON u.id = h.user_id
             WHERE u.username = ?`,
            [username]
        );

        res.json({ success: true, message: 'บันทึกโปรไฟล์สำเร็จ', user: updatedRows[0] });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── /api/users/:username (DELETE) — เฉพาะ admin/commander ──────
app.delete('/api/users/:username', requireAdmin, async (req, res) => {
    const { username } = req.params;

    try {
        const [result] = await dbPool.execute(
            'DELETE FROM users WHERE username = ?',
            [username]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }

        res.json({ success: true, message: 'ลบผู้ใช้สำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

app.listen(5000, () => console.log('Backend server running on port 5000'));