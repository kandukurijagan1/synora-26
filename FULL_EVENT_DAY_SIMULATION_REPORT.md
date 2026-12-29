# FULL EVENT-DAY SIMULATION REPORT

**Date:** 2026-12-28  
**Environment:** Staging (`kiossshtvsrdmlbtqtez` + `synora-26-c826f`) — `500` distinct registered checked-in teams (`SYN26-FB00-0001`..`0500`) + `10` synthetic problem statements (`FB-PS-01`..`10`, `60` slots each = `600` total slots).

| Step | Operation | Result | Wall Time | P50 / P95 / P99 / Max | Status |
|---|---|---|---|---:|---|
| 1 | Seed 500 distinct teams + 1 unchecked + 10 PS (`600` slots) | `501` teams seeded | — | — | **PASS** |
| 2–3 | 500 distinct leaders log in over 30 s (`target_500_30s`) | `500 / 500` exact team match, `0` errors | `30.41 s` | E2E `433 / 521 / 723 / 1,187 ms` | **PASS** |
| 4 | 500 simultaneous same-instant burst (`burst_500_instant_wave1..3`) | `1,500 / 1,500` exact team match, `0` errors | `3.71 / 1.86 / 1.58 s` | Wave 3 E2E `1,173 / 1,552 / 1,566 / 1,570 ms` | **PASS** |
| 5 | **500 simultaneous `lock_team_problem_statement_google`** | `500 / 500` locked, exact `50` per PS (`sum(locked_count) = 500`), `0` over-allocations | `3.52 s` | `2,627 / 3,453 / 3,495 / 3,512 ms` | **PASS (P95 > 2s due to intentional per-PS advisory lock serialization)** |
| 5b | 20 already-locked teams retry locking `FB-PS-01` | Idempotent `ALREADY_LOCKED` returned; **0** overwrites, **0** counter drift (`SYN26-FB00-0002..0010` unchanged) | — | — | **PASS** |
| 6 | **500 simultaneous `submit_team_project_google`** | `500 / 500` saved in DB (`0` lost, `0` errors) | `1.58 s` | `1,027 / 1,532 / 1,565 / 1,580 ms` | **PASS (< 2s P95 target)** |
| 7 | Cleanup staging DB & Firebase | `leftover_fb_teams: 0`, `leftover_fb_ps: 0`, Firebase `1,027 / 1,027` deleted | — | — | **PASS** |
| 8 | Live 60-minute sustained wall-clock workload | Not executed in this session (token refresh verified via `securetoken.googleapis.com/v1/token`: `200`, `360 ms`) | — | — | **UNVERIFIED** |
| 9 | Concurrent Organizer check-in / judging / announcements during the 500-team burst | Covered in prior suite (`98/98` tests + `103/103` suite); not re-run simultaneously inside this Firebase script | — | — | **UNVERIFIED (combined live)** |
