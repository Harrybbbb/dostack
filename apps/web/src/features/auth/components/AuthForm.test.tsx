import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { AuthForm } from "./AuthForm";

const replace = vi.fn();
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => search,
}));

function respond(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function fill(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  replace.mockReset();
  search = new URLSearchParams();
});
afterEach(() => vi.unstubAllGlobals());

describe("AuthForm", () => {
  it("validates inline without calling the API", async () => {
    const fetchMock = respond(200, {});
    renderWithProviders(<AuthForm mode="sign-up" />);
    fill(/^email/i, "not-an-email");
    fill(/^password/i, "short");
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    expect(await screen.findByText("Enter your name.")).toBeInTheDocument();
    expect(screen.getByText("Enter a valid email address.")).toBeInTheDocument();
    expect(screen.getByText("Use at least 10 characters.")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("signs in and follows a safe next path", async () => {
    search = new URLSearchParams({ next: "/device?user_code=ABCD1234" });
    const fetchMock = respond(200, { user: { id: "u1", email: "ada@example.com" } });
    renderWithProviders(<AuthForm mode="sign-in" />);
    fill(/^email/i, "ada@example.com");
    fill(/^password/i, "correct-horse-battery");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/device?user_code=ABCD1234"));
    expect(fetchMock.mock.calls[0]![0]).toBe("/v1/auth/sign-in/email");
  });

  it("ignores an off-site next parameter", async () => {
    search = new URLSearchParams({ next: "https://evil.example" });
    respond(200, { user: { id: "u1", email: "ada@example.com" } });
    renderWithProviders(<AuthForm mode="sign-in" />);
    fill(/^email/i, "ada@example.com");
    fill(/^password/i, "correct-horse-battery");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("shows a friendly error and keeps the typed email", async () => {
    respond(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
    renderWithProviders(<AuthForm mode="sign-in" />);
    fill(/^email/i, "ada@example.com");
    fill(/^password/i, "wrong-password");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    expect(await screen.findByText("That email and password don't match an account.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^email/i)).toHaveValue("ada@example.com");
    expect(replace).not.toHaveBeenCalled();
  });

  it("explains rate limiting", async () => {
    respond(429, { code: "TOO_MANY_REQUESTS", message: "Too many requests" });
    renderWithProviders(<AuthForm mode="sign-in" />);
    fill(/^email/i, "ada@example.com");
    fill(/^password/i, "whatever-123");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    expect(await screen.findByText(/too many attempts/i)).toBeInTheDocument();
  });
});
