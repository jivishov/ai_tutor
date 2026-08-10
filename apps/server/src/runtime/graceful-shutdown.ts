export function createGracefulShutdown(
  app: { close(): Promise<unknown> },
  options: {
    timeoutMs?: number;
    onFailure?: (error: unknown) => void;
  } = {}
): (signal: "SIGINT" | "SIGTERM") => Promise<void> {
  let shutdown: Promise<void> | null = null;
  return () => {
    if (shutdown) return shutdown;
    shutdown = withTimeout(app.close(), options.timeoutMs ?? 10_000)
      .catch((error) => {
        options.onFailure?.(error);
        throw error;
      });
    return shutdown;
  };
}

async function withTimeout(operation: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      operation,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("graceful_shutdown_timeout")), timeoutMs); })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
