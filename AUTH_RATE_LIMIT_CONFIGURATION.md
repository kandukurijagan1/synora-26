# SYNORA-26 — Supabase Auth Rate-Limit Configuration & Token-Bucket Math

> **No production Auth settings were modified.** Test changes on **staging (`kiossshtvsrdmlbtqtez`) ONLY** before requesting production approval.

## 1. Verified GoTrue Token-Bucket Behavior
Source: Supabase Auth Rate Limits docs + GoTrue `apilimiter.go` + **empirical `k6` staging measurement (`2026-12-27`)**.

- **Endpoint:** `/auth/v1/token` (`rate_limit_token_refresh` / Dashboard: **Authentication → Rate Limits → Token refreshes and sign-ins**)
- **Shared bucket per source IP:** PKCE OAuth exchanges + password grants + ID token grants + token refreshes + failed attempts.
- **Default setting:** **`150` requests / `5` min** → refill rate = `150 / 300s` = **`0.50 tokens/sec`** (1 token every 2s).
- **Observed burst ceiling:** **`30` requests** (matches real staging `k6` `burst500`: `30 + 0.50 × 29.3s ≈ 44.6` → **`44 / 500` HTTP `200`, `456 / 500` HTTP `429`**!).

## 2. Exact Completion-Window Math for 500 Shared-IP Logins

> **Correction:** `600–750 req / 5 min` does **NOT** complete 500 shared-IP logins within 30 seconds.

| `rate_limit_token_refresh` (req / 5 min) | Refill Rate | Logins in 30s *(burst capped at `30`)* | Full 500-User Drain *(burst = `30`)* | Logins in 30s *(if burst = `0.2 × R`)* | Brute-Force Safety |
|---:|---:|---:|---:|---:|---|
| **`150` (Default)** | `0.50 / s` | **`45`** *(measured: `44`)* | **`~15.7 min`** | `45` | Strong |
| `600` | `2.00 / s` | **`90`** | **`~3.9 min`** | `180` | Moderate |
| `750` | `2.50 / s` | **`105`** | **`~3.1 min`** | `225` | Moderate |
| `1,500` | `5.00 / s` | **`180`** | **`~1.6 min`** | `450` | Reduced on password grants |
| `1,800` | `6.00 / s` | **`210`** | **`~1.3 min`** | `540` | Reduced on password grants |
| `4,700` | `15.67 / s` | **`500`** | **`~30 sec`** | `1,410` | **Weak — DO NOT leave permanently** |

*(Empirical verification of whether Supabase Cloud's hosted GoTrue caps burst at `30` or scales with `R` requires raising `rate_limit_token_refresh` on staging `kiossshtvsrdmlbtqtez` and re-running `k6 burst500`.)*

## 3. Separate-IP Networks (Mobile Data / Non-Shared Wi-Fi)
- Each distinct public IP receives its own `30`-burst + `R/300` bucket.
- **No rate-limit increase is needed for 500 distinct public IPs** (minor CGNAT sharing on Jio/Airtel still typically stays below `150/5m` unless dozens of phones share one NAT IP in the same hall).
- Primary remaining risk on separate IPs is **Free Tier micro CPU (`1 GB` RAM)** — still **`UNVERIFIED`** until tested with distributed multi-IP load.

## 4. Recommended Strategy (Zero Single-IP Proxy!)
1. **Do NOT route logins through a single-IP admission proxy** — that funnels every attendee onto 1 IP and worsens `429` rejections.
2. **Test on staging first:** Open `https://supabase.com/dashboard/project/kiossshtvsrdmlbtqtez/auth/rate-limits` → temporarily set **Token refreshes and sign-ins** to **`1500`** (or **`1800`**) → run `k6` `burst500`, `500`-VU `get_team_portal_bootstrap`, and `500`-VU parallel HTTP `lock_team_problem_statement_google`.
3. **Production event window (approval required):** Choose the **lowest safe value** validated on staging (remember Google OAuth is used in production Team Portal — keep brute-force protections active and revert to `150` right after the event!).
4. **Never** disable Auth rate limits, disable refresh-token rotation, or spoof `X-Forwarded-For` / `sb-forwarded-for`.

## 5. Exact Update Path (Staging Only!)
- Dashboard UI: `https://supabase.com/dashboard/project/kiossshtvsrdmlbtqtez/auth/rate-limits`
- Management API (if using a PAT, staging ref ONLY):
  ```bash
  curl -X PATCH "https://api.supabase.com/v1/projects/kiossshtvsrdmlbtqtez/config/auth" \
    -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"rate_limit_token_refresh": 1500}'
  ```
