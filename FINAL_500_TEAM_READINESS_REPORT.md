# SYNORA-26 — Final 500-Team Readiness Report (Consolidated Index)

This file has been superseded with the full `500` / `750` / `1,000` / `2,000` / **`60-minute` sustained** real staging results and the Cognito compatibility audit:

- **Primary Production Readiness Report:** [FINAL_500_TEAM_PRODUCTION_READINESS_REPORT.md](./FINAL_500_TEAM_PRODUCTION_READINESS_REPORT.md)
- **Authentication Provider Comparison (Supabase vs Cognito vs Firebase):** [FINAL_AUTH_PROVIDER_COMPARISON.md](./FINAL_AUTH_PROVIDER_COMPARISON.md)
- **Deployment & Rollback Guide (Migrations `033`–`035`, Commit A vs Commit B):** [PRODUCTION_DEPLOYMENT_GUIDE.md](./PRODUCTION_DEPLOYMENT_GUIDE.md)
- **Event-Day Monitoring Guide:** [EVENT_DAY_MONITORING_GUIDE.md](./EVENT_DAY_MONITORING_GUIDE.md)

## Quick Headline Verdict (500 Independent Teams)
- **Post-login steady-state (500 teams, 60 min):** `16/30` clean windows = **`100.00%`, P95 `204–759 ms`, `0` `429`s, `0` mismatches, `0` PS drift** *(overall `27,089/28,690` = `94.42%` due to a ~2.5-min local ISP blip in `W13–W14` that broke `22` unretried refreshes)*.
- **500 simultaneous project submissions (`035` PK lookup):** **`500 / 500` `OK`, `3.09s`, P95 `2,792 ms`**, cross-team **`FORBIDDEN`**.
- **750-team safety:** **`750/750` bootstrap (P95 `6.43s`), `750/750` PS lock (P95 `8.21s`), `250/250` submissions (P95 `1.07s`)**.
- **1,000-team stress:** Bootstrap `981/1,000`, PS lock `801/1,000` (`199` TLS/socket drops), **`1,000/1,000` HTTP `200` submissions**, **`1,000/1,000` PS usage**, **`0` DB drift**, recovery **`50/50` (`P95 190 ms`)**.
- **2,000 public visitor API reads:** **`2,000 / 2,000` (`100.00%`), `0` errors**.
- **500 fresh logins in `30s` / `5 min` on 1 shared IP:** **FAIL on default Supabase Free Auth (`44/500` in `30s`, `180/500` max in `5m`)** — live Amazon Cognito Essentials test **`UNVERIFIED`** pending AWS credentials & staging Google OAuth Client ID.
- **Production (`kkxhnsqtigeqgcbljniu`), live data & Android `v1.0.2`:** **UNTOUCHED.**
