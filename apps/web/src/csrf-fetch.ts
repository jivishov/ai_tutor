const refreshedTokens = new Map<string, string>();
let sessionRefresh: Promise<string | null> | null = null;

export async function fetchWithCsrfRecovery(input: RequestInfo | URL, init: RequestInit, presentedToken: string): Promise<Response> {
  const activeToken = refreshedTokens.get(presentedToken) ?? presentedToken;
  const first = await fetchWithToken(input, init, activeToken);
  if (!(await isCsrfFailure(first)) || init.signal?.aborted) return first;

  const refreshedToken = await refreshCsrfToken();
  if (!refreshedToken || init.signal?.aborted) return first;

  refreshedTokens.set(presentedToken, refreshedToken);
  refreshedTokens.set(activeToken, refreshedToken);
  return fetchWithToken(input, init, refreshedToken);
}

async function refreshCsrfToken(): Promise<string | null> {
  sessionRefresh ??= fetch("/api/session", { credentials: "same-origin", cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) return null;
      const payload = await response.json() as { csrfToken?: unknown };
      return typeof payload.csrfToken === "string" && payload.csrfToken ? payload.csrfToken : null;
    })
    .catch(() => null);
  const currentRefresh = sessionRefresh;
  try { return await currentRefresh; }
  finally { if (sessionRefresh === currentRefresh) sessionRefresh = null; }
}

function fetchWithToken(input: RequestInfo | URL, init: RequestInit, csrfToken: string): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-csrf-token", csrfToken);
  return fetch(input, { ...init, headers });
}

async function isCsrfFailure(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  try {
    const failure = await response.clone().json() as { code?: unknown };
    return failure.code === "csrf_failed";
  } catch {
    return false;
  }
}
