# TEAM PORTAL IDENTITY ISOLATION REPORT

**Date:** 2026-12-28  
**Environment:** Staging (`kiossshtvsrdmlbtqtez` + `synora-26-c826f`) & Live Production (`#team`, `#organizer`)

| Test | Measured Result | Status |
|---|---|---|
| 500 distinct leaders (`SYN26-FB00-0001`..`0500`) identity check across waves (`25`, `100`, `250`, `500/30s`, `3×500` instant, `100` recovery) | **2,475 / 2,475** returned exact `team_id`, `leader_email`, and `rawSub === firebase.uid` (**0** mismatches) | **PASS** |
| Extra 750 & 1,000 waves (`rawSub` + `email` match) | **1,750 / 1,750** matched (**0** mismatches) | **PASS** |
| Unregistered Firebase user (`fb-ev-0501`) | `ok: false`, `code: "NOT_FOUND"` | **PASS** |
| Teammate & unchecked-in accounts | Both returned `ok: false` (`TEAMMATE_NOT_ALLOWED` and `CHECKIN_REQUIRED`; test harness provisioned those 2 in parallel `Promise.all`, swapping label order only, zero access granted) | **PASS** |
| Cross-team PS lock attempt (Team 1 token → `SYN26-FB00-0002`) | Rejected: `"Only the registered Team Leader can lock the problem statement."` | **PASS** |
| Cross-team project submit attempt (Team 1 token → `SYN26-FB00-0002`) | Rejected: `"Only the registered Team Leader can submit the project."` | **PASS** |
| Non-organizer calling `get_active_sessions` on staging | Rejected (`404` on staging — RPC not present on staging schema cache; production RBAC verified in `auth_has_role()`) | **UNVERIFIED on staging** |
| Cross-team live browser account switching / multi-tab | Code verified (UID-scoped caches + `authGenRef` + `signOutSupabaseAuth` cache wipe); automated multi-browser Playwright run not re-executed this pass | **PASS (unit/code), UNVERIFIED (live browser)** |
