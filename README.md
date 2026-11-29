# BINLAZOE All-in-One Shop Bot (Ticket + Welcome + Role + Shop Status)

บอทครบวงจรสำหรับร้าน Discord (Ticket + ต้อนรับสมาชิกใหม่ + ปุ่มกดรับยศ + แจ้งสถานะเปิด-ปิดร้าน) ใช้ได้กับเซิร์ฟเวอร์ใหม่ทุกเซิร์ฟเวอร์และพร้อมรัน 24 ชม. บน MinNu.Cloud

## ตั้งค่าก่อนเปิดบอท (Discord Developer Portal)
ไปที่ `discord.com/developers/applications` → เลือกบอท → เมนู **Bot** → ติ๊กเปิดทั้ง 2 อันแล้วกด **Save Changes**:
- **Server Members Intent** *(สำหรับระบบต้อนรับสมาชิกใหม่)*
- **Message Content Intent** *(สำหรับระบบเก็บ Transcript ของ Ticket)*

## ตั้งค่าบนโฮสต์ (MinNu.Cloud)
- **คำสั่งติดตั้ง:** `npm install`
- **คำสั่งเริ่มแอป:** `node index.js`
- **Environment Variable:** `DISCORD_TOKEN` = Bot Token ของคุณ *(ห้ามใส่ใน GitHub)*

## คำสั่งใน Discord (แอดมิน)
- `/ticket-setup` — ตั้งค่าหมวด Ticket, ห้องเก็บ Log, ยศแอดมิน
- `/ticket-panel` — ส่งกล่องปุ่มเปิด Ticket ลงห้องปัจจุบัน
- `/ticket-add` / `/ticket-remove` / `/ticket-close` — จัดการในห้อง Ticket
- `/welcome-setup` — ตั้งค่าห้องต้อนรับสมาชิกใหม่ (เลือกห้อง welcome, อ่านก่อน, รับยศ)
- `/welcome-test` — ทดสอบส่งการ์ดต้อนรับลงห้องทันที
- `/role-panel` — ส่งกล่องปุ่มกดรับยศ (เช่นยศ `𝑀𝑒𝑚𝑏𝑒𝑟`) ลงห้องปัจจุบัน
- `/shop-setup` — สร้างทั้งห้องแจ้งสถานะร้าน (`🟢・𝑠𝑡𝑎𝑡𝑢𝑠-𝑜𝑝𝑒𝑛` ใน `[𝑐𝑜𝑚𝑚𝑢𝑛𝑖𝑡𝑦]`) และห้องควบคุม (`🎛️-เปิดปิด-ควบคุมสถานะร้าน` ใน `[𝑠𝑡𝑎𝑓𝑓 𝑜𝑛𝑙𝑦]`) ให้อัตโนมัติในคำสั่งเดียว
- `/shop-control` — สร้าง/อัปเดตแผงปุ่มกด 3 สถานะ (`🟢 เปิดร้าน` / `🐊 ให้อาหารจระเข้เดี๋ยวมา` / `🔴 ปิดร้าน`) ในห้อง `#🎛️-เปิดปิด-ควบคุมสถานะร้าน` (Staff Only)
- `/shop-status` — สลับสถานะร้านทันทีจากห้องไหนก็ได้
