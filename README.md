# BINLAZOE Ticket Bot (Standalone)

บอท Ticket สำหรับ Discord ใช้ได้กับเซิร์ฟเวอร์ใหม่ทุกเซิร์ฟเวอร์และพร้อมอัปขึ้นโฮสต์ 24 ชม. (MinNu.Cloud / VPS / Railway)

## ตั้งค่าบนโฮสต์
1. อัปโหลดไฟล์ในโฟลเดอร์นี้ขึ้น GitHub (Public) **ห้ามใส่ Bot Token ในไฟล์เด็ดขาด**
2. ตั้ง Environment Variable บนโฮสต์:
   - `DISCORD_TOKEN` = Bot Token ของคุณ
3. สตาร์ทด้วยคำสั่ง `npm start` (Node.js 18+)

## ใช้งานใน Discord (เซิร์ฟไหนก็ได้)
1. เชิญบอทเข้าเซิร์ฟเวอร์ (สิทธิ์ `Administrator` หรือ `Manage Channels` + `Manage Messages` + `Send Messages`)
2. พิมพ์ **`/ticket-setup`** เลือกหมวด Ticket, ห้องเก็บ Log, ยศแอดมิน *(ไม่เลือกก็ได้ ระบบสร้างให้เอง)*
3. ไปที่ห้อง Ticket แล้วพิมพ์ **`/ticket-panel`** เพื่อวางกล่องปุ่มเปิด Ticket
4. คำสั่งเพิ่มเติมในห้อง Ticket: `/ticket-add`, `/ticket-remove`, `/ticket-close`
