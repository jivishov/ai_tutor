export type KeyStatus = { configured: boolean; source: "memory" | "environment" | "none" };

export class ProcessKeyVault {
  private memoryKey: string | null = null;

  constructor(private readonly environmentKey: string | undefined = process.env.OPENAI_API_KEY) {}

  set(apiKey: string): void {
    const trimmed = apiKey.trim();
    if (trimmed.length < 20) throw new Error("API key is too short");
    this.memoryKey = trimmed;
  }

  get(): string | null { return this.memoryKey ?? this.environmentKey ?? null; }

  status(): KeyStatus {
    if (this.memoryKey) return { configured: true, source: "memory" };
    if (this.environmentKey) return { configured: true, source: "environment" };
    return { configured: false, source: "none" };
  }

  forget(): void { this.memoryKey = null; }
}
