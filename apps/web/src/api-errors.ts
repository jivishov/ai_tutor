import type { PublicProviderAuthorizationChallenge } from "@atlas/contracts";

export class AtlasApiError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
    readonly actualVersion: number | null = null,
    readonly challenge: PublicProviderAuthorizationChallenge | null = null
  ) {
    super(message);
    this.name = "AtlasApiError";
  }
}

export async function apiErrorFromResponse(response: Response, fallback: string): Promise<AtlasApiError> {
  let failure: { code?: unknown; message?: unknown; actualVersion?: unknown; challenge?: unknown } = {};
  try { failure = await response.json() as typeof failure; } catch { /* Use the sanitized local fallback. */ }
  const code = typeof failure.code === "string" ? failure.code : null;
  return new AtlasApiError(
    typeof failure.message === "string" ? failure.message : code === "csrf_failed" ? "The local session changed. Try again." : fallback,
    code,
    typeof failure.actualVersion === "number" ? failure.actualVersion : null,
    isAuthorizationChallenge(failure.challenge) ? failure.challenge : null
  );
}

function isAuthorizationChallenge(value: unknown): value is PublicProviderAuthorizationChallenge {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.jobId === "string" && typeof candidate.nonce === "string" && candidate.mode === "pro" && typeof candidate.operationKind === "string";
}

export function isStaleVersionError(reason: unknown): reason is AtlasApiError {
  return reason instanceof AtlasApiError && reason.code === "stale_version";
}
