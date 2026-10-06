import { describe, expect, it, vi } from "vitest";
import { type Board, boardFromUrl, findBoard, formatListing, guessTokens, parseBoard } from "./openings";

describe("boardFromUrl", () => {
  it.each([
    ["https://jobs.lever.co/termgrid/11b495d2-f195/apply", { ats: "lever", token: "termgrid" }],
    ["https://jobs.eu.lever.co/acme", { ats: "lever-eu", token: "acme" }],
    ["https://boards.greenhouse.io/gatherai/jobs/123", { ats: "greenhouse", token: "gatherai" }],
    ["https://job-boards.greenhouse.io/learneo/jobs/7583620", { ats: "greenhouse", token: "learneo" }],
    ["https://boards.greenhouse.io/embed/job_board?for=skyflow", { ats: "greenhouse", token: "skyflow" }],
    ["https://jobs.ashbyhq.com/emergence/db73e66d", { ats: "ashby", token: "emergence" }],
    ["https://apply.workable.com/quantumloopai/j/BF074AEBA2/", { ats: "workable", token: "quantumloopai" }],
    [
      "https://jobs.smartrecruiters.com/Nagarro1/743999908312543-engineer",
      { ats: "smartrecruiters", token: "Nagarro1" },
    ],
    ["https://apply.workable.com/j/BF074AEBA2", null], // a posting link without the company's account
    ["https://www.skyflow.com/careers", null],
    ["not a url", null],
  ])("%s", (url, board) => {
    expect(boardFromUrl(url)).toEqual(board);
  });
});

describe("guessTokens", () => {
  it("tries the names companies use for their boards", () => {
    expect(guessTokens("Emergence Software")).toEqual(["emergencesoftware", "emergence-software", "emergence"]);
    expect(guessTokens("Skyflow, Inc.")).toEqual(["skyflow"]);
    expect(guessTokens("Gather AI")).toEqual(["gatherai", "gather-ai", "gather"]);
  });
});

describe("parseBoard", () => {
  it("reads each job board's own format", () => {
    const lever = parseBoard({ ats: "lever", token: "gohighlevel" }, [
      {
        text: "Full Stack Engineer",
        hostedUrl: "https://jobs.lever.co/gohighlevel/1",
        createdAt: Date.parse("2026-09-30T00:00:00Z"),
        workplaceType: "remote",
        categories: { location: "India", team: "Engineering" },
      },
    ]);
    expect(lever?.openings).toEqual([
      {
        title: "Full Stack Engineer",
        location: "India (remote)",
        remote: true,
        postedAt: "2026-09-30T00:00:00.000Z",
        url: "https://jobs.lever.co/gohighlevel/1",
        team: "Engineering",
      },
    ]);
    const greenhouse = parseBoard(
      { ats: "greenhouse", token: "gatherai" },
      {
        jobs: [
          {
            title: "SDE II",
            absolute_url: "https://job-boards.greenhouse.io/gatherai/jobs/1",
            location: { name: "Remote (India)" },
            first_published: "2026-09-01T10:00:00-04:00",
            company_name: "Gather AI",
          },
        ],
      },
    );
    expect(greenhouse).toMatchObject({ company: "Gather AI", openings: [{ title: "SDE II", remote: true }] });
    const ashby = parseBoard(
      { ats: "ashby", token: "emergence" },
      {
        jobs: [
          {
            title: "Director",
            location: "US",
            workplaceType: "OnSite",
            isRemote: false,
            isListed: true,
            publishedAt: "2026-08-11T14:10:24.380+00:00",
            jobUrl: "https://jobs.ashbyhq.com/emergence/1",
          },
          { title: "Hidden", isListed: false, jobUrl: "https://jobs.ashbyhq.com/emergence/2" },
        ],
      },
    );
    expect(ashby?.openings.map((o) => [o.title, o.remote])).toEqual([["Director", false]]);
    const workable = parseBoard(
      { ats: "workable", token: "q" },
      {
        name: "QuantumLoopAI",
        jobs: [
          { title: "Engineer", url: "https://apply.workable.com/j/X", telecommuting: true, published_on: "2026-03-31" },
        ],
      },
    );
    expect(workable).toMatchObject({
      company: "QuantumLoopAI",
      openings: [{ remote: true, postedAt: "2026-03-31T00:00:00.000Z" }],
    });
    const smart = parseBoard(
      { ats: "smartrecruiters", token: "Nagarro1" },
      {
        content: [
          {
            id: "7440",
            name: "Engineer, NodeJS",
            company: { name: "Nagarro" },
            releasedDate: "2026-10-02T15:02:16.600Z",
            location: { remote: true, fullLocation: "Remote, India" },
          },
        ],
      },
    );
    expect(smart).toMatchObject({
      company: "Nagarro",
      openings: [{ url: "https://jobs.smartrecruiters.com/Nagarro1/7440", remote: true }],
    });
    // SmartRecruiters answers unknown companies with an empty list: no board.
    expect(parseBoard({ ats: "smartrecruiters", token: "nope" }, { content: [] })).toBeNull();
  });
});

const response = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("findBoard", () => {
  it("reads the board a link points at, and only the job boards' own API hosts", async () => {
    const fetch = vi.fn(async (url: string) =>
      url === "https://api.lever.co/v0/postings/termgrid?mode=json"
        ? response(200, [{ text: "Backend Developer", hostedUrl: "https://jobs.lever.co/termgrid/1", createdAt: 0 }])
        : response(404, {}),
    );
    const listing = await findBoard(
      { company: "Termgrid", board: "https://jobs.lever.co/termgrid/11b495d2/apply" },
      fetch,
      new AbortController().signal,
    );
    expect(listing).toMatchObject({ guessed: false, openings: [{ title: "Backend Developer" }] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("finds a board from the company's name, preferring one that names the company", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith("https://boards-api.greenhouse.io/v1/boards/gatherai/")) {
        return response(200, {
          jobs: [
            {
              title: "SDE II",
              absolute_url: "https://job-boards.greenhouse.io/gatherai/jobs/1",
              company_name: "Gather AI",
            },
          ],
        });
      }
      if (url.startsWith("https://api.ashbyhq.com/posting-api/job-board/gather")) {
        return response(200, { jobs: [{ title: "Chef", jobUrl: "https://jobs.ashbyhq.com/gather/1" }] });
      }
      return response(404, {});
    });
    const listing = await findBoard({ company: "Gather AI" }, fetch, new AbortController().signal);
    expect(listing).toMatchObject({ guessed: true, company: "Gather AI", board: { ats: "greenhouse" } });
    expect(
      fetch.mock.calls.every(([url]) =>
        /^https:\/\/(boards-api\.greenhouse\.io|api\.lever\.co|api\.ashbyhq\.com|apply\.workable\.com|api\.smartrecruiters\.com)\//.test(
          url,
        ),
      ),
    ).toBe(true);
    expect(
      await findBoard({ company: "Nobody" }, async () => response(404, {}), new AbortController().signal),
    ).toBeNull();
  });
});

describe("formatListing", () => {
  const board: Board = { ats: "lever", token: "acme" };
  const listing = {
    board,
    company: null,
    guessed: true,
    openings: [
      {
        title: "Office Manager",
        location: "Pune",
        remote: false,
        postedAt: "2026-10-01T00:00:00Z",
        url: "https://jobs.lever.co/acme/1",
        team: "",
      },
      {
        title: "Full Stack Engineer",
        location: "India",
        remote: true,
        postedAt: "2026-07-01T00:00:00Z",
        url: "https://jobs.lever.co/acme/2",
        team: "Eng",
      },
      {
        title: "Senior Full Stack Engineer",
        location: "Remote, India",
        remote: true,
        postedAt: "2026-10-03T00:00:00Z",
        url: "https://jobs.lever.co/acme/3",
        team: "Eng",
      },
      {
        title: "Full Stack Engineer (Onsite)",
        location: "Bengaluru",
        remote: false,
        postedAt: "2026-10-04T00:00:00Z",
        url: "https://jobs.lever.co/acme/4",
        team: "Eng",
      },
    ],
  };

  it("lists matching roles, newest first, with their age, and notes a guessed board", () => {
    const text = formatListing(listing, {
      query: "full stack",
      remoteOnly: true,
      now: new Date("2026-10-05T00:00:00Z"),
    });
    expect(text).toBe(
      [
        'acme: 4 open jobs on its Lever board "acme", read live just now.',
        "This board was found from the company's name: check a posting's page shows the right company before applying.",
        "1. Senior Full Stack Engineer — Remote, India — posted 2 days ago — https://jobs.lever.co/acme/3",
        "2. Full Stack Engineer — India, remote — posted 96 days ago — https://jobs.lever.co/acme/2",
      ].join("\n"),
    );
    expect(formatListing(listing, { query: "data scientist" })).toContain("None match “data scientist”.");
  });
});
