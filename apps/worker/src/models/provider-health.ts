import { type ProviderStatus } from "@agentos/contracts";

/**
 * What the providers last said about our keys, reported in the worker's
 * heartbeat so the Integrations page can show "key rejected" instead of
 * merely "configured".
 */
export class ProviderHealth {
  private readonly status: Record<"openai" | "typesafe", ProviderStatus>;

  constructor(configured: { openai: boolean; typesafe: boolean }) {
    this.status = {
      openai: configured.openai ? "unchecked" : "missing",
      typesafe: configured.typesafe ? "unchecked" : "missing",
    };
  }

  record(provider: "openai" | "typesafe", httpStatus: number | "ok"): void {
    if (httpStatus === "ok") this.status[provider] = "ok";
    else if (httpStatus === 401 || httpStatus === 403) this.status[provider] = "rejected";
  }

  get(provider: "openai" | "typesafe"): ProviderStatus {
    return this.status[provider];
  }
}
