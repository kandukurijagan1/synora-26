# SYNORA-26 — Session Management & Inactivity Policy Report

## Inactivity Policy (Updated in `src/App.tsx`)

| Portal / Role | Idle Timeout | Pre-Logout Warning | User Controls |
|---|---|---|---|
| **Team Portal & Participants** | **60 minutes** | At **55 min** (`5 min` remaining) | **Stay Signed In** / **Logout** |
| **Organizer Desk & Staff** (`getOrganizerSessionSync()` or `activeView === 'organizer'`) | **10 minutes** *(preserved)* | At **8 min** (`2 min` remaining) | **Stay Signed In** / **Logout** |

### Security Properties Verified
- **Genuine activity only:** Only `pointerdown`, `keydown`, `touchstart`, `scroll`, `mousemove`, or clicking **"Stay Signed In"** updates `synora_last_activity_at`. **Zero** artificial activity or keep-alive heartbeats.
- **Cross-tab & sleep-safe:** Shared `localStorage` timestamp checked on mount, `visibilitychange`, `focus`, `storage` events, and every `30s`.
- **Shared computer safety:** Explicit **Logout** button clears identity refs, `synora_team_portal_session_v1`, UID-scoped caches, exit beacon token, and signs out Supabase session locally. Organizer sessions retain strict 10-minute auto-logout.
- **Provider session separation:** Application idle timeout is independent from Supabase Auth JWT expiry & refresh-token rotation (`autoRefreshToken: true`, `persistSession: true`, `flowType: 'pkce'`).
- **Dynamic logout message:** `TeamPortalView` reads `event.detail?.message` instead of a hardcoded `"10 minutes"` notice.

## Identity Isolation & Cross-Tab Guarantees
- Immutable cache keys: `${sessionUserId}:${sessionEmail}` for both `get_my_registered_team` and `get_team_portal_bootstrap`.
- Monotonic `myRegisteredTeamEpoch` and `authGenRef` reject stale responses arriving after logout or account switch.
- **4** explicit `IDENTITY_MISMATCH` guards in `src/services/supabaseApi.ts` validate `identity.uid`, `identity.email`, and `team.leader_email`.
- Zero PII logged in `loginBurstManager.ts` metrics (`attempts`, `succeeded`, `failed`, `rateLimited429`, `retries`, `lastBootstrapMs`, `avgBootstrapMs`, `identityMismatches`, `idleLogouts`).
- **Live Playwright multi-context OAuth testing:** **UNVERIFIED** (requires isolated staging Supabase project & synthetic Google/password fixtures).
