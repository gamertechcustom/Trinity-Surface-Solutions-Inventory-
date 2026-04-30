# Material Inventory

A server-backed inventory app with admin/user logins, password hashing, server-side sessions, inventory checkout, stock updates, and activity logs.

## Run Locally

```powershell
node server.cjs
```

Open `http://127.0.0.1:4173`.

On first run, the app creates `data/initial-admin.txt` with the first admin password. Sign in as `admin`, then create named admin/user accounts in Settings.

## Public Deployment Notes

- Put the app behind HTTPS before public use.
- Set `SESSION_SECRET` to a long random value in your host environment.
- Set `COOKIE_SECURE=true` when running behind HTTPS.
- Back up the `data` folder regularly.
- For larger teams, move `data/store.json` to a managed database such as Postgres.
