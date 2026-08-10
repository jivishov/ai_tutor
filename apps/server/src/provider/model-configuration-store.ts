import {
  effectiveModelConfigurationSchema,
  type EffectiveModelConfiguration,
  type ProviderMode,
  type UpdateModelConfiguration
} from "@atlas/contracts";
import {
  catalogRevision,
  defaultRuntimeConfiguration,
  supportsConfiguration
} from "@atlas/model-catalog";

export class ModelConfigurationError extends Error {
  readonly code = "unsupported_model_configuration" as const;
  constructor() {
    super("This model, effort, or mode is not available. Open Settings and choose a supported configuration.");
    this.name = "ModelConfigurationError";
  }
}

export class ProcessModelConfigurationStore {
  private configuration: EffectiveModelConfiguration;

  constructor(initialProvider: ProviderMode = defaultRuntimeConfiguration.provider) {
    this.configuration = effectiveModelConfigurationSchema.parse({ ...defaultRuntimeConfiguration, provider: initialProvider });
  }

  get(): EffectiveModelConfiguration { return { ...this.configuration }; }

  set(input: UpdateModelConfiguration): EffectiveModelConfiguration {
    if (!supportsConfiguration(input.model, input.effort, input.mode)) throw new ModelConfigurationError();
    this.configuration = effectiveModelConfigurationSchema.parse({ ...input, catalogRevision });
    return this.get();
  }

  setProvider(provider: ProviderMode): EffectiveModelConfiguration {
    const { model, effort, mode } = this.configuration;
    return this.set({ provider, model, effort, mode });
  }
}
