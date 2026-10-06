import { type Agent, type Workspace } from "@agentos/contracts";

export const workspace: Workspace = {
  id: "5f0c1c2e-6f7b-4f7e-9d61-2b8a5d0f8c11",
  name: "Ada's workspace",
  slug: "adas-workspace",
  role: "OWNER",
  autoApproveScripts: false,
  createdAt: "2026-10-01T12:00:00.000Z",
};

export function agentFixture(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "0b6f5c1e-2f7a-4d55-9c1b-7a1f3e8d2c44",
    workspaceId: workspace.id,
    name: "PR reviewer",
    description: "Reviews new pull requests in my connected GitHub repositories and comments on bugs.",
    status: "ACTIVE",
    version: 2,
    createdBy: { id: "8a6e0804-2bd0-4672-b79d-d97027f9071a", displayName: "Ada Lovelace" },
    canEdit: true,
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-01T13:00:00.000Z",
    archivedAt: null,
    ...overrides,
  };
}
