/**
 * AWS Cognito Pre-Token Generation Lambda Trigger (V2_0 — Essentials Tier)
 *
 * Purpose:
 *   Injects Supabase-required claims (`role`, `email`, `email_verified`, `name`)
 *   directly into the Cognito Access Token so PostgREST & PostgreSQL RLS
 *   (`auth.uid()`, `auth.jwt() ->> 'email'`, `auth_email_is_verified()`) accept
 *   Cognito RS256 JWTs with zero proxy servers.
 *
 * Security invariants:
 *   - NEVER hardcodes `email_verified: true`. Fails closed if email is unverified.
 *   - Copies immutable Cognito attribute values only (never accepts client overrides).
 *   - Never grants `admin` or `service_role` claims inside the token; organizer roles
 *     remain strictly server-side in `public.organizer_access`.
 */

export const handler = async (event) => {
  const attrs = event?.request?.userAttributes ?? {};
  const rawEmail = String(attrs.email ?? '').trim().toLowerCase();
  const isVerified = String(attrs.email_verified ?? '').toLowerCase() === 'true';
  const displayName = String(attrs.name ?? attrs.given_name ?? rawEmail.split('@')[0] ?? '').trim().slice(0, 120);

  if (!rawEmail || !isVerified) {
    // Fail closed: do NOT grant Postgres `authenticated` role to unverified emails.
    throw new Error('Verified email address is required to access SYNORA-26.');
  }

  event.response = {
    claimsAndScopeOverrideDetails: {
      accessTokenGeneration: {
        claimsToAddOrOverride: {
          role: 'authenticated',
          email: rawEmail,
          email_verified: true,
          name: displayName,
          user_metadata: { full_name: displayName, email_verified: true },
        },
      },
      idTokenGeneration: {
        claimsToAddOrOverride: {
          role: 'authenticated',
          email: rawEmail,
          email_verified: true,
          name: displayName,
        },
      },
    },
  };

  return event;
};
