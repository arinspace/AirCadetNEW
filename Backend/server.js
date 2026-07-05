const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const bcrypt = require('bcryptjs');
const dbPool = require('./config/db');

// ── ค่าคงที่/ตัวช่วยสำหรับการแฮชรหัสผ่าน (bcrypt) ──
const BCRYPT_ROUNDS = 10;
function isBcryptHash(s) { return typeof s === 'string' && /^\$2[aby]\$/.test(s); }

const app = express();
app.use(cors());
app.use(express.json());

// ══════════════════════════════════════════════════════════
// ตารางจำหน่ายยอด (Roll Call Schedule) — single source of truth
// แยกตามวันธรรมดา (จ–ศ) และวันหยุดสุดสัปดาห์ (ส–อา)
// ══════════════════════════════════════════════════════════
const ROLLCALL_SCHEDULE = {
    weekday: [
        { row: '0530', label: 'จ–ศ เช้า' },
        { row: '1800', label: 'แถวเย็น' },
        { row: '2000', label: 'แถวกลางคืน' },
        { row: '2100', label: 'แถวกองพัน' },
        { row: 'พักบ้าน', label: 'แถวปล่อยพักบ้าน' },
    ],
    weekend: [
        { row: '0800', label: 'ส–อา เช้า' },
        { row: '1800', label: 'แถวเย็น' },
        { row: '2000', label: 'แถวกลางคืน' },
        { row: 'พักบ้าน', label: 'แถวปล่อยพักบ้าน' },
    ],
};

// ── Helper: ระบุประเภทวัน (weekday/weekend) ตามเวลา Asia/Bangkok ──
// เสาร์(6)/อาทิตย์(0) => weekend, ที่เหลือ => weekday
function getDayType(date = new Date()) {
    const bkk = new Date(date.toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }));
    const day = bkk.getDay();
    return (day === 0 || day === 6) ? 'weekend' : 'weekday';
}

// ── Helper: ตารางจำหน่ายยอดของวันนี้ (ตาม Asia/Bangkok) ──
function getTodaySchedule() {
    return ROLLCALL_SCHEDULE[getDayType()];
}

// ── Helper: คำนวณกองพันจากชื่อกองร้อย/สังกัด (ใช้ตรรกะเดียวกับ frontend) ──
// กองร้อยที่ 1-2 => กองพันที่ 1, กองร้อยที่ 3-4 => กองพันที่ 2, อื่นๆ ใช้ชื่อเดิม
function deriveBattalion(department) {
    const d = department || '';
    const match = d.match(/\d+/);
    const num = match ? parseInt(match[0]) : 0;
    if (num >= 1 && num <= 2) return 'กองพันที่ 1';
    if (num >= 3 && num <= 4) return 'กองพันที่ 2';
    return d || 'ไม่ระบุกองพัน';
}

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

// ── Middleware: ตรวจสอบว่าเป็นผู้ใช้ที่ล็อกอินแล้ว (ทุก role) ──
// อ่าน username ผู้เรียกจาก header 'x-username' แล้วยืนยันว่ามีในระบบจริง
// ใช้กับ endpoint แบบ read-only ที่ควรเปิดให้ผู้ใช้ที่ล็อกอินทุกคน แต่ไม่เปิดสาธารณะ
async function requireUser(req, res, next) {
    const actorUsername = req.headers['x-username'];

    if (!actorUsername) {
        return res.status(401).json({ success: false, message: 'กรุณาระบุตัวตนผู้ใช้งาน (x-username header)' });
    }

    try {
        const [rows] = await dbPool.execute(
            'SELECT id FROM users WHERE username = ?',
            [actorUsername]
        );

        if (rows.length === 0) {
            return res.status(401).json({ success: false, message: 'ไม่พบผู้ใช้งานนี้ในระบบ' });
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

// ── Middleware: ดึงข้อมูลผู้เรียก (username, department, year, role) ──
// ใช้กับ endpoint จำหน่ายยอด เพื่อคำนวณกองพันและสิทธิ์ "ดูทุกกองพัน" (ปี 5 / admin / commander)
async function attachActor(req, res, next) {
    const actorUsername = req.headers['x-username'];

    if (!actorUsername) {
        return res.status(401).json({ success: false, message: 'กรุณาระบุตัวตนผู้ใช้งาน (x-username header)' });
    }

    try {
        const [rows] = await dbPool.execute(
            'SELECT id, username, department, year, role FROM users WHERE username = ?',
            [actorUsername]
        );

        if (rows.length === 0) {
            return res.status(401).json({ success: false, message: 'ไม่พบผู้ใช้งานนี้ในระบบ' });
        }

        const actor = rows[0];
        actor.battalion = deriveBattalion(actor.department);
        actor.canSeeAllBattalions = actor.role === 'admin' || actor.role === 'commander' || parseInt(actor.year) === 5;
        req.actor = actor;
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

    // ── ตรวจสอบข้อมูลที่จำเป็นก่อนแตะฐานข้อมูล (คืน 400 แทน 500) ──
    if (!student_id || !username || !password || !first_name || !last_name) {
        return res.status(400).json({
            success: false,
            message: 'กรุณากรอกข้อมูลที่จำเป็นให้ครบถ้วน (รหัสนักเรียน, ชื่อผู้ใช้, รหัสผ่าน, ชื่อ, นามสกุล)'
        });
    }
    if (String(password).length < 4) {
        return res.status(400).json({ success: false, message: 'รหัสผ่านสั้นเกินไป' });
    }
    if (year !== undefined && year !== null && year !== '') {
        const yearNum = Number(year);
        if (!Number.isInteger(yearNum) || yearNum < 1 || yearNum > 5) {
            return res.status(400).json({ success: false, message: 'ชั้นปีไม่ถูกต้อง' });
        }
    }

    try {
        const hashed = await bcrypt.hash(password, BCRYPT_ROUNDS);
        const userSql = `
    INSERT INTO users
        (student_id, username, password, rank_title, first_name, last_name,
        nickname, citizen_id, blood_type, phone, department, squadron_class,
        year, class_generation, role, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

        const [userResult] = await dbPool.execute(userSql, [
        student_id, username, hashed, rank_title ?? null, first_name, last_name,
        nickname ?? null, citizen_id ?? null, blood_type ?? null, phone ?? null, department ?? null, squadron_class ?? null,
        year ?? null, class_generation ?? null, role || 'aircadet', position || null
    ]);

        await dbPool.execute(
            `INSERT INTO health_profiles (user_id, chronic_disease, drug_food_allergies) VALUES (?, ?, ?)`,
            [userResult.insertId, chronic_disease ?? null, drug_food_allergies ?? null]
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
                u.id, u.student_id, u.username, u.password,
                u.rank_title, u.first_name, u.last_name, u.nickname,
                u.citizen_id, u.blood_type,
                u.phone, u.department, u.squadron_class,
                u.class_generation, u.year, u.role, u.position,
                u.approved,
                h.chronic_disease, h.drug_food_allergies
            FROM users u
            LEFT JOIN health_profiles h ON u.id = h.user_id
            WHERE u.username = ?`;

        const [rows] = await dbPool.execute(sql, [username]);

        if (rows.length === 0) {
            return res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        }

        const user = rows[0];
        const stored = user.password;

        // ── ตรวจรหัสผ่านแบบ self-healing (ไม่ล็อกใครออก) ──
        let ok;
        if (isBcryptHash(stored)) {
            ok = await bcrypt.compare(password, stored);
        } else {
            // แถวเก่าเก็บรหัสผ่านแบบ plaintext → เทียบตรง ๆ แล้วอัปเกรดเป็นแฮชทันทีถ้าถูก
            ok = (password === stored);
            if (ok) {
                const upgraded = await bcrypt.hash(password, BCRYPT_ROUNDS);
                await dbPool.execute('UPDATE users SET password = ? WHERE id = ?', [upgraded, user.id]);
            }
        }

        if (!ok) {
            return res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        }

        // ห้ามส่งแฮช/รหัสผ่านกลับไปฝั่ง client
        delete user.password;

        res.json({ success: true, user });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── /api/users/search (GET) ──────────────────────────────────
// ดูรายชื่อได้ทุกคนที่ login แล้ว (ไม่จำกัดเฉพาะ admin) เพราะหน้า cadet-status/rollcall ใช้แสดงยอดกำลังพลทั่วไป
app.get('/api/users/search', requireUser, async (req, res) => {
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
// ใช้บันทึกสถานะกำลังพลประจำวัน (ปกติ/ลา/ป่วย/ขาด) ลง DB จริง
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
// endpoint สำหรับบันทึกโปรไฟล์ส่วนตัวลง DB จริง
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

// ══════════════════════════════════════════════════════════
// ระบบจำหน่ายยอด (Roll Call) — ใหม่
// ── กฎการมองเห็นข้อมูล ──
//   - นักเรียนปี 1-4: เห็น/บันทึกได้เฉพาะกองพันของตนเองเท่านั้น
//   - นักเรียนปี 5 หรือ admin/commander: เห็นได้ทุกกองพัน (query scope=all)
// ══════════════════════════════════════════════════════════

// ── /api/rollcall-schedule (GET) — ตารางจำหน่ายยอดของวันนี้ (ผู้ใช้ที่ล็อกอินแล้ว) ──
app.get('/api/rollcall-schedule', requireUser, (req, res) => {
    const day_type = getDayType();
    res.json({ success: true, day_type, rows: ROLLCALL_SCHEDULE[day_type] });
});

// ── /api/rollcalls (POST) — บันทึกการจำหน่ายยอด ──
// บันทึกได้เฉพาะกองพันของตนเอง เว้นแต่เป็น admin/commander หรือปี 5 ที่จะระบุกองพันอื่นได้
app.post('/api/rollcalls', attachActor, async (req, res) => {
    const { row_time, note, battalion, leave_status, transport, dropoff_location } = req.body;

    if (!row_time) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุแถวที่ต้องการรายงาน' });
    }

    // ── ตรวจสอบว่าแถวที่รายงานอยู่ในตารางจำหน่ายยอดของวันนี้ ──
    const validRows = getTodaySchedule().map(s => s.row);
    if (!validRows.includes(row_time)) {
        return res.status(400).json({ success: false, message: `แถว ${row_time} ไม่อยู่ในตารางจำหน่ายยอดของวันนี้` });
    }

    // ── ตรวจสอบข้อมูลบังคับสำหรับแถวปล่อยกลับบ้าน (กันกรณีข้ามหน้าบ้านมายิง API ตรงๆ) ──
    const allowedLeaveStatus = ['กลับบ้าน', 'อยู่เวร', 'กัก', 'อยู่โรง'];
    const allowedTransport = ['รถโรงเรียน', 'รถส่วนตัว'];
    const allowedDropoff = ['ดอนเมือง', 'ฟิวเจอร์'];

    let safeLeaveStatus = null, safeTransport = null, safeDropoff = null;

    if (row_time === 'พักบ้าน') {
        if (!leave_status || !allowedLeaveStatus.includes(leave_status)) {
            return res.status(400).json({ success: false, message: 'กรุณาเลือกสถานะการปล่อย (กลับบ้าน/อยู่เวร/กัก/อยู่โรง)' });
        }
        safeLeaveStatus = leave_status;

        if (leave_status === 'กลับบ้าน') {
            if (!transport || !allowedTransport.includes(transport)) {
                return res.status(400).json({ success: false, message: 'กรุณาเลือกพาหนะที่ใช้เดินทางกลับบ้าน' });
            }
            safeTransport = transport;

            if (transport === 'รถโรงเรียน') {
                if (!dropoff_location || !allowedDropoff.includes(dropoff_location)) {
                    return res.status(400).json({ success: false, message: 'กรุณาเลือกจุดลงรถโรงเรียน' });
                }
                safeDropoff = dropoff_location;
            }
        }
    }

    // กำหนดกองพันเป้าหมาย: ค่าเริ่มต้นคือกองพันของผู้ใช้เอง
    let targetBattalion = req.actor.battalion;

    // ถ้าระบุกองพันมาต่างจากของตนเอง ต้องมีสิทธิ์ "ดูทุกกองพัน" เท่านั้น
    if (battalion && battalion !== req.actor.battalion) {
        if (!req.actor.canSeeAllBattalions) {
            return res.status(403).json({ success: false, message: 'ท่านไม่มีสิทธิ์บันทึกยอดของกองพันอื่น' });
        }
        targetBattalion = battalion;
    }

    try {
        const [result] = await dbPool.execute(
            `INSERT INTO roll_calls (battalion, row_time, note, submitted_by, leave_status, transport, dropoff_location)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [targetBattalion, row_time, note || null, req.actor.id, safeLeaveStatus, safeTransport, safeDropoff]
        );

        res.status(201).json({
            success: true,
            message: 'บันทึกการจำหน่ายยอดสำเร็จ',
            rollcall: {
                id: result.insertId,
                battalion: targetBattalion,
                row_time,
                note: note || null,
                leave_status: safeLeaveStatus,
                transport: safeTransport,
                dropoff_location: safeDropoff,
                submitted_by: req.actor.username,
            },
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── /api/rollcalls (GET) — ดูประวัติการจำหน่ายยอด ──
// query params: scope=own|all, battalion=<ชื่อกองพัน> (บังคับเมื่อ scope=own)
app.get('/api/rollcalls', attachActor, async (req, res) => {
    const { scope, battalion } = req.query;
    const wantsAll = scope === 'all';

    if (wantsAll && !req.actor.canSeeAllBattalions) {
        return res.status(403).json({ success: false, message: 'ท่านไม่มีสิทธิ์ดูข้อมูลทุกกองพัน' });
    }

    // กองพันที่จะ query: ถ้าไม่ได้ขอดูทั้งหมด บังคับใช้กองพันของผู้เรียกเสมอ (กันการปลอมพารามิเตอร์)
    const targetBattalion = wantsAll ? (battalion || null) : req.actor.battalion;

    try {
        let sql = `
            SELECT
                rc.id, rc.battalion, rc.row_time, rc.note, rc.created_at AS submitted_at,
                rc.leave_status, rc.transport, rc.dropoff_location,
                u.username AS submitted_by, u.rank_title, u.first_name, u.last_name
            FROM roll_calls rc
            JOIN users u ON u.id = rc.submitted_by`;
        const params = [];

        if (targetBattalion) {
            sql += ' WHERE rc.battalion = ?';
            params.push(targetBattalion);
        }

        sql += ' ORDER BY rc.created_at DESC LIMIT 100';

        const [rows] = await dbPool.execute(sql, params);
        const rollcalls = rows.map(r => ({
            id: r.id,
            battalion: r.battalion,
            row_time: r.row_time,
            note: r.note,
            submitted_at: r.submitted_at,
            leave_status: r.leave_status,
            transport: r.transport,
            dropoff_location: r.dropoff_location,
            submitted_by: r.submitted_by,
            submitted_by_name: `${r.rank_title || 'นนอ.'} ${r.first_name} ${r.last_name}`.trim(),
        }));

        res.json({ success: true, rollcalls });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ══════════════════════════════════════════════════════════
// Helper: sanitize ข้อความก่อนบันทึกลง DB (กัน XSS / script injection)
// ══════════════════════════════════════════════════════════
function sanitizeText(input) {
    if (input === undefined || input === null) return null;
    return String(input)
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<[^>]*>/g, '')
        .trim();
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

// ══════════════════════════════════════════════════════════
// ฝอ 2 — NOTAC ประจำวัน
// ══════════════════════════════════════════════════════════

// ── GET /api/notac/:dateKey — ดึง NOTAC ประจำวัน (ผู้ใช้ที่ล็อกอินแล้ว) ──
app.get('/api/notac/:dateKey', requireUser, async (req, res) => {
    const { dateKey } = req.params;

    if (!DATE_KEY_RE.test(dateKey)) {
        return res.status(400).json({ success: false, message: 'รูปแบบวันที่ไม่ถูกต้อง (YYYY-MM-DD)' });
    }

    try {
        const [rows] = await dbPool.execute(
            'SELECT * FROM notac_daily WHERE date_key = ?',
            [dateKey]
        );
        res.json({ success: true, notac: rows.length ? rows[0] : null });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── PUT /api/notac/:dateKey — แก้ไข NOTAC (upsert, เฉพาะ admin/commander) ──
app.put('/api/notac/:dateKey', requireAdmin, async (req, res) => {
    const { dateKey } = req.params;

    if (!DATE_KEY_RE.test(dateKey)) {
        return res.status(400).json({ success: false, message: 'รูปแบบวันที่ไม่ถูกต้อง (YYYY-MM-DD)' });
    }

    const weather_desc = sanitizeText(req.body.weather_desc);
    const notam_text   = sanitizeText(req.body.notam_text);
    const alerts       = sanitizeText(req.body.alerts);
    const wind_kt      = req.body.wind_kt !== undefined && req.body.wind_kt !== '' ? parseInt(req.body.wind_kt) : null;
    const visibility_m = req.body.visibility_m !== undefined && req.body.visibility_m !== '' ? parseInt(req.body.visibility_m) : null;
    const updated_by   = req.headers['x-username'] || null;

    try {
        await dbPool.execute(
            `INSERT INTO notac_daily (date_key, weather_desc, wind_kt, visibility_m, notam_text, alerts, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                weather_desc = VALUES(weather_desc),
                wind_kt = VALUES(wind_kt),
                visibility_m = VALUES(visibility_m),
                notam_text = VALUES(notam_text),
                alerts = VALUES(alerts),
                updated_by = VALUES(updated_by)`,
            [dateKey, weather_desc, Number.isNaN(wind_kt) ? null : wind_kt, Number.isNaN(visibility_m) ? null : visibility_m, notam_text, alerts, updated_by]
        );

        const [rows] = await dbPool.execute(
            'SELECT * FROM notac_daily WHERE date_key = ?',
            [dateKey]
        );
        res.json({ success: true, message: 'บันทึก NOTAC สำเร็จ', notac: rows[0] });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ══════════════════════════════════════════════════════════
// ฝอ 3 — เวรประจำวัน (Duty Roster + Duty Logs)
// ══════════════════════════════════════════════════════════

const DUTY_KINDS = ['GUARD', 'PATROL', 'CADET_OF_DAY', 'OFFICER_OF_DAY'];

// ── GET /api/duty-roster?date=YYYY-MM-DD ──
app.get('/api/duty-roster', requireUser, async (req, res) => {
    const date = req.query.date;

    if (!date || !DATE_KEY_RE.test(date)) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุวันที่ (?date=YYYY-MM-DD)' });
    }

    try {
        const [rows] = await dbPool.execute(
            'SELECT * FROM duty_roster WHERE date_key = ? ORDER BY kind, building, slot, id',
            [date]
        );
        res.json({ success: true, roster: rows });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── POST /api/duty-roster — เพิ่มรายการเวร (เฉพาะ admin/commander) ──
app.post('/api/duty-roster', requireAdmin, async (req, res) => {
    const date_key      = req.body.date_key;
    const kind          = req.body.kind;
    const building      = sanitizeText(req.body.building);
    const slot          = sanitizeText(req.body.slot);
    const assignee_name = sanitizeText(req.body.assignee_name);
    const role_label    = sanitizeText(req.body.role_label);
    const phone         = sanitizeText(req.body.phone);

    if (!date_key || !DATE_KEY_RE.test(date_key)) {
        return res.status(400).json({ success: false, message: 'รูปแบบวันที่ไม่ถูกต้อง (YYYY-MM-DD)' });
    }
    if (!DUTY_KINDS.includes(kind)) {
        return res.status(400).json({ success: false, message: 'ประเภทเวรไม่ถูกต้อง' });
    }
    if (!assignee_name) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุชื่อผู้เข้าเวร' });
    }

    try {
        const [result] = await dbPool.execute(
            `INSERT INTO duty_roster (date_key, kind, building, slot, assignee_name, role_label, phone)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [date_key, kind, building, slot, assignee_name, role_label, phone]
        );

        // ── Link กับ NOTAC: เมื่อ add น.เวร นนอ./นายทหาร → อัปเดต notac_daily.duty_note ──
        if (kind === 'CADET_OF_DAY' || kind === 'OFFICER_OF_DAY') {
            const label = kind === 'CADET_OF_DAY' ? 'น.เวร นนอ.' : 'น.เวร นายทหาร';
            const noteLine = `${label}: ${assignee_name}${role_label ? ' (' + role_label + ')' : ''}`;
            await dbPool.execute(
                `INSERT INTO notac_daily (date_key, duty_note)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE
                    duty_note = CONCAT_WS('\n', NULLIF(duty_note, ''), VALUES(duty_note))`,
                [date_key, noteLine]
            );
        }

        res.status(201).json({ success: true, message: 'เพิ่มรายการเวรสำเร็จ', id: result.insertId });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── DELETE /api/duty-roster/:id (เฉพาะ admin/commander) ──
app.delete('/api/duty-roster/:id', requireAdmin, async (req, res) => {
    try {
        const [result] = await dbPool.execute(
            'DELETE FROM duty_roster WHERE id = ?',
            [req.params.id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบรายการนี้' });
        }
        res.json({ success: true, message: 'ลบรายการเวรสำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── GET /api/duty-logs?date=YYYY-MM-DD ──
app.get('/api/duty-logs', requireUser, async (req, res) => {
    const date = req.query.date;

    if (!date || !DATE_KEY_RE.test(date)) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุวันที่ (?date=YYYY-MM-DD)' });
    }

    try {
        const [rows] = await dbPool.execute(
            'SELECT * FROM duty_logs WHERE date_key = ? ORDER BY created_at DESC',
            [date]
        );
        res.json({ success: true, logs: rows });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── POST /api/duty-logs — บันทึกผล น.เวร (เฉพาะ admin/commander) ──
app.post('/api/duty-logs', requireAdmin, async (req, res) => {
    const date_key      = req.body.date_key;
    const kind          = req.body.kind;
    const assignee_name = sanitizeText(req.body.assignee_name);
    const report        = sanitizeText(req.body.report);
    const incidents     = sanitizeText(req.body.incidents);
    const submitted_by  = req.headers['x-username'] || null;

    if (!date_key || !DATE_KEY_RE.test(date_key)) {
        return res.status(400).json({ success: false, message: 'รูปแบบวันที่ไม่ถูกต้อง (YYYY-MM-DD)' });
    }
    if (!DUTY_KINDS.includes(kind)) {
        return res.status(400).json({ success: false, message: 'ประเภทเวรไม่ถูกต้อง' });
    }
    if (!assignee_name) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุชื่อผู้รายงาน' });
    }
    if (!report) {
        return res.status(400).json({ success: false, message: 'กรุณากรอกเนื้อหารายงาน' });
    }

    try {
        const [result] = await dbPool.execute(
            `INSERT INTO duty_logs (date_key, kind, assignee_name, report, incidents, submitted_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [date_key, kind, assignee_name, report, incidents, submitted_by]
        );
        res.status(201).json({ success: true, message: 'บันทึกผล น.เวร สำเร็จ', id: result.insertId });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── DELETE /api/duty-logs/:id (เฉพาะ admin/commander) ──
app.delete('/api/duty-logs/:id', requireAdmin, async (req, res) => {
    try {
        const [result] = await dbPool.execute(
            'DELETE FROM duty_logs WHERE id = ?',
            [req.params.id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบรายการนี้' });
        }
        res.json({ success: true, message: 'ลบผล น.เวร สำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ══════════════════════════════════════════════════════════
// ฝอ 1 — การเยี่ยมญาติ (Family Visits)
// ══════════════════════════════════════════════════════════

// ── GET /api/family-visits — admin เห็นทั้งหมด, คนอื่นเห็นแค่ของตัวเอง ──
app.get('/api/family-visits', attachActor, async (req, res) => {
    const isAdmin = req.actor.role === 'admin' || req.actor.role === 'commander';

    try {
        let rows;
        if (isAdmin) {
            [rows] = await dbPool.execute(
                'SELECT * FROM family_visits ORDER BY scheduled_at DESC'
            );
        } else {
            [rows] = await dbPool.execute(
                'SELECT * FROM family_visits WHERE created_by = ? ORDER BY scheduled_at DESC',
                [req.actor.username]
            );
        }
        res.json({ success: true, visits: rows });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── POST /api/family-visits — ทุกคนสร้างคำขอของตัวเองได้ ──
app.post('/api/family-visits', attachActor, async (req, res) => {
    const visitor_name     = sanitizeText(req.body.visitor_name);
    const visitor_relation = sanitizeText(req.body.visitor_relation);
    const scheduled_at     = req.body.scheduled_at;
    const notes            = sanitizeText(req.body.notes);

    if (!visitor_name) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุชื่อผู้เยี่ยม' });
    }
    if (!visitor_relation) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุความสัมพันธ์' });
    }
    if (!scheduled_at) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุวันเวลานัดหมาย' });
    }

    // แปลง 'YYYY-MM-DDTHH:mm' (datetime-local) → 'YYYY-MM-DD HH:mm:ss' ให้ MySQL รับได้
    const mysqlDatetime = String(scheduled_at).replace('T', ' ').slice(0, 19);

    try {
        const [result] = await dbPool.execute(
            `INSERT INTO family_visits (cadet_username, visitor_name, visitor_relation, scheduled_at, notes, created_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [req.actor.username, visitor_name, visitor_relation, mysqlDatetime, notes, req.actor.username]
        );
        res.status(201).json({ success: true, message: 'ส่งคำขอเยี่ยมญาติสำเร็จ', id: result.insertId });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── PUT /api/family-visits/:id/status — อนุมัติ/ปฏิเสธ (เฉพาะ admin/commander) ──
app.put('/api/family-visits/:id/status', requireAdmin, async (req, res) => {
    const { status } = req.body;
    const approvedBy = req.headers['x-username'] || null;

    if (!['อนุมัติ', 'ปฏิเสธ'].includes(status)) {
        return res.status(400).json({ success: false, message: 'สถานะไม่ถูกต้อง (อนุมัติ/ปฏิเสธ)' });
    }

    try {
        const [result] = await dbPool.execute(
            'UPDATE family_visits SET status = ?, approved_by = ? WHERE id = ?',
            [status, approvedBy, req.params.id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบคำขอนี้' });
        }
        res.json({ success: true, message: 'อัปเดตสถานะสำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── DELETE /api/family-visits/:id (เฉพาะ admin/commander) ──
app.delete('/api/family-visits/:id', requireAdmin, async (req, res) => {
    try {
        const [result] = await dbPool.execute(
            'DELETE FROM family_visits WHERE id = ?',
            [req.params.id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบคำขอนี้' });
        }
        res.json({ success: true, message: 'ลบคำขอเยี่ยมญาติสำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ══════════════════════════════════════════════════════════
// ฝอ 5 — Gallery (คลังรูปผลงาน นนอ.)
// ══════════════════════════════════════════════════════════

// ── GET /api/gallery — ผู้ใช้ที่ล็อกอินแล้ว ──
app.get('/api/gallery', requireUser, async (req, res) => {
    try {
        const [rows] = await dbPool.execute(
            'SELECT * FROM gallery_items ORDER BY created_at DESC'
        );
        res.json({ success: true, items: rows });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── POST /api/gallery — เพิ่มรูป (เฉพาะ admin/commander) ──
app.post('/api/gallery', requireAdmin, async (req, res) => {
    const title         = sanitizeText(req.body.title);
    const description   = sanitizeText(req.body.description);
    const image_url     = req.body.image_url ? String(req.body.image_url).trim() : '';
    const category      = sanitizeText(req.body.category) || 'ทั่วไป';
    const academic_year = req.body.academic_year !== undefined && req.body.academic_year !== '' ? parseInt(req.body.academic_year) : null;
    const created_by    = req.headers['x-username'] || null;

    if (!title) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุชื่อผลงาน' });
    }
    if (!image_url) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุ URL รูปภาพ' });
    }

    try {
        const [result] = await dbPool.execute(
            `INSERT INTO gallery_items (title, description, image_url, category, academic_year, created_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [title, description, image_url, category, Number.isNaN(academic_year) ? null : academic_year, created_by]
        );
        res.status(201).json({ success: true, message: 'เพิ่มรูปสำเร็จ', id: result.insertId });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── DELETE /api/gallery/:id (เฉพาะ admin/commander) ──
app.delete('/api/gallery/:id', requireAdmin, async (req, res) => {
    try {
        const [result] = await dbPool.execute(
            'DELETE FROM gallery_items WHERE id = ?',
            [req.params.id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบรูปนี้' });
        }
        res.json({ success: true, message: 'ลบรูปสำเร็จ' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ══════════════════════════════════════════════════════════
// งานตั้งเวลา (Scheduled resets) — node-cron, timezone Asia/Bangkok
// ══════════════════════════════════════════════════════════

// ── รีเซ็ตข้อมูลจำหน่ายยอดประจำวัน (ล้างทุกแถวยกเว้น "พักบ้าน") ──
async function resetDistributionData() {
    try {
        const [result] = await dbPool.execute(
            `DELETE FROM roll_calls WHERE row_time != 'พักบ้าน'`
        );
        console.log(`[cron] reset distribution data: ${result.affectedRows} rows`);
        return result.affectedRows;
    } catch (error) {
        console.error('[cron] resetDistributionData failed:', error);
        return 0;
    }
}

// ── รีเซ็ตข้อมูลปล่อยพักบ้านรายสัปดาห์ (กลับบ้าน/กัก/อยู่เวร/อยู่โรง) ──
async function resetHomeLeaveData() {
    try {
        const [result] = await dbPool.execute(
            `DELETE FROM roll_calls WHERE row_time = 'พักบ้าน'`
        );
        console.log(`[cron] reset home-leave data: ${result.affectedRows} rows`);
        return result.affectedRows;
    } catch (error) {
        console.error('[cron] resetHomeLeaveData failed:', error);
        return 0;
    }
}

// ── ลงทะเบียน cron jobs ──
cron.schedule('0 2 * * *', resetDistributionData, { timezone: 'Asia/Bangkok' });
cron.schedule('59 23 * * 0', resetHomeLeaveData, { timezone: 'Asia/Bangkok' });
console.log("[cron] jobs registered — distribution reset '0 2 * * *' (daily 02:00), home-leave reset '59 23 * * 0' (Sun 23:59), timezone Asia/Bangkok");

// ── Manual triggers (ops/testing) — เฉพาะ admin/commander ──
app.post('/api/admin/reset-distribution', requireAdmin, async (req, res) => {
    const deleted = await resetDistributionData();
    res.json({ success: true, deleted });
});

app.post('/api/admin/reset-home-leave', requireAdmin, async (req, res) => {
    const deleted = await resetHomeLeaveData();
    res.json({ success: true, deleted });
});

// ══════════════════════════════════════════════════════════
// โรงพยาบาล รร.นนก. — ข้อมูลสุขภาพ / ขนาดร่างกาย / ผลทดสอบสมรรถภาพ
// ══════════════════════════════════════════════════════════

// ── Helper: แปลง username → user_id (คืน null ถ้าไม่พบผู้ใช้) ──
async function resolveUserId(username) {
    const [rows] = await dbPool.execute('SELECT id FROM users WHERE username = ?', [username]);
    return rows.length ? rows[0].id : null;
}

// ── Helper: แปลงค่าเป็นตัวเลข (คืน null ถ้าว่าง/undefined/ไม่ใช่ตัวเลข) ──
function toNumOrNull(v) {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

// ── Helper: แปลงค่าเป็นจำนวนเต็ม (คืน null ถ้าว่าง/ไม่ใช่ตัวเลข) ──
function toIntOrNull(v) {
    const n = toNumOrNull(v);
    return n === null ? null : Math.trunc(n);
}

// ── GET /api/users/:username/health — ข้อมูลสุขภาพพื้นฐาน (เจ้าของ/แอดมิน) ──
app.get('/api/users/:username/health', requireSelfOrAdmin, async (req, res) => {
    const { username } = req.params;
    try {
        const userId = await resolveUserId(username);
        if (userId === null) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }
        const [rows] = await dbPool.execute(
            'SELECT chronic_disease, drug_food_allergies, chronic_pain, severe_injury, updated_at FROM health_profiles WHERE user_id = ?',
            [userId]
        );
        const health = rows.length ? rows[0] : {
            chronic_disease: null, drug_food_allergies: null,
            chronic_pain: null, severe_injury: null, updated_at: null,
        };
        res.json({ success: true, health });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── PUT /api/users/:username/health — upsert ข้อมูลสุขภาพ (เจ้าของ/แอดมิน) ──
app.put('/api/users/:username/health', requireSelfOrAdmin, async (req, res) => {
    const { username } = req.params;
    const chronic_disease     = sanitizeText(req.body.chronic_disease);
    const drug_food_allergies = sanitizeText(req.body.drug_food_allergies);
    const chronic_pain        = sanitizeText(req.body.chronic_pain);
    const severe_injury       = sanitizeText(req.body.severe_injury);
    try {
        const userId = await resolveUserId(username);
        if (userId === null) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }
        // user_id เป็น UNIQUE → ใช้ INSERT ... ON DUPLICATE KEY UPDATE ได้ปลอดภัย
        await dbPool.execute(
            `INSERT INTO health_profiles (user_id, chronic_disease, drug_food_allergies, chronic_pain, severe_injury)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                chronic_disease = VALUES(chronic_disease),
                drug_food_allergies = VALUES(drug_food_allergies),
                chronic_pain = VALUES(chronic_pain),
                severe_injury = VALUES(severe_injury)`,
            [userId, chronic_disease, drug_food_allergies, chronic_pain, severe_injury]
        );
        const [rows] = await dbPool.execute(
            'SELECT chronic_disease, drug_food_allergies, chronic_pain, severe_injury, updated_at FROM health_profiles WHERE user_id = ?',
            [userId]
        );
        res.json({ success: true, message: 'บันทึกข้อมูลสุขภาพสำเร็จ', health: rows[0] });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── GET /api/users/:username/physical-stats — ประวัติขนาดร่างกาย (เจ้าของ/แอดมิน) ──
app.get('/api/users/:username/physical-stats', requireSelfOrAdmin, async (req, res) => {
    const { username } = req.params;
    try {
        const userId = await resolveUserId(username);
        if (userId === null) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }
        const [rows] = await dbPool.execute(
            'SELECT id, weight_kg, height_cm, waist_inch_cm, bmi, recorded_at FROM physical_stats WHERE user_id = ? ORDER BY recorded_at DESC',
            [userId]
        );
        res.json({ success: true, stats: rows });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── POST /api/users/:username/physical-stats — เพิ่มบันทึกขนาดร่างกาย (เจ้าของ/แอดมิน) ──
app.post('/api/users/:username/physical-stats', requireSelfOrAdmin, async (req, res) => {
    const { username } = req.params;
    const weight_kg     = toNumOrNull(req.body.weight_kg);
    const height_cm     = toNumOrNull(req.body.height_cm);
    const waist_inch_cm = sanitizeText(req.body.waist_inch_cm);
    const bmi           = toNumOrNull(req.body.bmi);

    if (weight_kg === null && height_cm === null && waist_inch_cm === null && bmi === null) {
        return res.status(400).json({ success: false, message: 'กรุณากรอกข้อมูลอย่างน้อยหนึ่งช่อง' });
    }
    try {
        const userId = await resolveUserId(username);
        if (userId === null) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }
        const [result] = await dbPool.execute(
            'INSERT INTO physical_stats (user_id, weight_kg, height_cm, waist_inch_cm, bmi) VALUES (?, ?, ?, ?, ?)',
            [userId, weight_kg, height_cm, waist_inch_cm, bmi]
        );
        res.json({ success: true, id: result.insertId });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── DELETE /api/physical-stats/:id — ลบบันทึกขนาดร่างกาย (แอดมิน) ──
app.delete('/api/physical-stats/:id', requireAdmin, async (req, res) => {
    try {
        const [result] = await dbPool.execute('DELETE FROM physical_stats WHERE id = ?', [req.params.id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบรายการนี้' });
        }
        res.json({ success: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── GET /api/users/:username/fitness-tests — ผลทดสอบสมรรถภาพ (เจ้าของ/แอดมิน) ──
app.get('/api/users/:username/fitness-tests', requireSelfOrAdmin, async (req, res) => {
    const { username } = req.params;
    try {
        const userId = await resolveUserId(username);
        if (userId === null) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }
        const [rows] = await dbPool.execute(
            'SELECT id, test_date, push_ups, sit_ups, run_800m_seconds, overall_score, remarks FROM fitness_tests WHERE user_id = ? ORDER BY test_date DESC',
            [userId]
        );
        res.json({ success: true, tests: rows });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── POST /api/users/:username/fitness-tests — เพิ่มผลทดสอบสมรรถภาพ (เจ้าของ/แอดมิน) ──
app.post('/api/users/:username/fitness-tests', requireSelfOrAdmin, async (req, res) => {
    const { username } = req.params;
    const test_date        = sanitizeText(req.body.test_date);
    const push_ups         = toIntOrNull(req.body.push_ups);
    const sit_ups          = toIntOrNull(req.body.sit_ups);
    const run_800m_seconds = toIntOrNull(req.body.run_800m_seconds);
    const overall_score    = toNumOrNull(req.body.overall_score);
    const remarks          = sanitizeText(req.body.remarks);

    if (!test_date) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุวันที่ทดสอบ' });
    }
    try {
        const userId = await resolveUserId(username);
        if (userId === null) {
            return res.status(404).json({ success: false, message: 'ไม่พบผู้ใช้นี้' });
        }
        const [result] = await dbPool.execute(
            'INSERT INTO fitness_tests (user_id, test_date, push_ups, sit_ups, run_800m_seconds, overall_score, remarks) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [userId, test_date, push_ups, sit_ups, run_800m_seconds, overall_score, remarks]
        );
        res.json({ success: true, id: result.insertId });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

// ── DELETE /api/fitness-tests/:id — ลบผลทดสอบสมรรถภาพ (แอดมิน) ──
app.delete('/api/fitness-tests/:id', requireAdmin, async (req, res) => {
    try {
        const [result] = await dbPool.execute('DELETE FROM fitness_tests WHERE id = ?', [req.params.id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'ไม่พบรายการนี้' });
        }
        res.json({ success: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
});

app.listen(5000, () => console.log('Backend server running on port 5000'));