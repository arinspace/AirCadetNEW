-- บังคับตั้งค่าฐานข้อมูลหลักให้รองรับภาษาไทย
ALTER DATABASE air_cadet_connect CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. ตารางข้อมูลหลักของนักเรียน (Cadets)
CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(20) NOT NULL UNIQUE COMMENT 'หมายเลขประจำตัวนักเรียน',
    username VARCHAR(50) NOT NULL UNIQUE COMMENT 'ใช้สำหรับ Login',
    password VARCHAR(255) NOT NULL,
    rank_title VARCHAR(50) COMMENT 'ยศ',
    first_name VARCHAR(100) NOT NULL COMMENT 'ชื่อจริง',
    last_name VARCHAR(100) NOT NULL COMMENT 'นามสกุล',
    nickname VARCHAR(50) COMMENT 'ชื่อเล่น',
    citizen_id VARCHAR(13) UNIQUE COMMENT 'เลขประจำตัวประชาชน',
    phone VARCHAR(20) COMMENT 'เบอร์โทรศัพท์',
    position VARCHAR(100) COMMENT 'ตำแหน่ง',
    department VARCHAR(100) COMMENT 'สังกัด (เช่น กองร้อย/กองพัน)',
    squadron_class VARCHAR(50) COMMENT 'ตอนเรียน',
    year TINYINT COMMENT 'ชั้นปีการศึกษา',
    class_generation INT COMMENT 'รุ่น นนอ.',
    afaps_gpa DECIMAL(3,2) COMMENT 'เกรด รร.ตท.',
    club VARCHAR(100) COMMENT 'ชมรม',
    hometown_province VARCHAR(100) COMMENT 'ภูมิลำเนา (จังหวัด)',
    birth_date DATE COMMENT 'วันเดือนปีเกิด',
    blood_type VARCHAR(5) COMMENT 'หมู่เลือด',
    profile_image VARCHAR(255) COMMENT 'ชื่อไฟล์รูปภาพเครื่องแบบที่เก็บใน Server',
    role VARCHAR(50) DEFAULT 'aircadet' COMMENT 'สิทธิ์ระบบ: aircadet, admin, commander',
    approved BOOLEAN DEFAULT FALSE COMMENT 'สถานะการอนุมัติบัญชี',
    current_status VARCHAR(50) DEFAULT 'ปกติ' COMMENT 'สถานะกำลังพลประจำวัน',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. ตารางข้อมูลขนาดร่างกาย (Physical Stats) update ทุกเทอม
CREATE TABLE IF NOT EXISTS physical_stats (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    weight_kg DECIMAL(5,2) COMMENT 'น้ำหนัก (kg)',
    height_cm DECIMAL(5,2) COMMENT 'ส่วนสูง (cm)',
    waist_inch_cm VARCHAR(20) COMMENT 'รอบเอว (inch/cm)',
    bmi DECIMAL(4,2) COMMENT 'BMI',
    recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. ตารางข้อมูลสุขภาพและประวัติการเจ็บป่วย (Health Profiles) fix data
CREATE TABLE IF NOT EXISTS health_profiles (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL UNIQUE,
    drug_food_allergies TEXT COMMENT 'แพ้ยา/แพ้อาหาร',
    chronic_disease TEXT COMMENT 'โรคประจำตัว',
    chronic_pain TEXT COMMENT 'อาการเจ็บเรื้อรัง',
    severe_injury TEXT COMMENT 'การบาดเจ็บรุนแรงที่เคยเป็น',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. ตารางผลทดสอบสมรรถภาพร่างกาย (Physical Fitness Tests) เเยกสำหรับ update ต่อปีการศึกษา
CREATE TABLE IF NOT EXISTS fitness_tests (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    test_date DATE COMMENT 'วันที่ทดสอบ',
    push_ups INT COMMENT 'จำนวนครั้งดันพื้น',
    sit_ups INT COMMENT 'จำนวนครั้งลุกนั่ง',
    run_800m_seconds INT COMMENT 'เวลาวิ่ง 800 เมตร (วินาที)',
    overall_score DECIMAL(5,2) COMMENT 'คะแนนรวมหรือผลประเมิน',
    remarks TEXT COMMENT 'หมายเหตุ',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. ตารางข้อมูลผู้ปกครอง (Guardians) fix data
CREATE TABLE IF NOT EXISTS guardians (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    guardian_name VARCHAR(150) NOT NULL COMMENT 'ชื่อผู้ปกครอง',
    guardian_phone VARCHAR(20) NOT NULL COMMENT 'เบอร์โทรศัพท์ผู้ปกครอง',
    relationship VARCHAR(50) COMMENT 'ความสัมพันธ์ เช่น บิดา มารดา',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. ตารางบันทึกสถานะเข้า-ออกค่าย (Campus Status Log)
CREATE TABLE IF NOT EXISTS campus_status_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    status VARCHAR(50) NOT NULL COMMENT 'ภายในสถานศึกษา / ภายนอกสถานศึกษา',
    reason VARCHAR(100) COMMENT 'เหตุผลที่เลือก',
    note TEXT COMMENT 'หมายเหตุเพิ่มเติม',
    recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. ตารางบันทึกการจำหน่ายยอด (Roll-call Logs)
CREATE TABLE IF NOT EXISTS rollcall_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    roll_time VARCHAR(20) NOT NULL COMMENT '0530 / 1800 / 2000 / 2100 / พักบ้าน',
    note TEXT COMMENT 'หมายเหตุยอด',
    acknowledged_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── ALTER: เพิ่มคอลัมน์ใหม่ใน users (idempotent สำหรับ DB ที่รัน init มาแล้ว) ──
ALTER TABLE users ADD COLUMN IF NOT EXISTS tt_class VARCHAR(50) COMMENT 'รุ่น ตท. เช่น ตท.65';
ALTER TABLE users ADD COLUMN IF NOT EXISTS nn_class VARCHAR(50) COMMENT 'รุ่น นนอ. เช่น นนอ.72';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(100) COMMENT 'อีเมลส่วนตัว';

-- ── roll_calls (ใช้โดย server.js อยู่แล้ว แต่ไม่มี DDL ใน init.sql) ──
CREATE TABLE IF NOT EXISTS roll_calls (
  id INT AUTO_INCREMENT PRIMARY KEY,
  battalion VARCHAR(100) NOT NULL,
  row_time VARCHAR(50) NOT NULL,
  note TEXT,
  submitted_by INT NOT NULL,
  leave_status VARCHAR(50),
  transport VARCHAR(50),
  dropoff_location VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (submitted_by) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── ฝอ 2: NOTAC รายวัน ──
CREATE TABLE IF NOT EXISTS notac_daily (
  id INT AUTO_INCREMENT PRIMARY KEY,
  date_key VARCHAR(10) NOT NULL UNIQUE COMMENT 'YYYY-MM-DD',
  weather_desc TEXT COMMENT 'สภาพอากาศ',
  wind_kt INT COMMENT 'ความเร็วลม (นอต)',
  visibility_m INT COMMENT 'ทัศนวิสัย (เมตร)',
  notam_text TEXT COMMENT 'NOTAM/NOTAC เนื้อหา',
  alerts TEXT COMMENT 'คำเตือน',
  duty_note TEXT COMMENT 'น.เวร กรม นนอ info (จาก ฝอ 3)',
  updated_by VARCHAR(50),
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── ฝอ 3: เวรรักษาการณ์ / เวรยาม ──
CREATE TABLE IF NOT EXISTS duty_roster (
  id INT AUTO_INCREMENT PRIMARY KEY,
  date_key VARCHAR(10) NOT NULL COMMENT 'YYYY-MM-DD',
  kind VARCHAR(50) NOT NULL COMMENT 'GUARD / PATROL / CADET_OF_DAY / OFFICER_OF_DAY',
  building VARCHAR(100),
  slot VARCHAR(50) COMMENT 'ช่วงเวลา เช่น 0530-0700',
  assignee_name VARCHAR(100) NOT NULL,
  role_label VARCHAR(100),
  phone VARCHAR(20),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (date_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── ฝอ 3: ผล น.เวร ──
CREATE TABLE IF NOT EXISTS duty_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  date_key VARCHAR(10) NOT NULL,
  kind VARCHAR(50) NOT NULL COMMENT 'CADET_OF_DAY / OFFICER_OF_DAY / PATROL',
  assignee_name VARCHAR(100) NOT NULL,
  report TEXT NOT NULL,
  incidents TEXT,
  submitted_by VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (date_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── ฝอ 1: การเยี่ยมญาติ ──
CREATE TABLE IF NOT EXISTS family_visits (
  id INT AUTO_INCREMENT PRIMARY KEY,
  cadet_username VARCHAR(50) NOT NULL,
  visitor_name VARCHAR(100) NOT NULL,
  visitor_relation VARCHAR(50) NOT NULL,
  scheduled_at DATETIME NOT NULL,
  status VARCHAR(20) DEFAULT 'รออนุมัติ' COMMENT 'รออนุมัติ / อนุมัติ / ปฏิเสธ',
  notes TEXT,
  created_by VARCHAR(50),
  approved_by VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── ฝอ 5: คลังรูปผลงาน นนอ. ──
CREATE TABLE IF NOT EXISTS gallery_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  description TEXT,
  image_url VARCHAR(500) NOT NULL COMMENT 'URL รูปภาพ (external หรือ relative path)',
  category VARCHAR(50) DEFAULT 'ทั่วไป' COMMENT 'กีฬา / วิชาการ / พิธีการ / ทั่วไป',
  academic_year INT COMMENT 'ปีการศึกษา (พ.ศ.)',
  created_by VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;