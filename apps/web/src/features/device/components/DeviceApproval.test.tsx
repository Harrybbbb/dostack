import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { DeviceApproval } from "./DeviceApproval";

let search = new URLSearchParams();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  useSearchParams: () => search,
}));

type Route = (url: string, init?: RequestInit) => [number, unknown];

function api(route: Route) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const [status, body] = route(url, init);
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const me = {
  id: "8a6e0804-2bd0-4672-b79d-d97027f9071a",
  email: "ada@example.com",
  displayName: "Ada",
  createdAt: "2026-10-01T12:00:00.000Z",
};

afterEach(() => {
  vi.unstubAllGlobals();
  replace.mockReset();
});

describe("DeviceApproval", () => {
  it("asks for a code when none is in the URL and normalises it", () => {
    search = new URLSearchParams();
    api(() => [200, me]);
    renderWithProviders(<DeviceApproval />);
    fireEvent.change(screen.getByLabelText(/code from your terminal/i), { target: { value: "abcd-1234" } });
    fireEvent.click(screen.getByRole("button", { name: /continue/i }));
    expect(replace).toHaveBeenCalledWith("/device?user_code=ABCD1234");
  });

  it("shows the code and account, then approves", async () => {
    search = new URLSearchParams({ user_code: "abcd1234" });
    const fetchMock = api((url) => {
      if (url === "/v1/me") return [200, me];
      if (url.startsWith("/v1/auth/device?")) return [200, { user_code: "ABCD1234", status: "pending" }];
      if (url === "/v1/auth/device/approve") return [200, { success: true }];
      return [404, undefined];
    });
    renderWithProviders(<DeviceApproval />);
    expect(await screen.findByText("ABCD1234")).toBeInTheDocument();
    expect(await screen.findByText("ada@example.com")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /approve/i }));
    expect(await screen.findByText("CLI signed in")).toBeInTheDocument();
    const approve = fetchMock.mock.calls.find(([url]) => url === "/v1/auth/device/approve");
    expect(JSON.parse(String(approve![1]!.body))).toEqual({ userCode: "ABCD1234" });
  });

  it("explains an expired code and lets the user enter another", async () => {
    search = new URLSearchParams({ user_code: "OLDCODE1" });
    api((url) => (url === "/v1/me" ? [200, me] : [400, { error: "expired_token", error_description: "expired" }]));
    renderWithProviders(<DeviceApproval />);
    expect(await screen.findByText(/has expired/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/code from your terminal/i)).toBeInTheDocument();
  });

  it("shows the outcome when the request was already handled", async () => {
    search = new URLSearchParams({ user_code: "ABCD1234" });
    api((url) => (url === "/v1/me" ? [200, me] : [200, { user_code: "ABCD1234", status: "denied" }]));
    renderWithProviders(<DeviceApproval />);
    expect(await screen.findByText("Login request denied")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
  });
});
