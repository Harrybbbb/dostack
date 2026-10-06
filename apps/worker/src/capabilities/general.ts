import { type CapabilityDefinition } from "./types";

/** Model-only answers: explanations, plans, drafts. No tools. */
export const generalCapability: CapabilityDefinition = {
  id: "GENERAL",
  instructions:
    "Answer the task directly and completely using your own knowledge. You have no tools, so don't claim to have taken actions.",
  tools: [],
  unavailableReason: async () => null,
};
