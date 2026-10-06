import { type Capability } from "@agentos/contracts";
import { desktopCapability } from "./desktop/desktop.capability";
import { generalCapability } from "./general";
import { type CapabilityDefinition } from "./types";

/** Built-in capabilities. GitHub and Claude Code register here as they ship. */
export class CapabilityRegistry {
  private readonly byId = new Map<Capability, CapabilityDefinition>();

  constructor(definitions: CapabilityDefinition[] = [generalCapability, desktopCapability]) {
    // Callers add optional capabilities (Claude Code, GitHub) with their dependencies.
    for (const definition of definitions) this.byId.set(definition.id, definition);
  }

  get(id: Capability): CapabilityDefinition | undefined {
    return this.byId.get(id);
  }

  all(): CapabilityDefinition[] {
    return [...this.byId.values()];
  }
}
