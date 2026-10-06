import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CurrentWorkspaceProvider } from "@/features/workspaces/current-workspace";
import { renderWithProviders } from "@/test/render";
import { agentFixture, workspace } from "../test-fixtures";
import { AgentDetail } from "./AgentDetail";
import { AgentsLibrary } from "./AgentsLibrary";
import { AgentEditor } from "./editor/AgentEditor";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => "/agents",
  useSearchParams: () => new URLSearchParams(),
}));

type Route = (url: URL, init?: RequestInit) => [number, unknown] | undefined;

function api(route: Route) {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    const result =
      url.pathname === "/v1/workspaces"
        ? ([200, { items: [workspace], nextCursor: null }] as [number, unknown])
        : route(url, init);
    if (!result) throw new Error(`Unexpected request ${init?.method ?? "GET"} ${input}`);
    const [status, body] = result;
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const page = (items: unknown[]) => ({ items, nextCursor: null });
const agentsPath = `/v1/workspaces/${workspace.id}/agents`;

beforeEach(() => window.localStorage?.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  push.mockReset();
});

function withWorkspace(ui: React.ReactElement) {
  return renderWithProviders(<CurrentWorkspaceProvider>{ui}</CurrentWorkspaceProvider>);
}

describe("AgentsLibrary", () => {
  it("invites the user to define an agent when there are none", async () => {
    api(() => [200, page([])]);
    withWorkspace(<AgentsLibrary />);
    expect(await screen.findByText("Define your first agent")).toBeInTheDocument();
  });

  it("lists agents with their description", async () => {
    api(() => [200, page([agentFixture()])]);
    withWorkspace(<AgentsLibrary />);
    const link = await screen.findByRole("link", { name: "PR reviewer" });
    const card = link.closest("li")!;
    expect(card).toHaveTextContent("Reviews new pull requests");
    expect(card).toHaveTextContent("By Ada Lovelace");
    expect(card).toHaveTextContent("v2");
    expect(link).toHaveAttribute("href", `/agents/${agentFixture().id}`);
  });

  it("searches by name and explains when nothing matches", async () => {
    const fetchMock = api((url) => [200, page(url.searchParams.get("q") ? [] : [agentFixture()])]);
    withWorkspace(<AgentsLibrary />);
    await screen.findByRole("link", { name: "PR reviewer" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search agents by name" }), { target: { value: "zzz" } });
    expect(await screen.findByText("No agents match “zzz”")).toBeInTheDocument();
    const searched = fetchMock.mock.calls
      .map(([input]) => new URL(input, "http://x"))
      .find((u) => u.searchParams.get("q"));
    expect(searched?.searchParams.get("q")).toBe("zzz");
    expect(searched?.searchParams.get("status")).toBe("ACTIVE");
  });

  it("shows an error with a retry when the list fails", async () => {
    api(() => [500, { error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." } }]);
    withWorkspace(<AgentsLibrary />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load agents");
    expect(within(alert).getByRole("button", { name: /try again/i })).toBeInTheDocument();
  });
});

describe("AgentEditor", () => {
  it("asks only for a name and a description", () => {
    api(() => undefined);
    renderWithProviders(<AgentEditor workspaceId={workspace.id} />);
    expect(screen.getAllByRole("textbox")).toHaveLength(2);
    expect(screen.getByLabelText(/^Name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/What does this agent do/)).toBeInTheDocument();
  });

  it("shows field errors instead of submitting an empty form", async () => {
    const fetchMock = api(() => undefined);
    renderWithProviders(<AgentEditor workspaceId={workspace.id} />);
    fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
    expect(await screen.findByText("Name is required.")).toBeInTheDocument();
    expect(screen.getByText("Describe what this agent does.")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates the agent and opens it", async () => {
    const created = agentFixture({ id: "1d9a4f0e-0c3e-4b4f-8a9e-1f2a3b4c5d6e", version: 1 });
    const fetchMock = api((url, init) =>
      url.pathname === agentsPath && init?.method === "POST" ? [201, created] : undefined,
    );
    renderWithProviders(<AgentEditor workspaceId={workspace.id} />);
    fireEvent.click(screen.getByRole("button", { name: "Desktop agent" }));
    expect(screen.getByLabelText(/^Name/)).toHaveValue("Desktop agent");
    fireEvent.click(screen.getByRole("button", { name: "Create agent" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith(`/agents/${created.id}`));
    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(body).toEqual({ name: "Desktop agent", description: expect.stringContaining("Opens Notes") });
  });

  it("keeps what was typed and highlights the field when the API rejects it", async () => {
    api(() => [
      422,
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "The request is invalid.",
          details: [{ path: "description", message: "Use at most 2,000 characters." }],
        },
      },
    ]);
    renderWithProviders(<AgentEditor workspaceId={workspace.id} />);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "PR reviewer" } });
    fireEvent.change(screen.getByLabelText(/What does this agent do/), { target: { value: "Reviews PRs." } });
    fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
    expect(await screen.findByText("Use at most 2,000 characters.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name/)).toHaveValue("PR reviewer");
    expect(push).not.toHaveBeenCalled();
  });

  it("saves edits with the version it started from", async () => {
    const agent = agentFixture();
    const fetchMock = api((url, init) =>
      url.pathname === `${agentsPath}/${agent.id}` && init?.method === "PATCH"
        ? [200, { ...agent, description: "Updated.", version: 3 }]
        : undefined,
    );
    renderWithProviders(<AgentEditor workspaceId={workspace.id} agent={agent} />);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/What does this agent do/), { target: { value: "Updated." } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/agents/${agent.id}`));
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({
      name: agent.name,
      description: "Updated.",
      expectedVersion: 2,
    });
  });
});

describe("AgentDetail", () => {
  it("shows the description and its version history", async () => {
    const agent = agentFixture();
    api((url) => {
      if (url.pathname === `${agentsPath}/${agent.id}`) return [200, agent];
      if (url.pathname === `/v1/workspaces/${workspace.id}/runs`) return [200, page([])];
      if (url.pathname === `${agentsPath}/${agent.id}/versions`) {
        return [
          200,
          page([
            { version: 2, description: agent.description, createdBy: agent.createdBy, createdAt: agent.updatedAt },
            { version: 1, description: "Reviews PRs.", createdBy: agent.createdBy, createdAt: agent.createdAt },
          ]),
        ];
      }
      return undefined;
    });
    withWorkspace(<AgentDetail agentId={agent.id} />);
    expect(await screen.findByRole("heading", { name: "PR reviewer" })).toBeInTheDocument();
    expect(screen.getAllByText(agent.description).length).toBeGreaterThan(0);
    const history = await screen.findByRole("list", { name: "Versions" });
    expect(within(history).getByText("Reviews PRs.")).toBeInTheDocument();
    expect(within(history).getByText("Current")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Edit/ })).toHaveAttribute("href", `/agents/${agent.id}/edit`);
    expect(screen.getByRole("button", { name: "Run" })).toBeInTheDocument();
    expect(await screen.findByText(/No runs yet/)).toBeInTheDocument();
  });
});
