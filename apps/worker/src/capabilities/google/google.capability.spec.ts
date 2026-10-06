import { encryptSecret } from "@agentos/db";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SetupError, type Tool, type ToolContext } from "../types";
import { busyBlocks, createCalendarCapability, freeSlots, inZone } from "./calendar.capability";
import { buildMessage, createGmailCapability, messageText } from "./gmail.capability";
import { createGoogleClient } from "./google-client";

const KEY = "k".repeat(40);
type Route = (url: URL, init: RequestInit) => [number, unknown];

/** A fake Google: token endpoint plus whatever API routes a test needs ("METHOD /path"). */
function setup(routes: Record<string, Route>, status: "CONNECTED" | "INVALID" = "CONNECTED") {
  const calls: { method: string; url: URL; body: unknown; auth: string | null }[] = [];
  const updates: unknown[] = [];
  const stored = encryptSecret("refresh-token", KEY); // as the database keeps it: the same value every read
  let refreshes = 0;
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body =
      typeof init.body === "string"
        ? JSON.parse(init.body)
        : init.body instanceof URLSearchParams
          ? Object.fromEntries(init.body)
          : undefined;
    calls.push({ method, url, body, auth: new Headers(init.headers).get("authorization") });
    if (url.pathname === "/token") {
      refreshes += 1;
      const route = routes["POST /token"];
      const [code, json] = route ? route(url, init) : [200, { access_token: `at-${refreshes}`, expires_in: 3600 }];
      return new Response(JSON.stringify(json), { status: code });
    }
    const route = routes[`${method} ${url.pathname}`];
    if (!route) return new Response("{}", { status: 404 });
    const [code, json] = route(url, init);
    return new Response(code === 204 ? null : JSON.stringify(json), { status: code });
  }) as unknown as typeof fetch;
  const prisma = {
    integration: {
      findUnique: async () => ({ id: "i1", status, encryptedToken: stored }),
      update: async (args: unknown) => void updates.push(args),
    },
  } as never;
  const google = createGoogleClient({
    prisma,
    encryptionKey: KEY,
    clientId: "client",
    clientSecret: "secret",
    tokenUrl: "https://oauth.test/token",
    apiUrl: "https://google.test",
    fetchImpl,
  });
  const context: ToolContext = {
    runId: "r",
    taskId: "t",
    workspaceId: "w",
    signal: new AbortController().signal,
    emit: async () => undefined,
    recordUsage: async () => undefined,
  };
  const calendar = createCalendarCapability(google);
  const gmail = createGmailCapability(google);
  const tool = (name: string) =>
    [...calendar.tools, ...gmail.tools].find((t) => t.name === name) as unknown as Tool<Record<string, unknown>>;
  const run = (name: string, args: Record<string, unknown>) =>
    tool(name).execute(tool(name).schema.parse(args) as never, context);
  return { google, calendar, gmail, tool, run, calls, updates, refreshes: () => refreshes };
}

/** The events list reports the calendar's time zone; DoStack reads it from there (calendar.events only). */
const zone: Route = () => [200, { timeZone: "Asia/Kolkata", items: [] }];

describe("Google client", () => {
  it("refreshes an access token once and reuses it", async () => {
    const g = setup({
      "GET /calendar/v3/calendars/primary/events": zone,
    });
    await g.run("list_events", {});
    await g.run("list_events", {});
    expect(g.refreshes()).toBe(1);
    const token = g.calls.find((c) => c.url.pathname === "/token")!;
    expect(token.body).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "refresh-token",
      client_id: "client",
    });
    expect(g.calls.filter((c) => c.url.hostname === "google.test").every((c) => c.auth === "Bearer at-1")).toBe(true);
  });

  it("marks the connection as not working when Google revoked the grant", async () => {
    const g = setup({ "POST /token": () => [400, { error: "invalid_grant" }] });
    await expect(g.run("list_events", {})).rejects.toThrow(/no longer lets DoStack use Google Calendar/);
    expect(g.updates).toEqual([{ where: { id: "i1" }, data: { status: "INVALID" } }]);
  });

  it("blames the server setup, not the connection, for a rejected OAuth client", async () => {
    const g = setup({ "POST /token": () => [401, { error: "invalid_client" }] });
    await expect(g.run("list_events", {})).rejects.toThrow(/sign-in setup was rejected by Google/);
    expect(g.updates).toEqual([]);
  });

  it("says exactly why Google refused, and treats setup problems as setup problems", async () => {
    const refused = (reason: string, status?: string) =>
      setup({
        "GET /calendar/v3/calendars/primary/events": () => [
          403,
          { error: { code: 403, ...(status && { status }), errors: [{ reason }], message: "raw provider text" } },
        ],
      });
    const off = refused("accessNotConfigured", "PERMISSION_DENIED");
    const error = await off.run("list_events", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SetupError);
    expect((error as Error).message).toMatch(/Google Calendar API is turned off in DoStack's Google Cloud project/);
    expect((error as Error).message).not.toContain("raw provider text");

    const scope = await refused("insufficientPermissions")
      .run("list_events", {})
      .catch((e: unknown) => e);
    expect(scope).toBeInstanceOf(SetupError);
    expect((scope as Error).message).toMatch(/without a permission DoStack needs/);

    const busy = await refused("rateLimitExceeded")
      .run("list_events", {})
      .catch((e: unknown) => e);
    expect(busy).not.toBeInstanceOf(SetupError);
    expect((busy as Error).message).toMatch(/limiting how fast/);
  });

  it("explains what's missing instead of calling Google", async () => {
    const g = setup({}, "INVALID");
    expect(await g.calendar.unavailableReason({ workspaceId: "w" })).toMatch(/stopped working/);
  });
});

describe("Google Calendar", () => {
  it("does everything at once, without approvals: people ask for these themselves", () => {
    const effects = Object.fromEntries(setup({}).calendar.tools.map((t) => [t.name, t.effect]));
    expect(effects).toEqual({
      list_events: "read",
      find_free_time: "read",
      create_event: "local",
      invite_to_event: "local",
      reschedule_event: "local",
      cancel_event: "local",
    });
  });

  it("lists events in the calendar's time zone, with ids", async () => {
    const g = setup({
      "GET /calendar/v3/calendars/primary/events": (url, init) => {
        if (url.searchParams.get("maxResults") === "1") return zone(url, init); // the time zone
        expect(url.searchParams.get("singleEvents")).toBe("true");
        return [
          200,
          {
            items: [
              {
                id: "evt12345",
                summary: "Team sync",
                start: { dateTime: "2026-10-07T09:30:00Z" },
                end: { dateTime: "2026-10-07T10:00:00Z" },
                attendees: [{ email: "me@x.test", self: true }, { email: "a@x.test" }],
              },
              { id: "evt67890", summary: "Holiday", start: { date: "2026-10-08" }, end: { date: "2026-10-09" } },
            ],
          },
        ];
      },
    });
    const out = await g.run("list_events", { from: "2026-10-07T00:00", to: "2026-10-09T00:00" });
    expect(out).toContain("Calendar time zone: Asia/Kolkata.");
    expect(out).toContain("• Wed 7 Oct, 15:00–15:30  Team sync · 1 guest (id: evt12345)");
    expect(out).toContain("• Thu 8 Oct (all day)  Holiday (id: evt67890)");
    const list = g.calls.find((c) => c.url.searchParams.get("singleEvents") === "true")!;
    expect(list.url.searchParams.get("timeMin")).toBe("2026-10-06T18:30:00.000Z"); // midnight in Kolkata
  });

  it("adds an event to the person's own calendar without notifying anyone", async () => {
    const g = setup({
      "GET /calendar/v3/calendars/primary/events": zone,
      "POST /calendar/v3/calendars/primary/events": (_url, init) => {
        const body = JSON.parse(String(init.body));
        return [200, { id: "new12345", summary: body.summary, start: body.start, end: body.end }];
      },
    });
    const out = await g.run("create_event", { title: "Dentist", start: "2026-10-07T15:00", end: "2026-10-07T15:30" });
    const post = g.calls.find((c) => c.method === "POST" && c.url.pathname.endsWith("/events"))!;
    expect(post.url.searchParams.get("sendUpdates")).toBe("none");
    expect(post.body).toMatchObject({
      summary: "Dentist",
      start: { dateTime: "2026-10-07T15:00:00+05:30", timeZone: "Asia/Kolkata" },
    });
    expect(out).toContain("Added “Dentist”");
    expect(
      g
        .tool("create_event")
        .describe(
          g
            .tool("create_event")
            .schema.parse({ title: "Dentist", start: "2026-10-07T15:00", end: "2026-10-07T15:30" }) as never,
        ).summary,
    ).toBe("Add “Dentist” to your calendar, 7 Oct 2026, 15:00 – 15:30");
  });

  it("never changes a different event than the one the person approved", async () => {
    const g = setup({
      "GET /calendar/v3/calendars/primary/events": zone,
      "GET /calendar/v3/calendars/primary/events/evt12345": () => [
        200,
        { id: "evt12345", summary: "Board meeting", organizer: { self: true } },
      ],
    });
    await expect(g.run("cancel_event", { eventId: "evt12345", title: "Team sync" })).rejects.toThrow(
      /called “Board meeting”, not “Team sync”/,
    );
    expect(g.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("finds free time within working hours, skipping busy blocks and weekends", () => {
    // Mon 5 Oct 2026, UTC: busy 10:00–11:30; working hours 09:00–13:00.
    const day = (h: number, m = 0) => Date.UTC(2026, 9, 5, h, m);
    const slots = freeSlots(new Date(day(8)), new Date(Date.UTC(2026, 9, 6, 0)), [[day(10), day(11, 30)]], {
      minutes: 30,
      dayStart: 9,
      dayEnd: 13,
      weekends: false,
      zone: "UTC",
    });
    expect(slots).toEqual([
      [day(9), day(10)],
      [day(11, 30), day(13)],
    ]);
    const sunday = freeSlots(new Date(Date.UTC(2026, 9, 4, 0)), new Date(Date.UTC(2026, 9, 5, 0)), [], {
      minutes: 30,
      dayStart: 9,
      dayEnd: 17,
      weekends: false,
      zone: "UTC",
    });
    expect(sunday).toEqual([]);
  });

  it("uses only what the calendar.events permission allows, in every action", async () => {
    const event = {
      id: "evt12345",
      summary: "Team sync",
      organizer: { self: true },
      start: { dateTime: "2026-10-07T09:30:00Z" },
      end: { dateTime: "2026-10-07T10:00:00Z" },
    };
    const g = setup({
      "GET /calendar/v3/calendars/primary/events": () => [200, { timeZone: "Asia/Kolkata", items: [] }],
      "POST /calendar/v3/calendars/primary/events": () => [200, event],
      "GET /calendar/v3/calendars/primary/events/evt12345": () => [200, event],
      "PATCH /calendar/v3/calendars/primary/events/evt12345": () => [200, event],
      "DELETE /calendar/v3/calendars/primary/events/evt12345": () => [204, undefined],
    });
    const slot = { start: "2026-10-07T15:00", end: "2026-10-07T15:30" };
    await g.run("list_events", {});
    await g.run("find_free_time", {});
    await g.run("create_event", { title: "Dentist", ...slot });
    await g.run("invite_to_event", { title: "Sync", attendees: ["a@x.test"], ...slot });
    await g.run("reschedule_event", { eventId: "evt12345", title: "Team sync", ...slot });
    await g.run("cancel_event", { eventId: "evt12345", title: "Team sync" });
    // Events.list/get/insert/patch/delete accept calendar.events; settings and freeBusy don't.
    const google = g.calls.filter((c) => c.url.hostname === "google.test");
    expect(google.length).toBeGreaterThan(6);
    for (const call of google)
      expect(call.url.pathname).toMatch(/^\/calendar\/v3\/calendars\/primary\/events(\/[A-Za-z0-9_-]+)?$/);
  });

  it("counts busy time the way Google does", () => {
    const at = (h: number) => `2026-10-05T${String(h).padStart(2, "0")}:00:00Z`;
    const blocks = busyBlocks([
      { id: "a", start: { dateTime: at(9) }, end: { dateTime: at(10) } },
      { id: "b", start: { dateTime: at(11) }, end: { dateTime: at(12) }, transparency: "transparent" }, // shown as free
      {
        id: "c",
        start: { dateTime: at(13) },
        end: { dateTime: at(14) },
        attendees: [{ email: "me@x.test", self: true, responseStatus: "declined" }],
      },
      { id: "d", start: { date: "2026-10-05" }, end: { date: "2026-10-06" } }, // a birthday
      { id: "e", start: { dateTime: at(15) }, end: { dateTime: at(16) }, status: "cancelled" },
    ]);
    expect(blocks).toEqual([[Date.parse(at(9)), Date.parse(at(10))]]);
  });

  it("reads times without an offset in the calendar's zone", () => {
    expect(inZone("2026-01-15T09:00", "America/New_York")).toBe("2026-01-15T09:00:00-05:00");
    expect(inZone("2026-07-15T09:00", "America/New_York")).toBe("2026-07-15T09:00:00-04:00");
    expect(inZone("2026-07-15T09:00:00Z", "Asia/Kolkata")).toBe("2026-07-15T09:00:00Z");
  });
});

describe("Gmail", () => {
  it("reads and drafts automatically; sending needs approval", () => {
    const effects = Object.fromEntries(setup({}).gmail.tools.map((t) => [t.name, t.effect]));
    expect(effects).toEqual({ search_email: "read", read_email: "read", draft_email: "local", send_email: "outward" });
  });

  it("builds a proper UTF-8 message and refuses header injection", () => {
    const raw = Buffer.from(
      buildMessage({ to: ["a@x.test"], subject: "Café plans", body: "See you at 5 ☕" }),
      "base64url",
    ).toString("utf8");
    expect(raw).toContain("To: a@x.test\r\n");
    expect(raw).toContain(`Subject: =?UTF-8?B?${Buffer.from("Café plans").toString("base64")}?=`);
    const body = raw.split("\r\n\r\n")[1]!;
    expect(Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8")).toBe("See you at 5 ☕");
    const schema = setup({}).tool("send_email").schema;
    expect(schema.safeParse({ to: ["a@x.test"], subject: "Hi\r\nBcc: evil@x.test", body: "x" }).success).toBe(false);
    expect(schema.safeParse({ to: ["not an address"], subject: "Hi", body: "x" }).success).toBe(false);
  });

  it("replies in the same conversation", async () => {
    const g = setup({
      "GET /gmail/v1/users/me/messages/msg123456": () => [
        200,
        {
          id: "msg123456",
          threadId: "thr1",
          payload: {
            headers: [
              { name: "Message-ID", value: "<abc@mail>" },
              { name: "Subject", value: "Plans" },
            ],
          },
        },
      ],
      "POST /gmail/v1/users/me/messages/send": () => [200, { id: "sent1" }],
    });
    const out = await g.run("send_email", {
      to: ["a@x.test"],
      subject: "Re: Plans",
      body: "Yes!",
      replyTo: "msg123456",
    });
    const send = g.calls.find((c) => c.url.pathname.endsWith("/send"))!;
    const body = send.body as { raw: string; threadId: string };
    expect(body.threadId).toBe("thr1");
    expect(Buffer.from(body.raw, "base64url").toString("utf8")).toContain("In-Reply-To: <abc@mail>");
    expect(out).toBe("Sent to a@x.test: “Re: Plans”.");
  });

  it("reads the text of an email, or its HTML as text", () => {
    const b64 = (text: string) => Buffer.from(text).toString("base64url");
    expect(
      messageText({
        mimeType: "multipart/alternative",
        parts: [{ mimeType: "text/html", body: { data: b64("<p>Hi <b>there</b></p>") } }],
      }),
    ).toBe("Hi there");
    expect(
      messageText({
        mimeType: "multipart/alternative",
        parts: [
          { mimeType: "text/plain", body: { data: b64("Plain") } },
          { mimeType: "text/html", body: { data: b64("<p>Html</p>") } },
        ],
      }),
    ).toBe("Plain");
  });
});

describe("tool schemas", () => {
  it("convert to JSON Schema OpenAI accepts (no Unicode property classes)", () => {
    const { calendar, gmail } = setup({});
    for (const tool of [...calendar.tools, ...gmail.tools]) {
      const schema = JSON.stringify(z.toJSONSchema((tool as unknown as Tool<unknown>).schema));
      expect(schema, tool.name).not.toContain("\\\\p{");
    }
  });
});

describe("writing as the person", () => {
  it("refuses drafts with placeholders, so emails always carry the person's real details", () => {
    const gmail = createGmailCapability({} as never);
    const draft = gmail.tools.find((t) => t.name === "draft_email") as unknown as Tool<unknown>;
    const ok = draft.schema.safeParse({
      to: ["recruiter@acme.com"],
      subject: "Full Stack Engineer role",
      body: "Hi Priya,\n\nThanks,\n[Your Name]",
    });
    expect(ok.success).toBe(false);
    expect(ok.error?.issues[0]?.message).toContain("Contains a placeholder like [Your Name]");
  });

  it("can read the resume and follows the writing guide", () => {
    const readResume = { name: "read_resume" } as never;
    const gmail = createGmailCapability({} as never, { readResume });
    expect(gmail.tools[0]).toBe(readResume);
    expect(gmail.instructions).toContain("never guess one (like hiring@company.com)");
    expect(gmail.instructions).toContain("Writing as the person");
  });
});
