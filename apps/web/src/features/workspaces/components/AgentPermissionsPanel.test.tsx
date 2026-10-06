import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CurrentWorkspaceProvider } from "@/features/workspaces/current-workspace";
import { renderWithProviders } from "@/test/render";
import { AgentPermissionsPanel } from "./AgentPermissionsPanel";

const base = {
  id: "5f0c1c2e-6f7b-4f7e-9d61-2b8a5d0f8c11",
  name: "Team",
  slug: "team",
  autoApproveScripts: false,
  createdAt: "2026-10-01T12:00:00.000Z",
};

function api(role: "OWNER" | "MEMBER") {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    const workspace = { ...base, role };
    if (url.pathname === "/v1/workspaces") {
      return Response.json({ items: [workspace], nextCursor: null });
    }
    if (init?.method === "PATCH") {
      return Response.json({ ...workspace, ...JSON.parse(init.body as string) });
    }
    throw new Error(`Unexpected ${init?.method ?? "GET"} ${input}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
afterEach(() => vi.unstubAllGlobals());

describe("AgentPermissionsPanel", () => {
  it("lets the owner allow Mac scripts without asking", async () => {
    const fetchMock = api("OWNER");
    renderWithProviders(
      <CurrentWorkspaceProvider>
        <AgentPermissionsPanel />
      </CurrentWorkspaceProvider>,
    );
    const toggle = await screen.findByLabelText("Run Mac scripts without asking");
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH")!;
    expect(JSON.parse(patch[1]!.body as string)).toEqual({ autoApproveScripts: true });
    expect(screen.getByText("Always asks you first")).toBeInTheDocument();
  });

  it("is read-only for everyone else", async () => {
    api("MEMBER");
    renderWithProviders(
      <CurrentWorkspaceProvider>
        <AgentPermissionsPanel />
      </CurrentWorkspaceProvider>,
    );
    expect(await screen.findByLabelText("Run Mac scripts without asking")).toBeDisabled();
    expect(screen.getByText(/Only the workspace owner can change this/)).toBeInTheDocument();
  });
});
