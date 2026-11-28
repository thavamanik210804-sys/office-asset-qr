# Office IT Asset & Workstation QR Manager (Full-Stack: Frontend + Backend)

Complete Offline + Online Full-Stack application for managing office workstation IT assets with printable QR code bay stickers, read-only QR scan view, JWT Admin authentication, and automatic offline sync.

## Project Structure
```
office-asset-qr-fullstack/
├── backend/
│   ├── server.js         # Express REST API + serves Frontend PWA
│   ├── db.js             # Persistent atomic JSON database (zero native compile issues)
│   ├── schema.sql        # Optional PostgreSQL schema for cloud migration
│   ├── package.json      # Dependencies (express, bcryptjs, jsonwebtoken, cors, dotenv)
│   └── .env.example      # Environment config template
└── frontend/
    ├── index.html        # Main Dashboard + Read-only QR Scan View + Modals
    ├── styles.css        # Responsive UI + Print-ready QR Sticker CSS
    ├── app.js            # API client + Offline Cache + Auto-Sync Queue
    ├── qrcode.js         # 100% Offline pure-JS QR code generator
    ├── manifest.json     # PWA Install Manifest
    └── sw.js             # Service Worker for Offline Caching
```

## Quick Start (Works on Office Wi-Fi Without Internet!)

1. **Install Node.js** (v18+ recommended) on your Office PC / Server.
2. Open Terminal / Command Prompt inside the `backend` folder:
   ```bash
   cd backend
   npm install
   npm start
   ```
3. You will see two URLs printed in the terminal:
   - **Local PC:** `http://localhost:3000`
   - **Office Wi-Fi (LAN):** `http://192.168.x.x:3000`
4. Open the **Office Wi-Fi URL** on your PC/mobile, login as Admin, add workstations, and click **QR Sticker -> Print Sticker**.
5. Stick the printed QR code on each employee's bay. Anyone on Office Wi-Fi who scans it immediately gets the read-only asset page (`http://192.168.x.x:3000/?ws=WS-101`).

## Default Admin Credentials
- **Username:** `admin`
- **Password:** `admin123`
*(After logging in, click **Change Password** in the top bar to set your own secure password. Passwords are stored encrypted with bcrypt.)*

## Deploying Online (Render / Railway / VPS)
1. Push this folder to GitHub.
2. Create a new Web Service with:
   - **Root Directory:** `backend`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
3. Add environment variables:
   - `JWT_SECRET` — a strong secret key
   - `PUBLIC_URL` — your live URL (e.g. `https://office-asset-qr.onrender.com`)
   - `DATABASE_URL` — **Recommended for permanent storage on Render!** Create a free PostgreSQL database on [Neon](https://neon.tech) or [Supabase](https://supabase.com) (or Render Postgres) and paste its connection string here. Without `DATABASE_URL`, Render's free tier resets local `database.json` whenever the service sleeps or redeploys. Tables are created automatically on startup.
