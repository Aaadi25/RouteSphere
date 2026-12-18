# RUN.md – Windows PowerShell guide (Hinglish)

Har step mein: **kahan** run karna hai, **kya** paste karna hai, aur **success sign** kya dikhega. Secrets (passwords, DB URL) kisi ko paste mat karna, sirf Render/Neon ke forms mein daalna.

## 0. Tools install (ek baar)
Install karo: Git (git-scm.com), Node 22 LTS (nodejs.org), Python 3.11+ (python.org, "Add to PATH" tick), Docker Desktop (sirf local run ke liye).
PowerShell kholo aur check karo:
```powershell
git --version; node -v; python --version
```
Success: teeno versions print hon (node `v22.x`).

## 1. Zip extract
`routesphere-final.zip` ko `C:\dev\routesphere` mein extract karo. Phir PowerShell:
```powershell
cd C:\dev\routesphere
dir
```
Success: `api`, `web`, `analytics-py`, `README.md` dikhein.

## 2. GitHub pe push
1. github.com → New repository → name `routesphere` → **Create** (README add mat karna).
2. PowerShell (same folder):
```powershell
git init -b main
git add .
git commit -m "feat: RouteSphere logistics platform"
git remote add origin https://github.com/<your-username>/routesphere.git
git push -u origin main
```
Success: GitHub repo page pe files dikhein. **Actions** tab mein `CI` run green ho jaye (5–10 min). Deploy workflow skip dikhega, wo normal hai.

## 3. Neon database
1. neon.tech → New project → name `routesphere`, region nearest.
2. Dashboard → **Connect** → do URLs copy karke apne paas notepad mein rakho: **Pooled** (app ke liye) aur **Direct** (pooling off, migrations ke liye). Dono ke end mein `?sslmode=require` ho, `channel_binding` hata do.

## 4. Render – 3 services
render.com → New → **Web Service** → apna GitHub repo → Runtime **Docker**. Teen baar karo:

| Service name | Root Directory | Environment variables |
|---|---|---|
| `routesphere-analytics` | `analytics-py` | `PORT=8000`, `ANALYTICS_SERVICE_TOKEN` = koi lamba random text |
| `routesphere-api` | `api` | `PORT=4000`, `DATABASE_URL` = Neon **pooled** URL, `JWT_ACCESS_SECRET` = 32+ random chars, `WEBHOOK_SIGNING_SECRET` = random, `S3_ENDPOINT=http://localhost:9000`, `ANALYTICS_SERVICE_URL` = analytics ka https URL, `ANALYTICS_SERVICE_TOKEN` = same token, `AI_PROVIDER=mock`, `CORS_ORIGIN` aur `APP_URL` = web ka URL (web banne ke baad update karo) |
| `routesphere-web` | `web` | `PORT=3000`, `API_URL` = api ka https URL |

Order: pehle analytics, phir api, phir web, phir api mein `CORS_ORIGIN`/`APP_URL` update karke **Manual Deploy**.
Success: har service "Live" dikhe. Browser mein `https://routesphere-api-xxxx.onrender.com/health` kholo → `ok` JSON.

## 5. Migrate + seed (apne PC se)
```powershell
cd C:\dev\routesphere\api
npm ci
$env:DATABASE_URL="<Neon DIRECT url yahan>"
npm run migrate
$env:API_URL="https://routesphere-api-xxxx.onrender.com"
npm run seed
```
Success: migrate mein `004_logistics` applied, seed mein demo users ki list. Dobara chalane pe "already seeded" aata hai, wo bhi theek hai.

## 6. Login check
Web URL kholo → login: `dispatcher@routesphere.test`, password `Demo-Passw0rd-2026!`.
Success: Overview pe stat cards aur Shipments mein RS-1000… dikhein. Baaki logins `README.md` mein hain.

## (Optional) Local run
```powershell
cd C:\dev\routesphere
copy .env.example .env      # .env mein CHANGE_ME replace karo
docker compose up --build
```
Success: http://localhost:3000 khule. Phir naye PowerShell mein `cd api; npm ci; npm run seed`.

Atak gaye? Error ka screenshot bhejo (secrets blur karke).
