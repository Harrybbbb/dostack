import { type Approval, type RunEvent } from "@agentos/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResumePanel } from "@/features/account/components/ResumePanel";
import { ApprovalCard } from "@/features/approvals/components/ApprovalCard";
import { describeEvent } from "@/features/runs/components/RunActivity";
import { CurrentWorkspaceProvider } from "@/features/workspaces/current-workspace";
import { renderWithProviders } from "@/test/render";
import { GitHubIntegrationPage } from "./integrations/GitHubIntegrationPage";
import { GoogleIntegrationPage } from "./integrations/GoogleIntegrationPage";
import { IntegrationsPage } from "./IntegrationsPage";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/integrations",
  useSearchParams: () => new URLSearchParams(),
}));

const workspace = {
  id: "5f0c1c2e-6f7b-4f7e-9d61-2b8a5d0f8c11",
  name: "Team",
  slug: "team",
  role: "OWNER",
  autoApproveScripts: false,
  createdAt: "2026-10-01T12:00:00.000Z",
};

type Route = (url: URL, init?: RequestInit) => [number, unknown] | undefined;
function api(route: Route) {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    const result =
      url.pathname === "/v1/workspaces"
        ? ([200, { items: [workspace], nextCursor: null }] as [number, unknown])
        : route(url, init);
    if (!result) throw new Error(`Unexpected ${init?.method ?? "GET"} ${input}`);
    return new Response(result[1] === undefined ? null : JSON.stringify(result[1]), {
      status: result[0],
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
afterEach(() => vi.unstubAllGlobals());

const connected = {
  provider: "GITHUB",
  status: "CONNECTED",
  accountLogin: "octocat",
  tokenHint: "…7890",
  connectedBy: null,
  lastCheckedAt: null,
  createdAt: workspace.createdAt,
};

describe("IntegrationsPage", () => {
  it("links GitHub with its connection state, and nothing about our own infrastructure", async () => {
    api((url) => (url.pathname.endsWith("/integrations") ? [200, { items: [connected] }] : undefined));
    renderWithProviders(
      <CurrentWorkspaceProvider>
        <IntegrationsPage />
      </CurrentWorkspaceProvider>,
    );
    const card = await screen.findByRole("link", { name: /GitHub/ });
    expect(card).toHaveAttribute("href", "/integrations/github");
    expect(within(card).getByText("Connected")).toBeInTheDocument();
    expect(within(card).getByText("as octocat")).toBeInTheDocument();
    expect(screen.queryByText(/OpenAI|runner|worker/i)).not.toBeInTheDocument();
  });

  it("groups planned services into hubs as coming soon, without links", async () => {
    api((url) => (url.pathname.endsWith("/integrations") ? [200, { items: [] }] : undefined));
    renderWithProviders(
      <CurrentWorkspaceProvider>
        <IntegrationsPage />
      </CurrentWorkspaceProvider>,
    );
    const developer = await screen.findByRole("region", { name: "Developer hub" });
    const utility = screen.getByRole("region", { name: "Utility hub" });
    for (const name of ["Linear", "Notion", "Sentry", "Supabase", "Cloudflare", "GitLab"]) {
      expect(within(developer).getByText(name)).toBeInTheDocument();
    }
    for (const name of ["Google Calendar", "Gmail", "Microsoft Outlook"]) {
      expect(within(utility).getByText(name)).toBeInTheDocument();
    }
    expect(screen.getAllByText("Coming soon")).toHaveLength(7);
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/integrations/github",
      "/integrations/google-calendar",
      "/integrations/gmail",
    ]);
  });
});

describe("GitHubIntegrationPage", () => {
  it("guides setup, validates the token before sending it, and never shows it back", async () => {
    const fetchMock = api((url, init) => {
      if (url.pathname.endsWith("/integrations") && init?.method === "GET") return [200, { items: [] }];
      if (url.pathname.endsWith("/integrations/github") && init?.method === "PUT") return [200, connected];
      return undefined;
    });
    renderWithProviders(
      <CurrentWorkspaceProvider>
        <GitHubIntegrationPage />
      </CurrentWorkspaceProvider>,
    );
    expect(await screen.findByText("Create a fine-grained token on GitHub")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open GitHub/ })).toHaveAttribute(
      "href",
      expect.stringContaining("github.com/settings/personal-access-tokens/new"),
    );
    const input = screen.getByLabelText("GitHub token");
    fireEvent.change(input, { target: { value: "not-a-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect GitHub" }));
    expect(await screen.findByText(/doesn't look like a GitHub token|starting with github_pat_/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);

    fireEvent.change(input, { target: { value: "github_pat_goodtoken1234567890" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect GitHub" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
  });

  it("tells members who can't manage it to ask an owner or admin", async () => {
    const memberWorkspace = { ...workspace, role: "MEMBER" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "http://localhost");
        const body = url.pathname === "/v1/workspaces" ? { items: [memberWorkspace], nextCursor: null } : { items: [] };
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    renderWithProviders(
      <CurrentWorkspaceProvider>
        <GitHubIntegrationPage />
      </CurrentWorkspaceProvider>,
    );
    expect(await screen.findByText(/Only workspace owners and admins can connect GitHub/)).toBeInTheDocument();
    expect(screen.queryByLabelText("GitHub token")).not.toBeInTheDocument();
  });
});

describe("ApprovalCard", () => {
  const approval: Approval = {
    id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    workspaceId: workspace.id,
    runId: "7d3b2a10-4c1e-4f5a-9b2d-1e2f3a4b5c6d",
    taskId: null,
    agentName: "PR reviewer",
    runObjective: "Review PR 7",
    summary: "Request changes on acme/api#7",
    details: { Comment: "Please handle the error.", Repository: "acme/api", "Pull request": 7 },
    kind: "action",
    status: "PENDING",
    requestedAt: "2026-10-01T12:00:00.000Z",
    resolvedAt: null,
    resolvedBy: null,
    note: null,
  };

  it("shows what will happen in plain language, identifying fields first, and sends the decision with a note", async () => {
    const fetchMock = api((url, init) =>
      url.pathname.endsWith("/reject") && init?.method === "POST"
        ? [200, { ...approval, status: "REJECTED", note: "not yet" }]
        : undefined,
    );
    renderWithProviders(<ApprovalCard approval={approval} />);
    const labels = screen.getAllByText(/^(Repository|Pull request|Comment)$/).map((el) => el.textContent);
    expect(labels).toEqual(["Repository", "Pull request", "Comment"]);
    expect(screen.getByText(/PR reviewer · requested/)).toBeInTheDocument();
    expect(screen.getByText("Please handle the error.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Note for the agent"), { target: { value: "not yet" } });
    // With a note, rejecting reads as asking for changes, and approving says the note goes along.
    expect(screen.getByRole("button", { name: /Approve with note/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Ask for changes/ }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0]![0])).toContain("/reject");
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({ note: "not yet" });
  });
});

describe("resume requests (ADR 0014)", () => {
  const request: Approval = {
    id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6e",
    workspaceId: workspace.id,
    runId: "7d3b2a10-4c1e-4f5a-9b2d-1e2f3a4b5c6d",
    taskId: null,
    agentName: "Job applier",
    runObjective: "Apply to the Acme job",
    summary: "Upload your resume so the agent can fill in applications",
    details: { Resume: "A PDF, Word (.docx) or text file, up to 5 MB." },
    kind: "resume",
    status: "PENDING",
    requestedAt: "2026-10-01T12:00:00.000Z",
    resolvedAt: null,
    resolvedBy: null,
    note: null,
  };
  const stored = {
    fileName: "ada.pdf",
    contentType: "application/pdf",
    size: 2048,
    preview: "Ada Lovelace\nada@example.com",
    resumedRuns: 1,
    updatedAt: "2026-10-01T12:00:00.000Z",
  };

  it("asks for an upload instead of an approval, and uploading is the answer", async () => {
    const fetchMock = api((url, init) =>
      url.pathname === "/v1/me/resume" && init?.method === "PUT" ? [200, stored] : undefined,
    );
    const { container } = renderWithProviders(<ApprovalCard approval={request} />);
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload resume/ })).toBeInTheDocument();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["%PDF-1.4"], "ada.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("/v1/me/resume");
    expect(JSON.parse(init!.body as string)).toEqual({
      fileName: "ada.pdf",
      contentType: "application/pdf",
      data: btoa("%PDF-1.4"),
    });
  });

  it("refuses files that can't be a resume before uploading", async () => {
    const fetchMock = api(() => undefined);
    const { container } = renderWithProviders(<ApprovalCard approval={request} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["png"], "me.png", { type: "image/png" })] } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the stored resume in settings, or how to add one", async () => {
    api((url) => (url.pathname === "/v1/me/resume" ? [200, { resume: null }] : undefined));
    const { unmount } = renderWithProviders(<ResumePanel />);
    expect(await screen.findByText("No resume yet")).toBeInTheDocument();
    unmount();
    api((url) =>
      url.pathname === "/v1/me/resume" ? [200, { resume: { ...stored, resumedRuns: undefined } }] : undefined,
    );
    renderWithProviders(<ResumePanel />);
    expect(await screen.findByText("ada.pdf")).toBeInTheDocument();
    expect(screen.getByText(/PDF · 2 KB · updated/)).toBeInTheDocument();
    expect(screen.getByText(/Ada Lovelace/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Replace/ })).toBeInTheDocument();
  });
});

describe("describeEvent", () => {
  const event = (type: string, payload: Record<string, unknown>): RunEvent => ({
    sequence: 1,
    type,
    taskId: null,
    payload,
    createdAt: "2026-10-01T12:00:00.000Z",
  });

  it.each([
    [event("action.started", { text: "Open youtube.com" }), "Open youtube.com"],
    [event("action.finished", { text: "Open youtube.com", ok: false }), "Couldn't finish: Open youtube.com"],
    [
      event("approval.requested", { summary: "Create the note “Lunch”" }),
      "Needs your approval: Create the note “Lunch”",
    ],
    [event("approval.resolved", { status: "REJECTED" }), "Rejected"],
    [event("run.status", { to: "WAITING_FOR_APPROVAL" }), "Waiting for your approval"],
  ])("describes %o", (input, text) => {
    expect(describeEvent(input)?.text).toBe(text);
  });

  it("leaves out bookkeeping and anything it doesn't recognise", () => {
    for (const e of [
      event("action.finished", { text: "Open youtube.com", ok: true }),
      event("run.status", { to: "RUNNING" }),
      event("task.status", { key: "t1", to: "RUNNING" }),
      event("plan.created", { tasks: [{ key: "t1", title: "One" }] }),
      event("run.routed", { capability: "DESKTOP" }),
      event("something.new", {}),
    ]) {
      expect(describeEvent(e)).toBeNull();
    }
  });
});

describe("GoogleIntegrationPage", () => {
  it("sends the owner to Google's consent page to connect", async () => {
    const fetchMock = api((url, init) => {
      if (url.pathname.endsWith("/integrations") && (init?.method ?? "GET") === "GET") return [200, { items: [] }];
      if (url.pathname.endsWith("/integrations/gmail/authorize") && init?.method === "POST") {
        return [200, { url: "https://accounts.google.com/o/oauth2/v2/auth?state=abc" }];
      }
      return undefined;
    });
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign, search: "", pathname: "/integrations/gmail" });
    renderWithProviders(
      <CurrentWorkspaceProvider>
        <GoogleIntegrationPage service="gmail" />
      </CurrentWorkspaceProvider>,
    );
    expect(await screen.findByText(/Create drafts and send email/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=abc"));
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/integrations/gmail/authorize"))).toBe(true);
  });

  it("shows which Google account agents act as, and never the stored grant", async () => {
    api((url) =>
      url.pathname.endsWith("/integrations")
        ? [
            200,
            {
              items: [
                { ...connected, provider: "GOOGLE_CALENDAR", accountLogin: "harsh@example.com", tokenHint: "…3456" },
              ],
            },
          ]
        : undefined,
    );
    renderWithProviders(
      <CurrentWorkspaceProvider>
        <GoogleIntegrationPage service="google-calendar" />
      </CurrentWorkspaceProvider>,
    );
    expect(await screen.findByText("Acting as harsh@example.com")).toBeInTheDocument();
    expect(screen.getByText("Schedule, reschedule or cancel meetings")).toBeInTheDocument();
    expect(screen.queryByText(/3456/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });
});
