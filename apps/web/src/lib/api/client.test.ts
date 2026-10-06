import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiGet, apiRequest, ApiRequestError } from "./client";

const schema = z.object({ ok: z.boolean() });

function mockFetch(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

afterEach(() => vi.unstubAllGlobals());

describe("apiRequest", () => {
  it("returns schema-validated data from a same-origin path", async () => {
    const fetchMock = mockFetch(async () => json({ ok: true }));
    await expect(apiGet("/v1/x", schema)).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]![0]).toBe("/v1/x");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ credentials: "same-origin" });
  });

  it("sends JSON bodies", async () => {
    const fetchMock = mockFetch(async () => json({ ok: true }, 201));
    await apiRequest("/v1/x", { method: "POST", body: { a: 1 }, schema });
    const init = fetchMock.mock.calls[0]![1]!;
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"a":1}');
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });

  it("returns undefined for no-content responses", async () => {
    mockFetch(async () => new Response(null, { status: 204 }));
    await expect(apiRequest("/v1/x", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("maps the API error envelope, including validation details", async () => {
    mockFetch(async () =>
      json({ error: { code: "VALIDATION_FAILED", message: "Bad", requestId: "r1", details: [{ path: "name" }] } }, 422),
    );
    await expect(apiGet("/v1/x", schema)).rejects.toMatchObject({
      status: 422,
      code: "VALIDATION_FAILED",
      requestId: "r1",
      details: [{ path: "name" }],
    });
  });

  it("maps Better Auth and OAuth error shapes", async () => {
    mockFetch(async () => json({ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }, 401));
    await expect(apiGet("/v1/x", schema)).rejects.toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD", status: 401 });
    mockFetch(async () => json({ error: "expired_token", error_description: "Code expired" }, 400));
    await expect(apiGet("/v1/x", schema)).rejects.toMatchObject({ code: "expired_token", message: "Code expired" });
  });

  it("reports network failures with a null status", async () => {
    mockFetch(async () => {
      throw new TypeError("fetch failed");
    });
    const error = await apiGet("/v1/x", schema).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ status: null, code: "NETWORK_ERROR" });
  });

  it("treats an unexpected response shape as an error", async () => {
    mockFetch(async () => json({ ok: "yes" }));
    await expect(apiGet("/v1/x", schema)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("parses accepted non-2xx statuses as data", async () => {
    mockFetch(async () => json({ ok: false }, 503));
    await expect(apiGet("/v1/x", schema, { acceptStatuses: [503] })).resolves.toEqual({ ok: false });
  });
});
