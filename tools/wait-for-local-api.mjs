const apiPort = process.env.ATLAS_API_PORT ?? process.env.PORT ?? "4318";
const apiUrl = new URL("/api/health", process.env.ATLAS_API_ORIGIN ?? `http://127.0.0.1:${apiPort}`);
const timeoutMilliseconds = 180_000;
const retryMilliseconds = 250;
const startedAt = Date.now();

process.stdout.write(`Waiting for the local API at ${apiUrl.origin}...\n`);

while (Date.now() - startedAt < timeoutMilliseconds) {
  try {
    const response = await fetch(apiUrl, { signal: AbortSignal.timeout(2_000) });
    process.stdout.write(`Local API responded with HTTP ${response.status}; starting Vite.\n`);
    process.exit(0);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, retryMilliseconds));
  }
}

console.error(`Local API did not become reachable at ${apiUrl.origin} within ${timeoutMilliseconds / 1_000} seconds. Inspect the server output above.`);
process.exit(1);
