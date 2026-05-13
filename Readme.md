# AyadCloud

A self-hosted Platform as a Service (PaaS) — deploy any web app from a GitHub URL with zero manual configuration.

Paste a link. Get a live HTTPS subdomain in minutes. Like Heroku, but running on your own infrastructure.

---

## What it does

AyadCloud handles the entire deployment pipeline automatically:

1. Parses the GitHub URL (supports subfolders, branches, monorepos)
2. Clones the repository
3. Detects the project type from real files
4. Generates a production-optimized Dockerfile
5. Builds and runs the app in an isolated Docker container
6. Registers the app under `appname.ayadcloud.com` via Nginx
7. Serves it over HTTPS with a wildcard SSL certificate

---

## Supported Frameworks

| Framework | Detection Signal | Served By |
|-----------|-----------------|-----------|
| Next.js | `next` dependency | Node.js 20 |
| React (Vite) | `vite` dep or config | nginx |
| React (CRA) | `react-scripts` | nginx |
| Express.js | `express` dep | Node.js 20 |
| Node.js | `package.json` | Node.js 20 |
| FastAPI | `fastapi` in requirements | Python 3.12 |
| Flask | `flask` in requirements | Python 3.12 |
| Django | `django` in requirements | Python 3.12 |
| Laravel | `artisan` + `composer.json` | PHP 8.2 + nginx |
| Static HTML | `index.html` at root | nginx |
| Python generic | `requirements.txt` | Python 3.12 |

---

## Features

- **Auto-detection** — no Dockerfile or config needed from the user
- **Subfolder deploy** — supports GitHub `/tree/branch/path` URLs via `git sparse-checkout`
- **Multi-container** — `frontend/` + `backend/` repos deploy as two containers with split Nginx routing (`/` → frontend, `/api/` → backend)
- **Browser terminal** — real PTY via xterm.js + node-pty over WebSocket
- **Live logs** — build output and runtime logs in real time via SSE
- **GitHub webhooks** — auto-redeploy on `git push` with HMAC-SHA256 verification
- **Environment variables** — auto-scanned from `.env.example`, editable in dashboard
- **Lifecycle controls** — start, stop, redeploy, delete from the dashboard
- **JWT authentication** — with brute-force IP blocking
- **Resource limits** — 512MB RAM, 0.5 CPU per container

---

## Architecture

Two servers in the Data Center:

```
192.168.1.101  —  Backend server
                  Node.js API (PM2)
                  Docker engine
                  MongoDB

192.168.1.104  —  Nginx server
                  Reverse proxy
                  Wildcard SSL (*.ayadcloud.com)
                  Dynamic subdomain map
```

The backend runs directly on the host (not containerized) to access the Docker socket. All deployed app containers run on a dedicated `paas-net` Docker bridge network.

### Network Infrastructure

Built on a multi-site enterprise topology in GNS3 with Cisco IOS:

```
Data Center  (192.168.1.0/24)   — Docker + Nginx servers
Headquarters (10.0.0.0/24)      — connected via R1
Branch Office(10.1.1.0/24)      — connected via R2
Core backbone                   — R1, R2, R3 triangle with OSPF Area 0
ISP / Cloud  — PAT on DC router for internet access
```

All routing is OSPF Area 0. WAN links use `/30` subnets. A request from the Branch office crosses 3 router hops before reaching a container.

### Request Flow

```
Browser → DNS → Nginx (192.168.1.104:443)
  → SSL termination
  → subdomains.map lookup
  → proxy_pass → Docker container (192.168.1.101:PORT)
  → Response
```

---

## Stack

**Backend**
- Node.js + Express
- MongoDB + Mongoose
- Docker (BuildKit)
- PM2
- node-pty (terminal)
- ws (WebSocket)

**Frontend**
- React 18 + Vite
- Tailwind CSS
- xterm.js
- Axios + Zustand

**Infrastructure**
- Nginx (reverse proxy + SSL)
- Docker + Docker networks
- GNS3 + Cisco IOS (network simulation)
- OSPF + PAT

---

## Deploy Pipeline (16 steps)

```
1.  Parse URL           → repo, branch, subfolder
2.  Validate input      → subdomain unique, user under limit
3.  Allocate port       → atomic MongoDB $inc (5000–9000)
4.  Create DB record    → status: pending
5.  Queue job           → return 202 immediately
6.  Mark building       → dashboard shows badge
7.  Clone repo          → sparse-checkout for subfolders
8.  Detect type         → reads real files, 11 types
9.  Generate Dockerfile → tailored to detected type
10. Build image         → DOCKER_BUILDKIT=1 with caching
11. Run container       → paas-net, 512MB RAM, 0.5 CPU
12. Health check        → HTTP ping every 3s, up to 10min
13. SSH to Nginx        → append to subdomains.map
14. nginx -t && reload  → config tested before applying
15. Update DB           → status: running
16. App live            → https://appname.ayadcloud.com
```

---

## Known Limitations

Detection works well for standard repos but some edge cases still fail:

- **Custom Vite `outDir`** — if not `dist/` or `build/`, the nginx COPY step fails
- **Non-standard Flask entry points** — gunicorn tries `app:app`, `flasky:app`, `wsgi:app` in order; other names fail
- **Next.js build-time secrets** — `NEXT_PUBLIC_*` vars need to be baked at build time, not injected at runtime
- **Django with custom WSGI module name** — falls back to `manage.py runserver` (not production-grade)
- **Monorepos without `frontend/backend` naming** — non-standard directory names skip multi-container detection
- **Private repositories** — not supported; requires SSH key provisioning per user
- **Build-time secrets** — env vars are injected at `docker run`, not during `docker build`

The system fails loudly with a clear error rather than silently deploying the wrong thing.

---

## Setup

### Requirements

- Node.js 18+
- Docker
- MongoDB
- PM2
- git 2.25+ (for sparse-checkout)
- SSH access from backend server to Nginx server

### Backend

```bash
cd paas-backend
npm install
cp .env.example .env
# Fill in: NGINX_IP, BACKEND_IP, JWT_SECRET, MONGO_URI, PORT

pm2 start index.js --name paas-backend
pm2 save && pm2 startup
```

### Nginx server

```bash
cp nginx.conf /etc/nginx/nginx.conf
cp sites-enabled/default /etc/nginx/sites-enabled/default
mkdir -p /etc/nginx/apps
mkdir -p /etc/nginx/maps
cp maps/subdomains.map /etc/nginx/maps/subdomains.map

nginx -t && nginx -s reload
```

### Frontend

```bash
cd frontend
npm install
npm run dev       # development
npm run build     # production → copy dist/ to web server
```

### SSH key (backend → nginx)

```bash
# On backend server (192.168.1.101):
ssh-keygen -t ed25519
ssh-copy-id root@192.168.1.104
```

---

## Environment Variables

```env
PORT=3000
MONGO_URI=mongodb://127.0.0.1:27017/ayadcloud
JWT_SECRET=your_64_byte_random_secret
NGINX_IP=192.168.1.104
BACKEND_IP=192.168.1.101
NGINX_USER=root
APPS_DIR=/root/apps
```

---

## Project Structure

```
paas-backend/
├── index.js                    # Entry point
├── middleware/
│   └── auth.js                 # JWT validation
├── models/
│   ├── App.js                  # App state model
│   ├── User.js                 # User model
│   └── Counter.js              # Atomic port allocator
├── routes/
│   ├── apps.routes.js          # All app endpoints
│   └── auth.routes.js          # Auth endpoints
└── services/
    ├── detector.service.js     # Project type detection
    ├── docker.service.js       # Container lifecycle
    ├── nginx.service.js        # Nginx routing management
    ├── queue.service.js        # Async deploy queue
    ├── terminal.service.js     # WebSocket terminal
    ├── repo-scanner.service.js # Pre-clone repo scan
    └── url-parser.service.js   # GitHub URL parsing

frontend/
├── src/
│   ├── components/
│   │   ├── DeployModal.jsx     # Deploy flow with scan
│   │   ├── AppCard.jsx         # App status card
│   │   └── Terminal.jsx        # xterm.js terminal
│   ├── pages/
│   │   ├── DashboardPage.jsx
│   │   └── AppDetailPage.jsx
│   └── api/
│       └── axios.js            # HTTP client
```

---

## Security

- JWT with 7-day expiry
- bcrypt password hashing (cost factor 12)
- Every DB query filtered by `userId` — users cannot access each other's apps
- Terminal: 3-step handshake (JWT → ownership check → PTY) — container name always from DB, never from client
- `execFile()` throughout — no shell injection via `exec()`
- GitHub webhook HMAC-SHA256 verification with `crypto.timingSafeEqual()`
- Brute-force protection: 10 failed logins → 15-minute IP block
