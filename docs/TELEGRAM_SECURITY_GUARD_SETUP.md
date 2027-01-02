# Live Telegram Security Guard Setup (₹0 Cost)

> **Never paste your `TELEGRAM_BOT_TOKEN` or `WEBHOOK_SECRET` into chat, `.env`, `VITE_*`, GitHub, or the APK.**

## Step 1 — Create Your Private Telegram Bot (1 min)
1. Open Telegram → message **`@BotFather`** → send `/newbot`.
2. Choose a name (e.g. `SYNORA Security Guard`) and username (ending in `bot`).
3. Copy the **Bot Token** (`123456:ABC...`).
4. Send `hi` to your new bot, then find your numeric **Chat ID** (message `@userinfobot` or open `https://api.telegram.org/bot<TOKEN>/getUpdates`).

## Step 2 — Add Secrets in Supabase Production (`kkxhnsqtigeqgcbljniu`)
Go to **Supabase Dashboard → Edge Functions → Secrets** and add:
- `TELEGRAM_BOT_TOKEN` = your Bot Token from `@BotFather`
- `TELEGRAM_CHAT_ID` = your numeric Chat ID
- `WEBHOOK_SECRET` = a fresh random hex string (generate privately in PowerShell: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))" | Set-Clipboard`)

## Step 3 — Deploy the Edge Function(s)
Add [supabase/functions/_shared/securityGuard.ts](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/functions/_shared/securityGuard.ts) (via CLI `supabase functions deploy` automatically, or click **+ Add File** in Dashboard), then deploy **`telegram-security-guard`** with [supabase/functions/telegram-security-guard/index.ts](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/functions/telegram-security-guard/index.ts) and set **Verify JWT = OFF** (the function strictly verifies `x-synora-webhook-secret`, `service_role`, or live `admin` JWT internally!).

> **Note:** Also redeploy the updated Edge Functions (`firebase-claim-role`, `organizer-otp-exchange`, `send-certificate-email`, `upload-registration-doc`, `admin-comms`, `sync-worker`) so every endpoint shares `_shared/securityGuard.ts` (rate limits, `no-store`/`nosniff` headers, and coalesced `security_alerts` hooks).

## Step 4 — Connect Live Alerts via Database Webhook
Go to **Supabase Dashboard → Database → Webhooks → Create a new hook**:
- **Name:** `security_alerts_to_telegram`
- **Table:** `public.security_alerts`
- **Events:** **`INSERT`**
- **Type:** **Supabase Edge Functions** → select **`telegram-security-guard`**
- **HTTP Header:** `x-synora-webhook-secret` = same `WEBHOOK_SECRET` from Step 2.

Every time `security_alerts` records a denied OTP exchange, config/lockdown change, bulk update, or blocked deletion, Telegram pings your phone instantly (with 60s anti-spam grouping on non-critical alerts; `critical` alerts always fire immediately!).

## Optional — Regular Hourly Heartbeat ("Guard Online")
In Supabase **SQL Editor** (only if `pg_cron` + `pg_net` are enabled), you can trigger `{ "action": "heartbeat" }` hourly so Telegram confirms your guard is alive even when everything is quiet.
