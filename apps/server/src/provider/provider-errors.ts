export type ProviderErrorCode =
  | "authentication_required"
  | "rate_limited"
  | "model_unavailable"
  | "web_search_unsupported"
  | "provider_refusal"
  | "provider_incomplete"
  | "provider_schema_invalid"
  | "provider_failed";

const publicMessages: Record<ProviderErrorCode, string> = {
  authentication_required: "Open Settings and provide a valid OpenAI API key before using the live provider.",
  rate_limited: "The provider is temporarily rate limited. Wait briefly, then try again.",
  model_unavailable: "The selected model is unavailable. Open Settings and choose another supported model.",
  web_search_unsupported: "The selected model does not support grounded web search. Choose a web-search-capable model.",
  provider_refusal: "The provider could not analyze this source safely. Revise the source and try again.",
  provider_incomplete: "The provider stopped before completing the analysis. Try again.",
  provider_schema_invalid: "The provider returned a result the app could not safely use. Try again or choose another model.",
  provider_failed: "The provider could not complete this operation. Try again."
};

export class ProviderGatewayError extends Error {
  readonly publicMessage: string;
  constructor(readonly code: ProviderErrorCode, options?: { cause?: unknown }) {
    super(publicMessages[code], options);
    this.name = "ProviderGatewayError";
    this.publicMessage = publicMessages[code];
  }
}

export class UnknownProviderOutcomeError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("The provider may have received the request, but no final result was confirmed.", options);
    this.name = "UnknownProviderOutcomeError";
  }
}
