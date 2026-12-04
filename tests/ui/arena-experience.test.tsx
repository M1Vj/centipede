import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ArenaExperience } from "@/components/arena/arena-experience";
import type { ArenaPageData } from "@/lib/arena/types";

const routerPushMock = vi.fn();
const routerReplaceMock = vi.fn();
const routerRefreshMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: routerPushMock,
    replace: routerReplaceMock,
    refresh: routerRefreshMock,
  }),
}));

vi.mock("@/components/ui/progress-link", () => ({
  ProgressLink: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/math-editor/mathlive-field", () => ({
  MathliveField: ({
    label,
    value,
    onChange,
    disabled,
  }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
  }) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  ),
}));

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    channel: () => ({
      on() {
        return this;
      },
      subscribe() {
        return {};
      },
    }),
    removeChannel: vi.fn().mockResolvedValue(undefined),
  }),
}));

function buildPageData(mode: ArenaPageData["mode"]): ArenaPageData {
  return {
    mode,
    competition: {
      id: "competition-1",
      name: "National Math Sprint",
      description: "A focused arena flow test.",
      instructions: "Read every question carefully.",
      type: "scheduled",
      format: "individual",
      status: mode === "detail_register" ? "published" : "live",
      registrationStart: null,
      registrationEnd: null,
      startTime: "2026-04-22T12:00:00.000Z",
      endTime: "2026-04-22T13:00:00.000Z",
      durationMinutes: 60,
      attemptsAllowed: 1,
      participantsPerTeam: null,
      safeExamBrowserMode: "off",
    },
    registration:
      mode === "detail_register"
        ? null
        : {
            id: "registration-1",
            competitionId: "competition-1",
            profileId: "profile-1",
            teamId: null,
            status: "registered",
            statusReason: null,
            registeredAt: "2026-04-22T11:00:00.000Z",
            updatedAt: "2026-04-22T11:00:00.000Z",
            actorIsLeader: false,
            actorCanStart: true,
            actorCanWrite: true,
            teamName: null,
          },
    activeAttempt: null,
    latestAttempt: null,
    problems: [
      {
        competitionProblemId: "cp-1",
        competitionId: "competition-1",
        problemId: "problem-1",
        orderIndex: 1,
        points: 3,
        type: "numeric",
        contentLatex: "2+2",
        explanationLatex: "",
        options: [],
        imagePath: null,
        tags: [],
        difficulty: "easy",
      },
    ],
    eligibleTeams: [],
    attemptsRemaining: 1,
    canRegister: mode === "detail_register",
    canResume: false,
    nowIso: "2026-04-22T11:55:00.000Z",
  };
}

describe("ArenaExperience", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    routerPushMock.mockReset();
    routerReplaceMock.mockReset();
    routerRefreshMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("fails closed into detail/register mode", () => {
    render(<ArenaExperience initialData={buildPageData("detail_register")} />);

    expect(screen.getByText("Entry status")).toBeInTheDocument();
    expect(screen.queryByText("Navigator")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Register for competition" })).not.toBeInTheDocument();
    expect(screen.getByText(/Registration controls are intentionally absent here/i)).toBeInTheDocument();
  });

  test("requires all acknowledgements before start", () => {
    render(<ArenaExperience initialData={buildPageData("pre_entry")} />);

    const startButton = screen.getByRole("button", { name: "Start competition" });
    expect(startButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Withdraw registration" })).toBeEnabled();

    const checkboxes = screen.getAllByRole("checkbox");
    for (const checkbox of checkboxes) {
      fireEvent.click(checkbox);
    }

    expect(startButton).toBeEnabled();
  });

  test("shows local tab-switch warning after sustained focus loss without logging an offense", async () => {
    vi.useFakeTimers();
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      const data = buildPageData("arena_runtime");
      data.activeAttempt = {
        id: "attempt-1",
        competitionId: "competition-1",
        registrationId: "registration-1",
        attemptNo: 1,
        status: "in_progress",
        startedAt: "2026-04-22T12:00:00.000Z",
        submittedAt: null,
        totalTimeSeconds: 0,
        remainingSeconds: 3600,
        effectiveAttemptDeadlineAt: "2026-04-22T13:00:00.000Z",
        attemptBaseDeadlineAt: "2026-04-22T13:00:00.000Z",
        scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
        answers: [],
      };

      render(<ArenaExperience initialData={data} />);

      window.dispatchEvent(new Event("blur"));

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });

      expect(screen.getByRole("alertdialog")).toHaveTextContent("Warning: Focus Lost");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      hasFocusSpy.mockRestore();
    }
  });

  test("shows a prominent notice when the latest attempt was auto-submitted", () => {
    const data = buildPageData("detail_register");
    data.registration = {
      id: "registration-1",
      competitionId: "competition-1",
      profileId: "profile-1",
      teamId: null,
      status: "registered",
      statusReason: null,
      registeredAt: "2026-04-22T11:00:00.000Z",
      updatedAt: "2026-04-22T11:00:00.000Z",
      actorIsLeader: false,
      actorCanStart: true,
      actorCanWrite: true,
      teamName: null,
    };
    data.latestAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "auto_submitted",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: "2026-04-22T12:15:00.000Z",
      totalTimeSeconds: 900,
      remainingSeconds: 0,
      effectiveAttemptDeadlineAt: "2026-04-22T13:00:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T13:00:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [],
    };

    render(<ArenaExperience initialData={data} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Attempt auto-submitted");
    expect(screen.getByText(/This attempt was submitted automatically/i)).toBeInTheDocument();
  });

  test("open competitions can start from pre-entry without a registration id", async () => {
    const openData = buildPageData("pre_entry");
    openData.competition = {
      ...openData.competition,
      type: "open",
      status: "published",
      startTime: null,
      endTime: null,
      attemptsAllowed: 3,
    };
    openData.registration = null;
    openData.attemptsRemaining = 3;

    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ data: buildPageData("arena_runtime") }), { status: 200 }),
    );

    render(<ArenaExperience initialData={openData} />);

    expect(screen.queryByRole("button", { name: "Withdraw registration" })).not.toBeInTheDocument();
    expect(screen.getByText("Entry")).toBeInTheDocument();
    expect(screen.getByText("Open access")).toBeInTheDocument();

    for (const checkbox of screen.getAllByRole("checkbox")) {
      fireEvent.click(checkbox);
    }

    fireEvent.click(screen.getByRole("button", { name: "Start competition" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/mathlete/competition/competition-1/start",
        expect.objectContaining({
          method: "POST",
        }),
      );
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body).toMatchObject({
      registrationId: null,
      attemptId: null,
    });
  });

  test("pre-entry can withdraw registration before an attempt starts", async () => {
    const withdrawnData = {
      ...buildPageData("detail_register"),
      registration: {
        ...buildPageData("pre_entry").registration!,
        status: "withdrawn" as const,
        statusReason: "participant_withdrew",
      },
    };

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/state")) {
        return Promise.resolve(
          new Response(JSON.stringify({ data: withdrawnData }), { status: 200 }),
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            tone: "success",
            message: "Registration withdrawn.",
          }),
          { status: 200 },
        ),
      );
    });

    render(<ArenaExperience initialData={buildPageData("pre_entry")} />);

    fireEvent.click(screen.getByRole("button", { name: "Withdraw registration" }));
    await screen.findByText("Withdraw registration?");
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/mathlete/competition/withdraw",
        expect.objectContaining({
          method: "POST",
        }),
      );
      expect(routerRefreshMock).toHaveBeenCalledTimes(1);
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body).toMatchObject({
      registrationId: "registration-1",
      competitionId: "competition-1",
      statusReason: "participant_withdrew",
    });
  });

  test.each(["review", "pagehide"] as const)("flushes pending autosave before %s", async (trigger) => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const deferredSave = Promise.withResolvers<Response>();
    const savedAnswer = () => new Response(
      JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:05:00.000Z" } }),
      { status: 200 },
    );

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return trigger === "pagehide" ? deferredSave.promise : Promise.resolve(savedAnswer());
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: runtimeData,
          }),
          { status: 200 },
        ),
      );
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    if (trigger === "pagehide") {
      fireEvent(window, new Event("pagehide"));
      const callsTo = (endpoint: string) => fetchMock.mock.calls.filter(
        ([input]) => String(input).endsWith("/" + endpoint),
      );
      try {
        await waitFor(() => expect(callsTo("answer")).toHaveLength(1));
        expect(callsTo("close")).toHaveLength(0);
        expect(callsTo("answer")[0]?.[1]).toMatchObject({ keepalive: true });
        expect(JSON.parse(String(callsTo("answer")[0]?.[1]?.body))).toMatchObject({
          attemptId: "attempt-1",
          rawValue: "42",
        });
      } finally {
        await act(async () => { deferredSave.resolve(savedAnswer()); });
      }
      await waitFor(() => expect(callsTo("close")).toHaveLength(1));
      expect(callsTo("close")[0]?.[1]).toMatchObject({ keepalive: true });
      expect(JSON.parse(String(callsTo("close")[0]?.[1]?.body))).toMatchObject({
        attemptId: "attempt-1",
      });
      expect(routerPushMock).not.toHaveBeenCalled();
      return;
    }

    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

    await waitFor(() => {
      const calledUrls = fetchMock.mock.calls.map(([input]) => String(input));
      expect(calledUrls.findIndex((url) => url.endsWith("/answer"))).toBeGreaterThanOrEqual(0);
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
    expect(fetchMock.mock.calls.map(([input]) => String(input)).some((url) => url.endsWith("/submit"))).toBe(false);
  });

  test("deduplicates close across back-to-back visibilitychange(hidden) and pagehide until save finishes", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const deferredSave = Promise.withResolvers<Response>();
    const savedAnswer = () =>
      new Response(
        JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:05:00.000Z" } }),
        { status: 200 },
      );

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return deferredSave.promise;
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: runtimeData,
          }),
          { status: 200 },
        ),
      );
    });

    const visibilitySpy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      render(<ArenaExperience initialData={runtimeData} />);

      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "42" },
      });

      fireEvent(document, new Event("visibilitychange"));
      fireEvent(window, new Event("pagehide"));

      const callsTo = (endpoint: string) =>
        fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/" + endpoint));

      try {
        await waitFor(() => expect(callsTo("answer")).toHaveLength(1));
        expect(callsTo("close")).toHaveLength(0);
      } finally {
        await act(async () => {
          deferredSave.resolve(savedAnswer());
        });
      }

      await waitFor(() => expect(callsTo("close")).toHaveLength(1));
      expect(callsTo("close")[0]?.[1]).toMatchObject({ keepalive: true });
      expect(JSON.parse(String(callsTo("close")[0]?.[1]?.body))).toMatchObject({
        attemptId: "attempt-1",
      });
    } finally {
      visibilitySpy.mockRestore();
    }
  });

  test("still closes interval with keepalive when answer save rejects on pagehide", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: runtimeData,
          }),
          { status: 200 },
        ),
      );
    });

    try {
      render(<ArenaExperience initialData={runtimeData} />);

      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "42" },
      });

      fireEvent(window, new Event("pagehide"));

      const callsTo = (endpoint: string) =>
        fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/" + endpoint));

      await waitFor(() => expect(callsTo("close")).toHaveLength(1));
      expect(callsTo("answer")).toHaveLength(1);
      expect(callsTo("close")[0]?.[1]).toMatchObject({ keepalive: true });
      expect(JSON.parse(String(callsTo("close")[0]?.[1]?.body))).toMatchObject({
        attemptId: "attempt-1",
      });

      await act(async () => {
        await Promise.resolve();
      });
      expect(unhandledRejections).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  test("locks and auto-submits when the competition ends during an active attempt", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 900,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;
    const endedData = {
      ...runtimeData,
      competition: {
        ...runtimeData.competition,
        status: "ended" as const,
      },
    };
    endedData.latestAttempt = endedData.activeAttempt;

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              machineCode: "ok",
              data: { lastSavedAt: "2026-04-22T12:15:00.000Z" },
            }),
            { status: 200 },
          ),
        );
      }

      if (url.endsWith("/submit")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              machineCode: "ok",
              data: {
                attempt: {
                  id: "attempt-1",
                  status: "submitted",
                },
              },
            }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: endedData,
          }),
          { status: 200 },
        ),
      );
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(screen.getByText("Competition ended")).toBeInTheDocument();
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });

    const calledUrls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(calledUrls.findIndex((url) => url.endsWith("/answer"))).toBeGreaterThanOrEqual(0);
    expect(calledUrls.findIndex((url) => url.endsWith("/submit"))).toBeGreaterThan(
      calledUrls.findIndex((url) => url.endsWith("/answer")),
    );
  });

  test("opens final submission page when state sync returns an auto-submitted latest attempt", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 0,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const autoSubmittedData = buildPageData("detail_register");
    autoSubmittedData.competition = {
      ...runtimeData.competition,
      status: "ended",
    };
    autoSubmittedData.registration = runtimeData.registration;
    autoSubmittedData.activeAttempt = null;
    autoSubmittedData.latestAttempt = {
      ...runtimeData.activeAttempt,
      status: "auto_submitted",
      submittedAt: "2026-04-22T13:00:00.000Z",
      remainingSeconds: 0,
    };

    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: autoSubmittedData,
        }),
        { status: 200 },
      ),
    );

    render(<ArenaExperience initialData={runtimeData} />);

    await waitFor(() => {
      expect(routerReplaceMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
    expect(routerPushMock).not.toHaveBeenCalledWith("/mathlete/competition/competition-1");
  });

  test("marks non-empty answers filled even when previous persisted status was blank", async () => {
    vi.useFakeTimers();
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          machineCode: "ok",
          data: { lastSavedAt: "2026-04-22T12:05:00.000Z" },
        }),
        { status: 200 },
      ),
    );

    const { container } = render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });

    expect(container.querySelector(".arena-runtime-focus")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");
    expect(screen.getByText("Question Grid")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Q1 Filled" })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    const answerCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/answer"));
    expect(answerCall).toBeDefined();
    expect(JSON.parse(String(answerCall?.[1]?.body))).toMatchObject({
      rawValue: "42",
      statusFlag: "filled",
    });
  });

  test("pre-entry start transitions into runtime when route returns active attempt data", async () => {
    const preEntryData = buildPageData("pre_entry");
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.competition.type = "open";
    runtimeData.competition.status = "live";
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "2026-04-22T12:00:00.000Z",
          clientUpdatedAt: "2026-04-22T12:00:00.000Z",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/start")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: runtimeData,
              machineCode: "ok",
            }),
            { status: 200 },
          ),
        );
      }

      if (url.endsWith("/state")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: runtimeData,
            }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: runtimeData,
          }),
          { status: 200 },
        ),
      );
    });

    const { container } = render(<ArenaExperience initialData={preEntryData} />);

    for (const checkbox of screen.getAllByRole("checkbox")) {
      fireEvent.click(checkbox);
    }

    fireEvent.click(screen.getByRole("button", { name: "Start competition" }));

    await waitFor(() => {
      expect(container.querySelector(".arena-runtime-focus")).toBeInTheDocument();
      expect(screen.getByText("Problem #1")).toBeInTheDocument();
      expect(screen.getByText("Question Grid")).toBeInTheDocument();
      expect(screen.getByText("Difficulty")).toBeInTheDocument();
      expect(screen.getByText("Score Weight")).toBeInTheDocument();
      expect(screen.queryByText(/Attempt:/)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Review & Submit" })).toBeInTheDocument();
    });
  });

  test.each(["network", "http"] as const)(
    "blocks review navigation on %s save failure, keeps answer pending, surfaces error, and retries cleanly",
    async (failureMode) => {
      const runtimeData = buildPageData("arena_runtime");
      runtimeData.activeAttempt = {
        id: "attempt-1",
        competitionId: "competition-1",
        registrationId: "registration-1",
        attemptNo: 1,
        status: "in_progress",
        startedAt: "2026-04-22T12:00:00.000Z",
        submittedAt: null,
        totalTimeSeconds: 0,
        remainingSeconds: 1800,
        effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
        attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
        scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
        answers: [
          {
            id: "answer-1",
            attemptId: "attempt-1",
            competitionProblemId: "cp-1",
            answerLatex: "",
            answerTextNormalized: "",
            statusFlag: "blank",
            lastSavedAt: "",
            clientUpdatedAt: "",
          },
        ],
      };
      runtimeData.latestAttempt = runtimeData.activeAttempt;

      let answerAttempts = 0;
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/answer")) {
          answerAttempts += 1;
          if (answerAttempts === 1) {
            if (failureMode === "network") {
              return Promise.reject(new TypeError("Failed to fetch"));
            }
            return Promise.resolve(
              new Response(
                JSON.stringify({ code: "save_failed", message: "Server rejected answer save." }),
                { status: 500 },
              ),
            );
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:06:00.000Z" } }),
              { status: 200 },
            ),
          );
        }

        return Promise.resolve(new Response(JSON.stringify({ data: runtimeData }), { status: 200 }));
      });

      render(<ArenaExperience initialData={runtimeData} />);

      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "42" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

      await waitFor(() => {
        expect(screen.getByText("Action blocked")).toBeInTheDocument();
        expect(
          screen.getByText(
            failureMode === "network"
              ? /Could not save your answer/i
              : "Server rejected answer save.",
          ),
        ).toBeInTheDocument();
      });
      expect(routerPushMock).not.toHaveBeenCalled();
      expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");

      fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

      await waitFor(() => {
        expect(routerPushMock).toHaveBeenCalledWith(
          "/mathlete/competition/competition-1/review?attemptId=attempt-1",
        );
      });
      const answerCalls = fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/answer"));
      expect(answerCalls).toHaveLength(2);
      expect(JSON.parse(String(answerCalls[1]?.[1]?.body))).toMatchObject({
        attemptId: "attempt-1",
        competitionProblemId: "cp-1",
        rawValue: "42",
      });
    },
  );

  test("blocks automatic submission when saving pending answers fails with HTTP error on competition end", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 900,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const endedData = {
      ...runtimeData,
      competition: {
        ...runtimeData.competition,
        status: "ended" as const,
      },
    };
    endedData.latestAttempt = endedData.activeAttempt;

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ code: "save_failed", message: "Answer save failed on server." }),
            { status: 500 },
          ),
        );
      }

      return Promise.resolve(new Response(JSON.stringify({ data: endedData }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(screen.getByText("Action blocked")).toBeInTheDocument();
      expect(screen.getByText("Answer save failed on server.")).toBeInTheDocument();
      expect(screen.getByText(/Automatic submission could not complete/i)).toBeInTheDocument();
    });

    const calledUrls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(calledUrls.some((url) => url.endsWith("/answer"))).toBe(true);
    expect(calledUrls.some((url) => url.endsWith("/submit"))).toBe(false);
    expect(routerPushMock).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");
  });

  test("ignores stale delayed save response so a newer edit is never overwritten or unmarked dirty", async () => {
    vi.useFakeTimers();
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const deferredFirstSave = Promise.withResolvers<Response>();
    let answerCalls = 0;

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        answerCalls += 1;
        if (answerCalls === 1) {
          return deferredFirstSave.promise;
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:06:00.000Z" } }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(new Response(JSON.stringify({ data: runtimeData }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });

    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(answerCalls).toBe(1);

      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "420" },
      });
      expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("420");
    } finally {
      await act(async () => {
        deferredFirstSave.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:05:00.000Z" } }),
            { status: 200 },
          ),
        );
        await Promise.resolve();
      });
    }

    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("420");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));
      await Promise.resolve();
    });

    const recordedAnswerCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/answer"),
    );
    expect(recordedAnswerCalls).toHaveLength(2);
    expect(JSON.parse(String(recordedAnswerCalls[0]?.[1]?.body))).toMatchObject({ rawValue: "42" });
    expect(JSON.parse(String(recordedAnswerCalls[1]?.[1]?.body))).toMatchObject({ rawValue: "420" });
    expect(routerPushMock).toHaveBeenCalledWith(
      "/mathlete/competition/competition-1/review?attemptId=attempt-1",
    );
  });

  test("preserves a second queued dirty answer when the first save fails with HTTP error and refreshes state", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.problems.push({
      competitionProblemId: "cp-2",
      competitionId: "competition-1",
      problemId: "problem-2",
      orderIndex: 2,
      points: 5,
      type: "numeric",
      contentLatex: "3+3",
      explanationLatex: "",
      options: [],
      imagePath: null,
      tags: [],
      difficulty: "easy",
    });
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
        {
          id: "answer-2",
          attemptId: "attempt-1",
          competitionProblemId: "cp-2",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const deferredFirstAnswer = Promise.withResolvers<Response>();
    let cp1Calls = 0;

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        const body = JSON.parse(String(init?.body)) as { competitionProblemId: string };
        if (body.competitionProblemId === "cp-1") {
          cp1Calls += 1;
          if (cp1Calls === 1) {
            return deferredFirstAnswer.promise;
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:07:00.000Z" } }),
              { status: 200 },
            ),
          );
        }

        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:06:00.000Z" } }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(new Response(JSON.stringify({ data: runtimeData }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    // Switching to Q2 flushes Q1 (held open) while letting us queue a dirty answer on Q2.
    fireEvent.click(screen.getByRole("button", { name: "Q2 Blank" }));
    await waitFor(() => expect(cp1Calls).toBe(1));

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "99" },
    });
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("99");

    await act(async () => {
      deferredFirstAnswer.resolve(
        new Response(
          JSON.stringify({ code: "save_failed", message: "Temporary write failure." }),
          { status: 500 },
        ),
      );
    });

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/state"))).toBe(true);
    });
    // Q2 dirty answer must survive the HTTP-error refresh of Q1.
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("99");

    // Flushing via Review saves both preserved dirty answers (Q1 retry + Q2).
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

    await waitFor(() => {
      const answerBodies = fetchMock.mock.calls
        .filter(([input]) => String(input).endsWith("/answer"))
        .map(([, init]) => JSON.parse(String(init?.body)) as { competitionProblemId: string; rawValue: string });
      expect(answerBodies.filter((entry) => entry.competitionProblemId === "cp-1")).toHaveLength(2);
      expect(answerBodies).toContainEqual(
        expect.objectContaining({ competitionProblemId: "cp-1", rawValue: "42" }),
      );
      expect(answerBodies).toContainEqual(
        expect.objectContaining({ competitionProblemId: "cp-2", rawValue: "99" }),
      );
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
  });

  test("waits for a pre-existing in-flight autosave before closing on pagehide", async () => {
    vi.useFakeTimers();
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const deferredAutosave = Promise.withResolvers<Response>();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return deferredAutosave.promise;
      }

      return Promise.resolve(new Response(JSON.stringify({ data: runtimeData }), { status: 200 }));
    });

    const callsTo = (endpoint: string) =>
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/" + endpoint));

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(callsTo("answer")).toHaveLength(1);
    expect(callsTo("close")).toHaveLength(0);

    fireEvent(window, new Event("pagehide"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(callsTo("answer")).toHaveLength(1);
    expect(callsTo("close")).toHaveLength(0);

    await act(async () => {
      deferredAutosave.resolve(
        new Response(
          JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:05:00.000Z" } }),
          { status: 200 },
        ),
      );
      await Promise.resolve();
    });

    expect(callsTo("close")).toHaveLength(1);
    expect(callsTo("close")[0]?.[1]).toMatchObject({ keepalive: true });
    expect(JSON.parse(String(callsTo("close")[0]?.[1]?.body))).toMatchObject({
      attemptId: "attempt-1",
    });
  });

  test("does not close a newly switched attempt when an earlier attempt's delayed close finishes", async () => {
    const attemptAData = buildPageData("arena_runtime");
    attemptAData.activeAttempt = {
      id: "attempt-A",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-a1",
          attemptId: "attempt-A",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    attemptAData.latestAttempt = attemptAData.activeAttempt;

    const attemptBData = buildPageData("arena_runtime");
    attemptBData.activeAttempt = {
      id: "attempt-B",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 2,
      status: "in_progress",
      startedAt: "2026-04-22T12:35:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T13:05:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T13:05:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:30:00.000Z",
      answers: [
        {
          id: "answer-b1",
          attemptId: "attempt-B",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    attemptBData.latestAttempt = attemptBData.activeAttempt;

    const deferredSaveA = Promise.withResolvers<Response>();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        const body = JSON.parse(String(init?.body)) as { attemptId: string };
        if (body.attemptId === "attempt-A") {
          return deferredSaveA.promise;
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:36:00.000Z" } }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(new Response(JSON.stringify({ data: attemptBData }), { status: 200 }));
    });

    const callsTo = (endpoint: string) =>
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/" + endpoint));

    const { rerender } = render(<ArenaExperience initialData={attemptAData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    fireEvent(window, new Event("pagehide"));

    await waitFor(() => expect(callsTo("answer")).toHaveLength(1));
    expect(callsTo("close")).toHaveLength(0);

    // Switch active attempt while attempt-A's save-before-close is still in flight.
    rerender(<ArenaExperience initialData={attemptBData} />);
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("");

    // Resolve attempt-A's delayed save; close must target attempt-A, never attempt-B.
    await act(async () => {
      deferredSaveA.resolve(
        new Response(
          JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:05:00.000Z" } }),
          { status: 200 },
        ),
      );
    });

    await waitFor(() => expect(callsTo("close")).toHaveLength(1));
    const closeBodies = callsTo("close").map(
      ([, init]) => JSON.parse(String(init?.body)) as { attemptId: string },
    );
    expect(closeBodies).toEqual([{ attemptId: "attempt-A" }]);
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("");
  });

  test("reconciles 409 answer_write_conflict to server truth while preserving sibling dirty answers and unblocking review", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.problems.push({
      competitionProblemId: "cp-2",
      competitionId: "competition-1",
      problemId: "problem-2",
      orderIndex: 2,
      points: 5,
      type: "numeric",
      contentLatex: "3+3",
      explanationLatex: "",
      options: [],
      imagePath: null,
      tags: [],
      difficulty: "easy",
    });
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
        {
          id: "answer-2",
          attemptId: "attempt-1",
          competitionProblemId: "cp-2",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const refreshedServerData = structuredClone(runtimeData);
    refreshedServerData.activeAttempt!.answers[0] = {
      id: "answer-1",
      attemptId: "attempt-1",
      competitionProblemId: "cp-1",
      answerLatex: "42",
      answerTextNormalized: "42",
      statusFlag: "filled",
      lastSavedAt: "2026-04-22T12:05:00.000Z",
      clientUpdatedAt: "2026-04-22T12:05:00.000Z",
    };

    const deferredConflictSave = Promise.withResolvers<Response>();
    let cp1Calls = 0;

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        const body = JSON.parse(String(init?.body)) as { competitionProblemId: string };
        if (body.competitionProblemId === "cp-1") {
          cp1Calls += 1;
          if (cp1Calls === 1) {
            return deferredConflictSave.promise;
          }
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:06:00.000Z" } }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify({ data: refreshedServerData }), { status: 200 }),
      );
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Q2 Blank" }));
    await waitFor(() => expect(cp1Calls).toBe(1));

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "99" },
    });

    await act(async () => {
      deferredConflictSave.resolve(
        new Response(
          JSON.stringify({
            code: "save_failed",
            message: "Answer save failed.",
            machineCode: "answer_write_conflict",
            data: { lastSavedAt: "2026-04-22T12:05:00.000Z" },
          }),
          { status: 409 },
        ),
      );
    });

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/state"))).toBe(true);
    });

    // Sibling dirty answer on Q2 is preserved across lost-acknowledgement reconciliation.
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("99");

    // Switching back to Q1 confirms the server persisted the same value "42".
    fireEvent.click(screen.getByRole("button", { name: "Q1 Filled" }));
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");

    // Review & Submit is not deadlocked after same-value lost-ack recovery, and saves Q2.
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

    await waitFor(() => {
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
    const answerBodies = fetchMock.mock.calls
      .filter(([input]) => String(input).endsWith("/answer"))
      .map(([, init]) => JSON.parse(String(init?.body)) as { competitionProblemId: string; rawValue: string });
    expect(answerBodies.filter((entry) => entry.competitionProblemId === "cp-1")).toHaveLength(1);
    expect(answerBodies).toContainEqual(
      expect.objectContaining({ competitionProblemId: "cp-2", rawValue: "99" }),
    );
  });

  test("retains draft and blocks Review & Submit when 409 answer_write_conflict returns a different server value", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.problems.push({
      competitionProblemId: "cp-2",
      competitionId: "competition-1",
      problemId: "problem-2",
      orderIndex: 2,
      points: 5,
      type: "numeric",
      contentLatex: "3+3",
      explanationLatex: "",
      options: [],
      imagePath: null,
      tags: [],
      difficulty: "easy",
    });
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
        {
          id: "answer-2",
          attemptId: "attempt-1",
          competitionProblemId: "cp-2",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const differentServerData = structuredClone(runtimeData);
    differentServerData.activeAttempt!.answers[0] = {
      id: "answer-1",
      attemptId: "attempt-1",
      competitionProblemId: "cp-1",
      answerLatex: "100",
      answerTextNormalized: "100",
      statusFlag: "filled",
      lastSavedAt: "2026-04-22T12:05:00.000Z",
      clientUpdatedAt: "2026-04-22T12:05:00.000Z",
    };

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        const body = JSON.parse(String(init?.body)) as { competitionProblemId: string };
        if (body.competitionProblemId === "cp-1") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                code: "save_failed",
                message: "Answer save failed.",
                machineCode: "answer_write_conflict",
                data: { lastSavedAt: "2026-04-22T12:05:00.000Z" },
              }),
              { status: 409 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:06:00.000Z" } }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify({ data: differentServerData }), { status: 200 }),
      );
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Q2 Blank" }));

    await waitFor(() => {
      expect(
        screen.getByText(/differs from a newer saved answer on the server/i),
      ).toBeInTheDocument();
    });

    // Sibling dirty answer on Q2 is still preserved, and Q1 retains the user's draft "42" (not silently replaced by "100").
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "99" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Q1 Filled" }));
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");

    // Clicking Review & Submit MUST remain blocked until the conflict is resolved.
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));
    await waitFor(() => {
      expect(
        screen.getByText(/differs from a newer saved answer on the server/i),
      ).toBeInTheDocument();
    });
    expect(routerPushMock).not.toHaveBeenCalled();
  });

  test("resolves 409 conflict by saving local draft with a timestamp strictly newer than a future server clock and unblocks Review", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    // Simulate another session whose clock is 10 minutes ahead of this browser's clock.
    const futureServerMs = Date.now() + 10 * 60 * 1000;
    const futureServerIso = new Date(futureServerMs).toISOString();
    let serverStoredClientUpdatedAtMs = futureServerMs;
    let serverStoredValue = "100";

    const postedTimestamps: number[] = [];

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        const body = JSON.parse(String(init?.body)) as {
          rawValue: string;
          clientUpdatedAt: string;
        };
        const incomingMs = Date.parse(body.clientUpdatedAt);
        postedTimestamps.push(incomingMs);
        // Mirror DB RPC constraint: attempt_answers.client_updated_at < excluded.client_updated_at
        if (incomingMs <= serverStoredClientUpdatedAtMs) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                code: "save_failed",
                message: "Answer save failed.",
                machineCode: "answer_write_conflict",
                data: { lastSavedAt: new Date(serverStoredClientUpdatedAtMs).toISOString() },
              }),
              { status: 409 },
            ),
          );
        }
        serverStoredClientUpdatedAtMs = incomingMs;
        serverStoredValue = body.rawValue;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              machineCode: "ok",
              data: { lastSavedAt: new Date(incomingMs).toISOString() },
            }),
            { status: 200 },
          ),
        );
      }

      const snapshot = structuredClone(runtimeData);
      snapshot.activeAttempt!.answers[0] = {
        id: "answer-1",
        attemptId: "attempt-1",
        competitionProblemId: "cp-1",
        answerLatex: serverStoredValue,
        answerTextNormalized: serverStoredValue,
        statusFlag: "filled",
        lastSavedAt: futureServerIso,
        clientUpdatedAt: new Date(serverStoredClientUpdatedAtMs).toISOString(),
      };
      return Promise.resolve(new Response(JSON.stringify({ data: snapshot }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

    await waitFor(() => {
      expect(screen.getByText(/Answer conflict on Problem #1/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/42 \(Filled\)/i)).toBeInTheDocument();
    expect(screen.getByText(/100 \(Filled\)/i)).toBeInTheDocument();
    expect(routerPushMock).not.toHaveBeenCalled();
    expect(postedTimestamps).toHaveLength(1);
    expect(postedTimestamps[0]).toBeLessThan(futureServerMs);

    // Choose "Save my answer" -> must post a timestamp strictly newer than futureServerMs and succeed.
    fireEvent.click(screen.getByRole("button", { name: "Save my answer" }));

    await waitFor(() => {
      expect(screen.queryByText(/Answer conflict on Problem #1/i)).not.toBeInTheDocument();
    });
    expect(postedTimestamps).toHaveLength(2);
    expect(postedTimestamps[1]).toBeGreaterThan(futureServerMs);
    expect(serverStoredValue).toBe("42");

    // Review & Submit now advances cleanly.
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));
    await waitFor(() => {
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
  });

  test("resolves 409 conflict by adopting the server answer or making a fresh edit past a future server clock", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const futureServerMs = Date.now() + 10 * 60 * 1000;
    let serverStoredClientUpdatedAtMs = futureServerMs;
    let serverStoredValue = "100";

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        const body = JSON.parse(String(init?.body)) as {
          rawValue: string;
          clientUpdatedAt: string;
        };
        const incomingMs = Date.parse(body.clientUpdatedAt);
        if (incomingMs <= serverStoredClientUpdatedAtMs) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                code: "save_failed",
                message: "Answer save failed.",
                machineCode: "answer_write_conflict",
                data: { lastSavedAt: new Date(serverStoredClientUpdatedAtMs).toISOString() },
              }),
              { status: 409 },
            ),
          );
        }
        serverStoredClientUpdatedAtMs = incomingMs;
        serverStoredValue = body.rawValue;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              machineCode: "ok",
              data: { lastSavedAt: new Date(incomingMs).toISOString() },
            }),
            { status: 200 },
          ),
        );
      }

      const snapshot = structuredClone(runtimeData);
      snapshot.activeAttempt!.answers[0] = {
        id: "answer-1",
        attemptId: "attempt-1",
        competitionProblemId: "cp-1",
        answerLatex: serverStoredValue,
        answerTextNormalized: serverStoredValue,
        statusFlag: "filled",
        lastSavedAt: new Date(serverStoredClientUpdatedAtMs).toISOString(),
        clientUpdatedAt: new Date(serverStoredClientUpdatedAtMs).toISOString(),
      };
      return Promise.resolve(new Response(JSON.stringify({ data: snapshot }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

    await waitFor(() => {
      expect(screen.getByText(/Answer conflict on Problem #1/i)).toBeInTheDocument();
    });

    // Choose "Use server answer" -> adopts "100" without overwriting server.
    fireEvent.click(screen.getByRole("button", { name: "Use server answer" }));
    expect(screen.queryByText(/Answer conflict on Problem #1/i)).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("100");
    expect(serverStoredValue).toBe("100");

    // A subsequent edit on this lagging browser must still beat futureServerMs and save cleanly.
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "77" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

    await waitFor(() => {
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
    expect(serverStoredValue).toBe("77");
    expect(serverStoredClientUpdatedAtMs).toBeGreaterThan(futureServerMs);
  });

  test("blocks competition-end automatic submission when 409 answer_write_conflict returns a different server value", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 900,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const endedDifferentData = structuredClone(runtimeData);
    endedDifferentData.competition.status = "ended";
    endedDifferentData.activeAttempt!.answers[0] = {
      id: "answer-1",
      attemptId: "attempt-1",
      competitionProblemId: "cp-1",
      answerLatex: "100",
      answerTextNormalized: "100",
      statusFlag: "filled",
      lastSavedAt: "2026-04-22T12:15:00.000Z",
      clientUpdatedAt: "2026-04-22T12:15:00.000Z",
    };

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: "save_failed",
              message: "Answer save failed.",
              machineCode: "answer_write_conflict",
              data: { lastSavedAt: "2026-04-22T12:15:00.000Z" },
            }),
            { status: 409 },
          ),
        );
      }

      if (url.endsWith("/submit")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              machineCode: "ok",
              data: { attempt: { id: "attempt-1", status: "submitted" } },
            }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(new Response(JSON.stringify({ data: endedDifferentData }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(
        screen.getByText(/differs from a newer saved answer on the server/i),
      ).toBeInTheDocument();
    });
    const calledUrls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(calledUrls.some((url) => url.endsWith("/submit"))).toBe(false);
    expect(routerPushMock).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");

    // Post-deadline recovery: editing stays locked ("Save my answer" disabled), while choosing
    // "Use server answer" adopts the already-saved server answer and re-arms finalization ONCE.
    expect(screen.getByRole("button", { name: "Save my answer" })).toBeDisabled();
    const answerCallsBeforeResolve = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/answer"),
    ).length;

    fireEvent.click(screen.getByRole("button", { name: "Use server answer" }));

    await waitFor(() => {
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
    const submitCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/submit"),
    );
    const answerCallsAfterResolve = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/answer"),
    ).length;
    expect(submitCalls).toHaveLength(1);
    expect(answerCallsAfterResolve).toBe(answerCallsBeforeResolve);
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("100");
  });

  test("reconciles 409 answer_write_conflict on competition end and completes automatic submission", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 900,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const endedData = structuredClone(runtimeData);
    endedData.competition.status = "ended";
    endedData.activeAttempt!.answers[0] = {
      id: "answer-1",
      attemptId: "attempt-1",
      competitionProblemId: "cp-1",
      answerLatex: "42",
      answerTextNormalized: "42",
      statusFlag: "filled",
      lastSavedAt: "2026-04-22T12:15:00.000Z",
      clientUpdatedAt: "2026-04-22T12:15:00.000Z",
    };

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: "save_failed",
              message: "Answer save failed.",
              machineCode: "answer_write_conflict",
              data: { lastSavedAt: "2026-04-22T12:15:00.000Z" },
            }),
            { status: 409 },
          ),
        );
      }

      if (url.endsWith("/submit")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              machineCode: "ok",
              data: { attempt: { id: "attempt-1", status: "submitted" } },
            }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(new Response(JSON.stringify({ data: endedData }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
    const calledUrls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(calledUrls.some((url) => url.endsWith("/answer"))).toBe(true);
    expect(calledUrls.some((url) => url.endsWith("/submit"))).toBe(true);
  });

  test("ignores stale delayed HTTP error after a newer edit and saves the newer edit cleanly", async () => {
    vi.useFakeTimers();
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const deferredFirstSave = Promise.withResolvers<Response>();
    let answerCalls = 0;

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        answerCalls += 1;
        if (answerCalls === 1) {
          return deferredFirstSave.promise;
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:06:00.000Z" } }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(new Response(JSON.stringify({ data: runtimeData }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });

    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(answerCalls).toBe(1);

      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "420" },
      });
    } finally {
      await act(async () => {
        deferredFirstSave.resolve(
          new Response(JSON.stringify({ code: "save_failed", message: "Transient failure" }), {
            status: 500,
          }),
        );
        await Promise.resolve();
      });
    }

    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("420");
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/state"))).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));
      await Promise.resolve();
    });

    expect(routerPushMock).toHaveBeenCalledWith(
      "/mathlete/competition/competition-1/review?attemptId=attempt-1",
    );
    const recordedAnswerCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/answer"),
    );
    expect(recordedAnswerCalls).toHaveLength(2);
    expect(JSON.parse(String(recordedAnswerCalls[1]?.[1]?.body))).toMatchObject({ rawValue: "420" });
  });

  test("clears pending autosave debounce timers on unmount", async () => {
    vi.useFakeTimers();
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const { unmount } = render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("resets requestState when attempt transitions away during Review flush (409 attempt_not_in_progress)", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const preEntryAfterTransition = buildPageData("pre_entry");
    preEntryAfterTransition.activeAttempt = null;
    preEntryAfterTransition.latestAttempt = null;
    preEntryAfterTransition.attemptsRemaining = 1;

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: "save_failed",
              message: "Attempt is no longer in progress.",
              machineCode: "attempt_not_in_progress",
            }),
            { status: 409 },
          ),
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify({ data: preEntryAfterTransition }), { status: 200 }),
      );
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Start competition" })).toBeInTheDocument();
    });

    expect(routerPushMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Withdraw registration" })).toBeEnabled();

    for (const checkbox of screen.getAllByRole("checkbox")) {
      fireEvent.click(checkbox);
    }
    expect(screen.getByRole("button", { name: "Start competition" })).toBeEnabled();
  });

  test("preserves committed local save against an earlier in-flight /state snapshot even when initial blank answer had empty attemptId", async () => {
    vi.useFakeTimers();
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "blank-cp-1",
          attemptId: "",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const deferredStalePoll = Promise.withResolvers<Response>();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/state")) {
        return deferredStalePoll.promise;
      }
      if (url.endsWith("/answer")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:05:00.000Z" } }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ data: runtimeData }), { status: 200 }));
    });

    render(<ArenaExperience initialData={runtimeData} />);

    try {
      // Trigger an in-flight /state poll capturing blank server state before the edit commits.
      window.dispatchEvent(new Event("focus"));
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/state"))).toBe(true);

      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "42" },
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/answer"))).toBe(true);
      expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");
    } finally {
      await act(async () => {
        deferredStalePoll.resolve(
          new Response(JSON.stringify({ data: runtimeData }), { status: 200 }),
        );
        await Promise.resolve();
      });
    }

    // Resolving the earlier blank /state poll must not overwrite the committed "42".
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");
  });

  test("re-reconciles server truth when a concurrent /state poll outpaces a 409 answer_write_conflict refresh", async () => {
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.problems.push({
      competitionProblemId: "cp-2",
      competitionId: "competition-1",
      problemId: "problem-2",
      orderIndex: 2,
      points: 5,
      type: "numeric",
      contentLatex: "3+3",
      explanationLatex: "",
      options: [],
      imagePath: null,
      tags: [],
      difficulty: "easy",
    });
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
        {
          id: "answer-2",
          attemptId: "attempt-1",
          competitionProblemId: "cp-2",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const serverTruthData = structuredClone(runtimeData);
    serverTruthData.activeAttempt!.answers[0] = {
      id: "answer-1",
      attemptId: "attempt-1",
      competitionProblemId: "cp-1",
      answerLatex: "42",
      answerTextNormalized: "42",
      statusFlag: "filled",
      lastSavedAt: "2026-04-22T12:05:00.000Z",
      clientUpdatedAt: "2026-04-22T12:05:00.000Z",
    };

    const deferredConflictRefresh = Promise.withResolvers<Response>();
    let stateCalls = 0;

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        const body = JSON.parse(String(init?.body)) as { competitionProblemId: string };
        if (body.competitionProblemId === "cp-1") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                code: "save_failed",
                message: "Answer save failed.",
                machineCode: "answer_write_conflict",
                data: { lastSavedAt: "2026-04-22T12:05:00.000Z" },
              }),
              { status: 409 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:06:00.000Z" } }),
            { status: 200 },
          ),
        );
      }

      stateCalls += 1;
      if (stateCalls === 1) {
        // Hold the conflict-triggered refresh open while a concurrent poll outpaces it.
        return deferredConflictRefresh.promise;
      }
      return Promise.resolve(
        new Response(JSON.stringify({ data: serverTruthData }), { status: 200 }),
      );
    });

    render(<ArenaExperience initialData={runtimeData} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: "42" },
    });
    // Switching to Q2 triggers cp-1 save -> 409 -> state call #1 (held open).
    fireEvent.click(screen.getByRole("button", { name: "Q2 Blank" }));

    try {
      await waitFor(() => expect(stateCalls).toBe(1));

      // Queue dirty answer on Q2 while conflict refresh #1 is in flight.
      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "99" },
      });

      // Trigger concurrent focus poll (state call #2) which resolves FIRST.
      window.dispatchEvent(new Event("focus"));
      await waitFor(() => expect(stateCalls).toBe(2));
    } finally {
      // Now resolve outpaced state call #1; it must trigger follow-up reconciliation (state call #3).
      await act(async () => {
        deferredConflictRefresh.resolve(
          new Response(JSON.stringify({ data: serverTruthData }), { status: 200 }),
        );
      });
    }

    await waitFor(() => expect(stateCalls).toBe(3));
    // Sibling dirty answer Q2 is preserved.
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("99");

    // Switching back to Q1 confirms the server persisted matching value "42" and clears pending conflict.
    fireEvent.click(screen.getByRole("button", { name: "Q1 Filled" }));
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("42");

    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));
    await waitFor(() => {
      expect(routerPushMock).toHaveBeenCalledWith(
        "/mathlete/competition/competition-1/review?attemptId=attempt-1",
      );
    });
  });

  test("does not revert a newer committed edit when an older 409 conflict refresh resolves later", async () => {
    vi.useFakeTimers();
    const runtimeData = buildPageData("arena_runtime");
    runtimeData.activeAttempt = {
      id: "attempt-1",
      competitionId: "competition-1",
      registrationId: "registration-1",
      attemptNo: 1,
      status: "in_progress",
      startedAt: "2026-04-22T12:00:00.000Z",
      submittedAt: null,
      totalTimeSeconds: 0,
      remainingSeconds: 1800,
      effectiveAttemptDeadlineAt: "2026-04-22T12:30:00.000Z",
      attemptBaseDeadlineAt: "2026-04-22T12:30:00.000Z",
      scheduledCompetitionEndCapAt: "2026-04-22T13:00:00.000Z",
      answers: [
        {
          id: "answer-1",
          attemptId: "attempt-1",
          competitionProblemId: "cp-1",
          answerLatex: "",
          answerTextNormalized: "",
          statusFlag: "blank",
          lastSavedAt: "",
          clientUpdatedAt: "",
        },
      ],
    };
    runtimeData.latestAttempt = runtimeData.activeAttempt;

    const olderServerSnapshot = structuredClone(runtimeData);
    olderServerSnapshot.activeAttempt!.answers[0] = {
      id: "answer-1",
      attemptId: "attempt-1",
      competitionProblemId: "cp-1",
      answerLatex: "100",
      answerTextNormalized: "100",
      statusFlag: "filled",
      lastSavedAt: "2026-04-22T12:05:00.000Z",
      clientUpdatedAt: "2026-04-22T12:05:00.000Z",
    };

    const deferredConflictRefresh = Promise.withResolvers<Response>();
    let answerCalls = 0;

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/answer")) {
        answerCalls += 1;
        if (answerCalls === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                code: "save_failed",
                message: "Answer save failed.",
                machineCode: "answer_write_conflict",
                data: { lastSavedAt: "2026-04-22T12:05:00.000Z" },
              }),
              { status: 409 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ machineCode: "ok", data: { lastSavedAt: "2026-04-22T12:06:00.000Z" } }),
            { status: 200 },
          ),
        );
      }

      return deferredConflictRefresh.promise;
    });

    render(<ArenaExperience initialData={runtimeData} />);

    try {
      // Edit #1 -> 409 -> starts conflict refresh (held open with older server snapshot "100").
      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "42" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(answerCalls).toBe(1);
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/state"))).toBe(true);

      // Edit #2 ("999") commits while the older conflict refresh is still in flight.
      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "999" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(answerCalls).toBe(2);
      expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("999");
    } finally {
      await act(async () => {
        deferredConflictRefresh.resolve(
          new Response(JSON.stringify({ data: olderServerSnapshot }), { status: 200 }),
        );
        await Promise.resolve();
      });
    }

    // Older conflict refresh must NOT revert already-committed newer edit "999" back to "100".
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("999");
  });
});
