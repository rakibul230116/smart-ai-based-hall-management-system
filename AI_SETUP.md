# ✨ AI Features Setup Guide

## Step 1 — API Key সেট করো
`.env` ফাইলে এই line টি আপডেট করো:
```
ANTHROPIC_API_KEY=sk-ant-তোমার-actual-key-এখানে
```
👉 Free key পাও: https://console.anthropic.com

## Step 2 — MySQL Migration চালাও (একবার)
```bash
mysql -u root -p hall_management < migrations/ai_fields.sql
```

## Step 3 — Server restart করো
```bash
node app.js
```

---

## 🎯 AI Features List

| Feature | URL | কে ব্যবহার করতে পারবে |
|---------|-----|----------------------|
| 🤖 AI Chatbot | /ai/chat | Admin + Student |
| 📝 Smart Complaint | /ai/smart-complaint | Student |
| ✨ Notice Generator | /ai/notice-generator | Admin only |
| 📄 Document Generator | /ai/document-generator | Admin + Student |
| 📈 Smart Analytics | /ai/analytics | Admin only |
| ✨ AI Complaint Reply | Admin → Complaints page | Admin only |

---

## 🔔 Smart Notification কিভাবে কাজ করে

| Student Complaint | AI বোঝে | কে Notify পাবে |
|-------------------|---------|----------------|
| "রাতের খাবারে পোকা" | food/meal | 🍽️ Dining Manager |
| "আগুন লেগেছে" | fire/emergency | 🔥 Provost |
| "পানি লিক" | plumbing/water | 🔧 Maintenance |
| "চুরি হয়েছে" | theft/security | 🛡️ Security Guard |
| "WiFi কাজ না" | wifi/internet | 📶 Admin (IT) |
| "Fee সমস্যা" | fee/payment | 💳 Admin |

Real-time **browser popup** আসে সঠিক person এর screen এ।

---

## 📁 নতুন Files যা Add হয়েছে

```
routes/ai.js                          ← সব AI API routes
views/ai/chat.ejs                     ← AI Chatbot page
views/ai/smart-complaint.ejs          ← Smart Complaint form
views/ai/notice-generator.ejs         ← AI Notice Generator
views/ai/document-generator.ejs       ← Document Generator
views/ai/analytics.ejs                ← Smart Analytics
views/admin/partials/sidebar.ejs      ← Updated (AI links + notifications)
views/student/partials/sidebar.ejs    ← Updated (AI links)
views/admin/complaints.ejs            ← Updated (✨ AI Draft Reply button)
app.js                                ← Updated (AI route + socket rooms)
.env                                  ← Updated (ANTHROPIC_API_KEY added)
migrations/ai_fields.sql              ← Run once in MySQL
```
