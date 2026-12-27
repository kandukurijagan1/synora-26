# SYNORA-26 Staging Load-Test Suite (500 / 750 / 1,000 Users)

> **CRITICAL SAFETY RULE:** Never run high-volume traffic, synthetic registrations, file uploads, or destructive tests against production (`kkxhnsqtigeqgcbljniu` or `https://synorahackathon.netlify.app`). Both `synora-mixed-load.js` and `../run-staging-mixed.mjs` hard-refuse production URLs.

## 8 Mandatory Phases

| Profile (`TEST_PROFILE`) | Concurrent Active Users | Duration |
|---|---:|---:|
| `baseline` | 25 | 2 min |
| `light` | 50 | 5 min |
| `normal` | 100 | 5 min |
| `medium` | 250 | 10 min |
| `target` | 500 | 60 min |
| `safety` | 750 | 15 min |
| `stress` | 1,000 | 5 min |
| `recovery` | 100 | 10 min |
| `reg_burst` | 50 → 500 spike | ~3 min |
| `upload_burst` | 20 → 100 spike | ~3 min |
| `all` | Full 8-phase sweep | ~112 min |

## 500-User Mixed Workload Distribution
- **30% (150):** browsing event info & config
- **20% (100):** team portal reads (`ps_usage` / status)
- **15% (75):** digital pass lookup (`get_public_pass`)
- **15% (75):** announcements & rankings (`get_public_leaderboard`)
- **10% (50):** registrations / submissions
- **6% (30):** other participant checks (`get_registration_gate_status`)
- **4% (20):** organizer / judge reads (`get_system_health_snapshot` + paginated teams)

## Commands (Isolated Staging Only)

```bash
k6 run -e TEST_PROFILE=target \
  -e SITE_URL=https://staging.example.com \
  -e SUPABASE_URL=https://<staging-ref>.supabase.co \
  -e SUPABASE_ANON_KEY=<staging-anon-key> \
  load-tests/k6/synora-mixed-load.js

# Local dependency-free mock benchmark (127.0.0.1 only, ZERO external traffic)
node load-tests/run-staging-mixed.mjs --mode=mock --profile=all-fast
```
