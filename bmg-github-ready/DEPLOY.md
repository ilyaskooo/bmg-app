# Деплой BMG (Be My Guest) в облако 24/7

Чтобы приложение работало **с телефона из любой сети и при выключенном ПК**, разместите его на облачном сервере. Проект уже полностью подготовлен:
- Zero-dependency Node.js (`node server.js`, Node 20/22).
- Переменная `DATA_DIR` (база `db.json` пишется в подключённый постоянный Volume).
- Проверка здоровья `/api/health`.
- Готовые конфиги: `Dockerfile`, `railway.json`, `render.yaml`, `fly.toml`, `.gitignore`, `.dockerignore`.

## Вариант 1 (самый быстрый и надёжный): Railway
1. Создайте бесплатный репозиторий на [github.com/new](https://github.com/new).
2. Загрузите туда содержимое папки `bmg-app` прямо через браузер (**Add file → Upload files** — Git ставить не нужно) и нажмите **Commit changes**.
3. Откройте [railway.app](https://railway.app) → **New Project → Deploy from GitHub repo** → выберите репозиторий.
   - Railway сам подхватит `Dockerfile` и `railway.json`.
4. В сервисе откройте вкладку **Volumes → Add Volume** → Mount Path: `/data`.
   - Так база `db.json` сохранится навсегда между перезапусками и обновлениями.
5. Во вкладке **Settings → Networking → Generate Domain** получите постоянную ссылку вида:
   - `https://<ваш-домен>.up.railway.app/guest`
   - `https://<ваш-домен>.up.railway.app/crm`

## Вариант 2 (бесплатный тест): Render
1. Загрузите папку `bmg-app` в GitHub (через браузер).
2. Откройте [render.com](https://render.com) → **New → Blueprint** (подхватит `render.yaml`) или **New → Web Service**.
3. Получите постоянный адрес `https://<ваш-сервис>.onrender.com/guest` и `/crm`.
> На бесплатном тарифе Render сервер засыпает через ~15 минут без запросов (просыпается за ~30 сек), а диск временный — для сохранения данных подключите Disk на плане Starter (\$7/мес) либо переведите `lib/store.js` на PostgreSQL/Supabase.

## Вариант 3: Fly.io (Docker + постоянный том `/data`)
После установки `flyctl` и входа (`fly auth login`):
```powershell
cd C:\Users\User\.gemini\antigravity\scratch\bmg-app
fly volumes create bmg_data --region fra --size 1
fly deploy
```

## Переменные окружения
| Переменная | По умолчанию | Назначение |
|---|---|---|
| `PORT` | `3456` | Порт HTTP-сервера (облако задаёт само) |
| `HOST` | `0.0.0.0` | Слушать все интерфейсы |
| `DATA_DIR` | `./data` | Папка для постоянного `db.json` (на облаке: `/data`) |
