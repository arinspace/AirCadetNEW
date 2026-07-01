const mysql = require('mysql2/promise');
// เชื่อมต่อกับฐานข้อมูล โดยรองรับทั้ง Local และ Docker Environment
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'air_cadet_connect',
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

pool.pool.on('connection', (conn) => {
  conn.query("SET NAMES 'utf8mb4' COLLATE 'utf8mb4_unicode_ci'");
});

// ตรวจสอบการเชื่อมต่อจริง (ต้องใช้ await เพราะ mysql2/promise ไม่รองรับ callback แบบเดิม)
(async () => {
  try {
    const connection = await pool.getConnection();
    console.log('📦 เชื่อมต่อฐานข้อมูล MySQL สำเร็จเรียบร้อยแล้ว!');
    connection.release();
  } catch (err) {
    console.error('❌ connect MySQL ไม่สำเร็จ:', err.message);
  }
})();

module.exports = pool;