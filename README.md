# AirCadet Connect

![status](https://img.shields.io/badge/status-active--development-blue)
![stack](https://img.shields.io/badge/stack-Node.js%20%7C%20Express%20%7C%20MySQL-success)
![deploy](https://img.shields.io/badge/deploy-Docker%20Compose-2496ED)
![license](https://img.shields.io/badge/license-ISC-lightgrey)

ระบบจัดการข้อมูลนักเรียนนายเรืออากาศ (นนอ.) โรงเรียนนายเรืออากาศนวมินทกษัตริยาธิราช — ใช้บริหารข้อมูลส่วนตัว สุขภาพ กำลังพล และการฝึกของ นนอ. แบบรวมศูนย์ รองรับการรายงานสถานะเข้า-ออกค่าย จำหน่ายยอด (roll-call) และการอนุมัติบัญชีโดยผู้บังคับบัญชา

---

## 1. Tech Stack

| Layer | Technology | หมายเหตุ |
|---|---|---|
| **Frontend** | Plain HTML5 + Tailwind CSS (CDN) + Font Awesome + Vanilla JS | ไม่มี build step, เสิร์ฟไฟล์ static ตรง ๆ ผ่าน nginx |
| **Backend** | Node.js + Express 4 + mysql2 (promise pool) | REST API รวมทุก route ในไฟล์เดียว (`server.js`), ฟังพอร์ต 5000 |
| **Database** | MySQL 8.0 | charset `utf8mb4` / collation `utf8mb4_unicode_ci` รองรับภาษาไทย |
| **Reverse Proxy** | nginx:alpine | เสิร์ฟ Frontend ที่พอร์ต 80 + proxy `/api/` → backend:5000 |
| **Containers** | Docker Compose | 3 services: `db`, `backend`, `frontend` |

---

## 2. โครงสร้างโปรเจกต์

```
AirCadetNEW/
├── Backend/
│   ├── config/db.js        — MySQL connection pool
│   ├── server.js           — Express app + all API routes (single file)
│   ├── package.json
│   └── Dockerfile
├── Frontend/
│   ├── login.html          — หน้า Login
│   ├── dashboard.html      — SPA หลัก (9 sub-pages ผ่าน JS routing)
│   ├── add-user.html       — ลงทะเบียน นนอ. ใหม่
│   ├── cadet-status.html   — รายงานกำลังพล 5 ปี (live DB)
│   ├── notac.html          — การข่าว (UI only)
│   ├── maintenance-3d.html — ส่งกำลังบำรุง (UI only)
│   └── style.css
├── db/
│   ├── init.sql            — DB schema (auto-run ครั้งแรก)
│   └── sample_data.sql     — ข้อมูลทดสอบ 32 users แยก 5 กองพัน
├── docker-compose.yml
├── nginx.conf
└── README.md
```

---

## 3. Database Schema

ฐานข้อมูลชื่อ `air_cadet_connect` ประกอบด้วย 7 ตาราง (ตาราง 2-7 อ้างอิง `users.id` ด้วย `FOREIGN KEY ... ON DELETE CASCADE` — ลบ user แล้วข้อมูลลูกทุกตารางถูกลบตาม)

| ตาราง | หน้าที่ | Field สำคัญ |
|---|---|---|
| **`users`** | ข้อมูลหลักของ นนอ. (มากกว่า 30 fields) | `id`, `student_id`, `username`, `password`, `rank_title`, `first_name`, `last_name`, `nickname`, `citizen_id`, `phone`, `department`, `squadron_class`, `year`, `class_generation`, `blood_type`, `role`, `approved`, `current_status`, `tt_class`, `nn_class`, `email` |
| **`health_profiles`** | ข้อมูลสุขภาพ (1:1 กับ user, `user_id` UNIQUE) | `chronic_disease`, `drug_food_allergies`, `chronic_pain`, `severe_injury` |
| **`physical_stats`** | ข้อมูลขนาดร่างกาย บันทึกได้หลายครั้งต่อเทอม | `weight_kg`, `height_cm`, `waist_inch_cm`, `bmi`, `recorded_at` |
| **`fitness_tests`** | ผลทดสอบสมรรถภาพร่างกายรายปี | `test_date`, `push_ups`, `sit_ups`, `run_800m_seconds`, `overall_score`, `remarks` |
| **`guardians`** | ข้อมูลผู้ปกครอง (มีได้หลายคนต่อ user) | `guardian_name`, `guardian_phone`, `relationship` |
| **`campus_status_log`** | ประวัติการเข้า-ออกค่าย | `status`, `reason`, `note`, `recorded_at` |
| **`rollcall_logs`** | ประวัติการจำหน่ายยอด (รับทราบแถว) | `roll_time`, `note`, `acknowledged_at` |

### ER Diagram

```mermaid
erDiagram
    users ||--o{ health_profiles : "has"
    users ||--o{ physical_stats : "has"
    users ||--o{ fitness_tests : "has"
    users ||--o{ guardians : "has"
    users ||--o{ campus_status_log : "logs"
    users ||--o{ rollcall_logs : "logs"
```

---

## 4. API Reference

Base URL: `http://localhost/api` (ผ่าน nginx) หรือ `http://localhost:5000/api` (ตรงเข้า backend)

การระบุตัวตนใช้ HTTP header `x-username` (ดู §8 Roles & Permissions). คอลัมน์ "Auth Required" ระบุสิทธิ์ขั้นต่ำที่ต้องมี

### Auth

| Method | Route | Auth Required | คำอธิบาย |
|---|---|---|---|
| POST | `/api/register` | ไม่ต้อง | ลงทะเบียนบัญชีใหม่ (สร้างเป็น pending รออนุมัติ, `approved = FALSE`) |
| POST | `/api/login` | ไม่ต้อง | เข้าสู่ระบบ ตรวจ username + password คืนข้อมูล user |

### Users

| Method | Route | Auth Required | คำอธิบาย |
|---|---|---|---|
| GET | `/api/users/search` | ผู้ใช้ที่ล็อกอินแล้ว (ทุก role) | ค้นหา/ดูรายชื่อ นนอ. ทั้งหมด (query param `q` optional) — ต้องส่ง `x-username` |
| PUT | `/api/users/:username/approve` | admin/commander | อนุมัติบัญชี |
| PUT | `/api/users/:username/role` | admin/commander | เปลี่ยน role (`aircadet`/`admin`/`commander`) |
| PUT | `/api/users/:username/status` | admin/commander | เปลี่ยนสถานะกำลังพล (`ปกติ`/`ลา`/`ป่วย`/`ขาด`) |
| PUT | `/api/users/:username/profile` | self หรือ admin/commander | แก้ไขโปรไฟล์ (อัปเดตเฉพาะ field ที่ส่งมา + sync health_profiles) |
| DELETE | `/api/users/:username` | admin/commander | ลบผู้ใช้ (cascade ลบข้อมูลลูกทุกตาราง) |

### Campus Status

| Method | Route | Auth Required | คำอธิบาย |
|---|---|---|---|
| POST | `/api/users/:username/campus-status` | self/admin | รายงานเข้า-ออกค่าย (`ภายในสถานศึกษา`/`ภายนอกสถานศึกษา`) |
| GET | `/api/users/:username/campus-status` | self/admin | ดูประวัติ 10 รายการล่าสุด |

### Roll-call

| Method | Route | Auth Required | คำอธิบาย |
|---|---|---|---|
| GET | `/api/rollcall-schedule` | ผู้ใช้ที่ล็อกอินแล้ว (ทุก role) | ตารางจำหน่ายยอดของวันนี้ (weekday/weekend) — ต้องส่ง `x-username` |
| POST | `/api/rollcall` | self/admin | รับทราบแถว (`roll_time`: `0530`/`1800`/`2000`/`2100`/`พักบ้าน`, ระบุ `username` ใน body) |
| GET | `/api/rollcall/:username` | self/admin | ดูประวัติ 20 รายการล่าสุด |
| POST | `/api/admin/reset-distribution` | admin/commander | ล้างข้อมูลจำหน่ายยอด (ยกเว้นแถว `พักบ้าน`) — trigger รีเซ็ตด้วยมือ |
| POST | `/api/admin/reset-home-leave` | admin/commander | ล้างข้อมูลปล่อยพักบ้าน (แถว `พักบ้าน`) — trigger รีเซ็ตด้วยมือ |

### Physical Stats

| Method | Route | Auth Required | คำอธิบาย |
|---|---|---|---|
| GET | `/api/users/:username/physical-stats` | self/admin | ดูข้อมูลขนาดร่างกาย |
| POST | `/api/users/:username/physical-stats` | self/admin | บันทึกข้อมูลขนาดร่างกาย |
| DELETE | `/api/physical-stats/:id` | admin/commander | ลบรายการ |

### Fitness Tests

| Method | Route | Auth Required | คำอธิบาย |
|---|---|---|---|
| GET | `/api/users/:username/fitness-tests` | self/admin | ดูผลทดสอบสมรรถภาพ |
| POST | `/api/users/:username/fitness-tests` | self/admin | บันทึกผลทดสอบสมรรถภาพ |
| DELETE | `/api/fitness-tests/:id` | admin/commander | ลบรายการ |

### Guardians

| Method | Route | Auth Required | คำอธิบาย |
|---|---|---|---|
| GET | `/api/users/:username/guardians` | self/admin | ดูข้อมูลผู้ปกครอง |
| POST | `/api/users/:username/guardians` | self/admin | เพิ่มผู้ปกครอง (ต้องมี `guardian_name` + `guardian_phone`) |
| DELETE | `/api/guardians/:id` | self/admin | ลบผู้ปกครอง (scope เจ้าของ row ผ่าน guardian → user) |

---

## 5. การ Deploy ด้วย Docker (วิธีแนะนำ)

```bash
# 1. clone repo
git clone <url>
cd AirCadetNEW

# 2. start (build image + ยกทั้ง 3 services)
docker-compose up -d --build

# 3. เข้าใช้งาน
open http://localhost

# 4. หยุด (เก็บ data ไว้ใน volume)
docker-compose down

# 5. ล้าง DB ทั้งหมด (ระวัง! ลบ volume db_data)
docker-compose down -v
```

**Load ข้อมูลทดสอบ:**

> `docker-compose.yml` ตั้ง `MYSQL_ROOT_PASSWORD: root_password_here` และมี user แอป `acc_developer` / `dev_password_1234` แยกต่างหาก — คำสั่งด้านล่างใช้รหัส root ตามไฟล์จริง

```bash
docker exec -i acc_mysql_db mysql -u root -proot_password_here air_cadet_connect < db/sample_data.sql
```

**หมายเหตุ init.sql:** `init.sql` ถูก mount เข้า `/docker-entrypoint-initdb.d/` ซึ่ง MySQL รันอัตโนมัติ **เฉพาะครั้งแรกที่ volume `db_data` ยังว่างเท่านั้น** ตัว `init.sql` มี `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` สำหรับ `tt_class`/`nn_class`/`email` อยู่แล้ว (idempotent) แต่ถ้า container เคย start ด้วย schema เก่าก่อน patch นี้และไม่ได้ล้าง volume ให้รันเพิ่มเองด้วยมือ:
 
```bash
docker exec -i acc_mysql_db mysql -u root -proot_password_here air_cadet_connect << 'EOF'
ALTER TABLE users ADD COLUMN IF NOT EXISTS tt_class VARCHAR(50);
ALTER TABLE users ADD COLUMN IF NOT EXISTS nn_class VARCHAR(50);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(100);
EOF
```

**Environment variables** (แก้ได้ใน `docker-compose.yml`):

| Variable | Service | Default | คำอธิบาย |
|---|---|---|---|
| `MYSQL_ROOT_PASSWORD` | db | `root_password_here` | root password ของ MySQL |
| `MYSQL_DATABASE` | db | `air_cadet_connect` | ชื่อ database ที่สร้างอัตโนมัติ |
| `MYSQL_USER` | db | `acc_developer` | user แอปพลิเคชัน |
| `MYSQL_PASSWORD` | db | `dev_password_1234` | password ของ user แอป |
| `DB_HOST` | backend | `db` | hostname ของ MySQL container |
| `DB_PORT` | backend | `3306` | port ของ MySQL |
| `DB_USER` | backend | `acc_developer` | user ที่ backend ใช้ต่อ DB |
| `DB_PASSWORD` | backend | `dev_password_1234` | password ของ user backend |
| `DB_NAME` | backend | `air_cadet_connect` | ชื่อ database ที่ backend ต่อ |

> Ports ที่ map ออก host: `80` (frontend), `5000` (backend), `3306` (MySQL)

---

## 6. การรันแบบ Local Dev (ไม่ใช้ Docker)

ต้องการ: Node.js 18+, MySQL 8.0

```bash
# 1. ตั้ง DB
mysql -u root -p -e "CREATE DATABASE air_cadet_connect CHARACTER SET utf8mb4;"
mysql -u root -p air_cadet_connect < db/init.sql
mysql -u root -p air_cadet_connect < db/sample_data.sql   # optional

# 2. Backend
cd Backend
npm install
# สร้าง .env หรือ export ตัวแปร
export DB_HOST=localhost DB_USER=root DB_PASSWORD=yourpassword DB_NAME=air_cadet_connect
node server.js
# backend ฟังที่ http://localhost:5000

# 3. Frontend
# เปิด Frontend/login.html โดยตรงใน browser
# หรือใช้ VS Code Live Server extension (แนะนำ)
# หมายเหตุ: API_BASE='' ในโค้ดหมายความว่า frontend คาดว่า API อยู่ที่ origin เดียวกัน
# ถ้าเปิด file:// โดยตรง จะ call localhost:5000 ไม่ได้ → ต้องใช้ live server ที่ proxy /api ได้
```

---

## 7. บัญชีทดสอบ

ทุกบัญชีในชุดข้อมูลตัวอย่างใช้รหัสผ่าน `password` และมีสถานะ `approved = TRUE`

| username | password | role | ชื่อ | กองพัน |
|---|---|---|---|---|
| `admin01` | password | admin | น.ต. สมชาย ใจดี | — |
| `cmd01` | password | commander | พล.อ.ท. วิชัย สุขสันต์ | — |
| `s65010101` | password | aircadet | นนอ. ธนกฤต ศรีสุวรรณ (บอส) | พัน.1 ร้อย.1 |
| `s65020101` | password | aircadet | นนอ. ณัฐวุฒิ บุญมาก (นัท) | พัน.2 ร้อย.1 |
| `s65030101` | password | aircadet | นนอ. ชัยวัฒน์ พูลสวัสดิ์ (ชัย) | พัน.3 ร้อย.1 |
| `s65040101` | password | aircadet | นนอ. ปัณณวิชญ์ สมบูรณ์ (ปัน) | พัน.4 ร้อย.1 |
| `s65050101` | password | aircadet | นนอ. ศิวกร นพคุณ (เอ็ม) | พัน.5 ร้อย.1 |

> ชุดข้อมูลตัวอย่างมี นนอ. รวม 30 นาย (กองพัน 1-5 กองพันละ 6 นาย) + admin 1 + commander 1 = 32 users. รูปแบบ username คือ `s` + student_id เช่น `s65010102`, `s65050302`

---

## 8. Roles & Permissions

| Role | สิทธิ์ |
|---|---|
| **aircadet** | ดู/แก้ข้อมูลตัวเอง, รายงานสถานะเข้า-ออกค่าย, จำหน่ายยอด, ดูรายชื่อเพื่อน |
| **admin** | ทุกอย่างของ aircadet + อนุมัติบัญชี, เปลี่ยน role, ลบ user, แก้สถานะกำลังพล (ปกติ/ลา/ป่วย/ขาด) |
| **commander** | เหมือน admin (ระบบเช็ค `role === 'admin' || role === 'commander'` เท่ากันทุกจุด) |

**หมายเหตุ auth:** ระบบปัจจุบันใช้ HTTP header `x-username` ในการระบุตัวตน — backend อ่าน username จาก header แล้ว query `role` จริงจาก DB มาตรวจซ้ำทุกครั้ง (`requireAdmin` / `requireSelfOrAdmin`) เหมาะสำหรับใช้งานภายใน (intranet) ยังไม่ใช่ JWT/session token

---

## 9. หน้าต่าง ๆ ใน Dashboard

| หน้า | Sub-page ID | สถานะ | คำอธิบาย |
|---|---|---|---|
| สถานะกำลังพล | `dashboard` | ✅ ทำงาน | ภาพรวม KPI + คำสั่งด่วน |
| สถานะ นนอ. | `status` | ✅ ทำงาน | รายงานเข้า-ออกค่าย + ประวัติ |
| จำหน่ายยอด | `rollcall` | ✅ ทำงาน | รับทราบแถว (0530/1800/2000/2100/พักบ้าน) |
| รายชื่อเพื่อนร่วมรุ่น | `friends` | ✅ ทำงาน | ดึงจาก DB จริง filter ตามชั้นปี |
| โปรไฟล์ | `profile` | ✅ ทำงาน | ดู/แก้ข้อมูลส่วนตัว → save ลง DB |
| การข่าว | `notac` | 🔵 UI only | เนื้อหาข่าวสาร ยังไม่มี backend |
| ส่งกำลังบำรุง | `supply` | 🔵 UI only | แผนบำรุงรักษา ยังไม่มี backend |
| ยุทธการ | `train` | 🚧 พัฒนา | อยู่ระหว่างดำเนินการ |
| กิจการพิเศษ | `special` | 🚧 พัฒนา | อยู่ระหว่างดำเนินการ |
| โรงพยาบาล | `hospital` | 🚧 พัฒนา | อยู่ระหว่างดำเนินการ |

---

## 10. Known Limitations

- **Password plaintext** — รหัสผ่านยังเก็บเป็น plaintext ใน DB ยังไม่ได้ hash ด้วย bcrypt (planned)
- **Auth via `x-username` header** — ไม่ใช่ JWT; ใครก็ตามที่ส่ง header เป็น username ที่มีสิทธิ์ ก็ผ่านได้ เหมาะสำหรับ intranet เท่านั้น
- **GET แบบ read-only ต้องล็อกอิน** — `/api/users/search`, `/api/rollcall-schedule`, `/api/notac/:dateKey`, `/api/duty-roster`, `/api/duty-logs`, `/api/gallery` คุ้มด้วย `requireUser` (ต้องส่ง `x-username` ที่มีในระบบ) แล้ว ไม่เปิดสาธารณะอีกต่อไป — แต่ยังเป็น intranet-grade (ดู header caveat ด้านบน) ไม่เหมาะ expose สู่ internet
- **ALTER TABLE** — คอลัมน์ `tt_class`/`nn_class`/`email` ต้องรันด้วยมือถ้า DB container เคย start ก่อน patch นี้และไม่ได้ล้าง volume
- **3 หน้ายังว่าง** — `hospital.html`, `train.html`, `special.html` อยู่ระหว่างพัฒนา

---

## 11. Roadmap

- [ ] bcrypt password hashing
- [ ] JWT session management + refresh token
- [ ] หน้า UI สำหรับ `physical_stats` (บันทึกขนาดร่างกายรายเทอม)
- [ ] หน้า UI สำหรับ `fitness_tests` (บันทึกผลทดสอบสมรรถภาพ)
- [ ] หน้า UI สำหรับ `guardians` (ข้อมูลผู้ปกครอง)
- [ ] `hospital.html`, `train.html`, `special.html`
- [ ] ระบบ notification แถว (push/LINE)
- [ ] Export รายงานกำลังพลเป็น PDF/Excel
