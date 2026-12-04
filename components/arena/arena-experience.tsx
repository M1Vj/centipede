"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Bookmark, ChevronLeft, ChevronRight, Download, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { TabSwitchWarningObserver } from "@/components/arena/tab-switch-warning-observer";
import { TabSwitchWarningOverlay } from "@/components/arena/tab-switch-warning-overlay";
import { MathliveField } from "@/components/math-editor/mathlive-field";
import { KatexPreview } from "@/components/math-editor/katex-preview";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { createIdempotencyToken } from "@/components/competitions/utils";
import { createClient as createBrowserClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import {
  formatTimerText,
  getTimerAnnouncementText,
  isTerminalAttemptStatus,
  resolvePersistedAnswerStatusFlag,
} from "@/lib/arena/helpers";
import type {
  AnswerStatusFlag,
  ArenaAttemptAnswer,
  ArenaPageData,
  ArenaProblem,
  SaveArenaAnswerInput,
} from "@/lib/arena/types";

type ArenaExperienceProps = {
  initialData: ArenaPageData;
};

type RequestState = "idle" | "pending" | "error";

type PendingSave = {
  competitionId: string;
  attemptId: string;
  problemType: ArenaProblem["type"];
  revision: number;
  clientUpdatedAt: string;
  value: string;
  statusFlag: AnswerStatusFlag;
  timeoutId: number | null;
};

type SaveFlushResult =
  | { ok: true; stale?: boolean }
  | { ok: false; message: string };

type InFlightSave = {
  attemptId: string;
  problemId: string;
  revision: number;
  promise: Promise<SaveFlushResult>;
};

type RuntimeAnswer = ArenaAttemptAnswer & {
  localValue: string;
};

type AnswerConflict = {
  attemptId: string;
  problemId: string;
  serverAnswer: RuntimeAnswer;
};

type ApplyPageDataOptions = {
  preservePending?: boolean;
  resetRequest?: boolean;
  fromRefresh?: boolean;
  reconcileRetry?: boolean;
  reconcilePending?: {
    attemptId: string;
    problemId: string;
    revision: number;
    expectedValue: string;
    expectedStatusFlag: AnswerStatusFlag;
  };
};

type FlushSaveOptions = {
  keepalive?: boolean;
  attemptId?: string;
};

type FlushAllSavesResult =
  | { ok: true; errorMessage: null }
  | { ok: false; errorMessage: string };

type SubmitAttemptResponse = {
  data?: {
    attempt?: {
      id: string;
    };
  };
  message?: string;
};

function formatOptionMarker(index: number) {
  return String.fromCharCode(65 + index);
}

function getProblemStatusClassName(status: AnswerStatusFlag) {
  if (status === "solved") {
    return "border-[#f49700] bg-[#f49700] text-white";
  }

  if (status === "filled") {
    return "border-[#1A1E2E] bg-[#1A1E2E] text-white";
  }

  if (status === "reset") {
    return "border-slate-200 bg-slate-50 text-slate-400";
  }

  return "border-slate-100 bg-slate-50 text-slate-400";
}

function formatStatusLabel(status: AnswerStatusFlag) {
  switch (status) {
    case "solved":
      return "Solved";
    case "filled":
      return "Filled";
    case "reset":
      return "Reset";
    default:
      return "Blank";
  }
}

function formatConflictAnswerPreview(problem: ArenaProblem, answer: RuntimeAnswer | undefined) {
  if (!answer) {
    return "Blank";
  }
  const raw = answer.localValue.trim();
  if (!raw) {
    return formatStatusLabel(answer.statusFlag);
  }
  if (problem.type === "mcq" || problem.type === "tf") {
    const optionIndex = problem.options.findIndex((option) => option.id === raw);
    if (optionIndex >= 0) {
      const option = problem.options[optionIndex];
      return `Option ${formatOptionMarker(optionIndex)} (${option.label})`;
    }
  }
  return `${raw} (${formatStatusLabel(answer.statusFlag)})`;
}

function getBadgeStatusClassName(status: AnswerStatusFlag) {
  if (status === "solved") {
    return "border-[#fef3c7]/70 bg-[#fffbeb] text-[#f49700]";
  }

  if (status === "filled") {
    return "border-[#1A1E2E] bg-[#1A1E2E] text-white";
  }

  return "border-slate-100 bg-slate-50 text-slate-400";
}

function formatCompetitionWindow(label: string, value: string | null) {
  if (!value) {
    return `${label}: Flexible`;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return `${label}: ${value}`;
  }

  return `${label}: ${date.toLocaleString()}`;
}

function getAttemptTerminalNotice(status: string | null | undefined) {
  switch (status) {
    case "auto_submitted":
      return {
        tone: "warning" as const,
        title: "Attempt auto-submitted",
        message: "This attempt was submitted automatically.",
      };
    case "disqualified":
      return {
        tone: "destructive" as const,
        title: "Attempt disqualified",
        message: "This attempt is no longer editable.",
      };
    case "submitted":
      return {
        tone: "default" as const,
        title: "Attempt submitted",
        message: "This attempt has already been submitted and is no longer editable.",
      };
    default:
      return null;
  }
}

function getInitialAnswerValue(problem: ArenaProblem, answer: ArenaAttemptAnswer | undefined) {
  if (!answer) {
    return "";
  }

  if (problem.type === "numeric" || problem.type === "identification") {
    return answer.answerLatex;
  }

  return answer.answerTextNormalized;
}

async function readJson<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T;
  return payload;
}

async function readJsonOrEmpty<T extends Record<string, unknown>>(response: Response): Promise<Partial<T>> {
  try {
    return (await response.json()) as Partial<T>;
  } catch {
    return {};
  }
}

function getAnswerRevisionKey(attemptId: string, problemId: string) {
  return `${attemptId}:${problemId}`;
}

function getFinalSubmissionPath(competitionId: string, attemptId: string) {
  return `/mathlete/competition/${competitionId}/review?attemptId=${attemptId}`;
}

function computeNextMonotonicClientUpdatedAt(
  lastClientUpdatedAtMs: Map<string, number>,
  attemptId: string,
  problemId: string,
  existingClientUpdatedAt?: string,
) {
  const key = getAnswerRevisionKey(attemptId, problemId);
  const lastLocalMs = lastClientUpdatedAtMs.get(key) ?? 0;
  const existingMs = existingClientUpdatedAt ? Date.parse(existingClientUpdatedAt) : Number.NaN;
  const floorMs = Number.isNaN(existingMs) ? lastLocalMs : Math.max(lastLocalMs, existingMs);
  const nextMs = Math.max(Date.now(), floorMs + 1);
  lastClientUpdatedAtMs.set(key, nextMs);
  return new Date(nextMs).toISOString();
}

export function ArenaExperience({ initialData }: ArenaExperienceProps) {
  const [pageData, setPageData] = useState(initialData);
  const [selectedProblemId, setSelectedProblemId] = useState(
    initialData.problems[0]?.competitionProblemId ?? "",
  );
  const [tabSwitchWarningOpen, setTabSwitchWarningOpen] = useState(false);
  const [requestState, setRequestState] = useState<RequestState>("idle");
  const [requestMessage, setRequestMessage] = useState<string | null>(null);
  const [withdrawPending, setWithdrawPending] = useState(false);
  const [withdrawDialogOpen, setWithdrawDialogOpen] = useState(false);
  const [acknowledgements, setAcknowledgements] = useState({
    rules: false,
    device: false,
    stability: false,
  });
  const activeAttemptIdRef = useRef<string | null>(initialData.activeAttempt?.id ?? null);
  const isUnmountedRef = useRef(false);
  const answerRevisionRef = useRef<Map<string, number>>(new Map());
  const lastClientUpdatedAtMsRef = useRef<Map<string, number>>(new Map());
  const refreshSeqRef = useRef(0);
  const lastAppliedRefreshSeqRef = useRef(0);
  const pendingSavesRef = useRef<Map<string, PendingSave>>(new Map());
  const inFlightSavesRef = useRef<Set<InFlightSave>>(new Set());
  const closingIntervalRef = useRef<Map<string, Promise<void>>>(new Map());
  const answersRef = useRef<Map<string, RuntimeAnswer>>(new Map());
  const [answersState, setAnswersState] = useState<Map<string, RuntimeAnswer>>(new Map());
  const answerConflictsRef = useRef<Map<string, AnswerConflict>>(new Map());
  const [answerConflictsState, setAnswerConflictsState] = useState<Map<string, AnswerConflict>>(
    () => new Map(),
  );
  const [remainingSeconds, setRemainingSeconds] = useState(
    initialData.activeAttempt?.remainingSeconds ?? 0,
  );
  const [connectionState, setConnectionState] = useState<"live" | "syncing" | "offline">("live");
  const [timerAnnouncement, setTimerAnnouncement] = useState("");
  const expiryHandledAttemptRef = useRef<string | null>(null);
  const competitionEndHandledAttemptRef = useRef<string | null>(null);
  const competitionEndInFlightAttemptRef = useRef<string | null>(null);
  const [competitionEndFinalization, setCompetitionEndFinalization] = useState<
    "idle" | "submitting" | "submitted" | "error"
  >("idle");
  const router = useRouter();

  function clearPendingSaves() {
    for (const pending of pendingSavesRef.current.values()) {
      if (pending.timeoutId !== null) {
        window.clearTimeout(pending.timeoutId);
      }
    }
    pendingSavesRef.current.clear();
  }

  function clearAnswerConflicts() {
    if (answerConflictsRef.current.size === 0) {
      return;
    }
    answerConflictsRef.current.clear();
    setAnswerConflictsState(new Map());
  }

  function deleteAnswerConflict(problemId: string) {
    if (!answerConflictsRef.current.has(problemId)) {
      return;
    }
    answerConflictsRef.current.delete(problemId);
    setAnswerConflictsState(new Map(answerConflictsRef.current));
  }

  function recordAnswerTimestampFloor(
    attemptId: string | null | undefined,
    problemId: string,
    clientUpdatedAt?: string | null,
    lastSavedAt?: string | null,
  ) {
    if (!attemptId) {
      return;
    }
    const key = getAnswerRevisionKey(attemptId, problemId);
    let floorMs = lastClientUpdatedAtMsRef.current.get(key) ?? 0;
    for (const candidate of [clientUpdatedAt, lastSavedAt]) {
      if (!candidate) {
        continue;
      }
      const parsed = Date.parse(candidate);
      if (!Number.isNaN(parsed) && parsed > floorMs) {
        floorMs = parsed;
      }
    }
    if (floorMs > 0) {
      lastClientUpdatedAtMsRef.current.set(key, floorMs);
    }
  }

  function bumpAnswerRevision(attemptId: string, problemId: string) {
    const key = getAnswerRevisionKey(attemptId, problemId);
    const nextRevision = (answerRevisionRef.current.get(key) ?? 0) + 1;
    answerRevisionRef.current.set(key, nextRevision);
    return nextRevision;
  }

  function nextMonotonicClientUpdatedAt(
    attemptId: string,
    problemId: string,
    existingClientUpdatedAt?: string,
  ) {
    return computeNextMonotonicClientUpdatedAt(
      lastClientUpdatedAtMsRef.current,
      attemptId,
      problemId,
      existingClientUpdatedAt,
    );
  }

  function buildRuntimeAnswers(data: ArenaPageData) {
    const nextAnswers = new Map<string, RuntimeAnswer>();

    for (const problem of data.problems) {
      const answer = data.activeAttempt?.answers.find(
        (entry) => entry.competitionProblemId === problem.competitionProblemId,
      );
      nextAnswers.set(problem.competitionProblemId, {
        id: answer?.id ?? `blank-${problem.competitionProblemId}`,
        attemptId: answer?.attemptId || data.activeAttempt?.id || "",
        competitionProblemId: problem.competitionProblemId,
        answerLatex: answer?.answerLatex ?? "",
        answerTextNormalized: answer?.answerTextNormalized ?? "",
        statusFlag: answer?.statusFlag ?? "blank",
        lastSavedAt: answer?.lastSavedAt ?? "",
        clientUpdatedAt: answer?.clientUpdatedAt ?? "",
        localValue: getInitialAnswerValue(problem, answer),
      });
    }

    return nextAnswers;
  }

  function applyPageData(data: ArenaPageData, options: ApplyPageDataOptions = {}) {
    const previousAttemptId = activeAttemptIdRef.current;
    const nextAttemptId = data.activeAttempt?.id ?? null;
    const sameActiveAttempt = Boolean(nextAttemptId && previousAttemptId === nextAttemptId);
    const attemptTransitioned = previousAttemptId !== null && previousAttemptId !== nextAttemptId;
    const preservePending = Boolean(options.preservePending && sameActiveAttempt);
    const nextAnswers = buildRuntimeAnswers(data);
    let reconcileOutcome: "matched" | "conflict" | null = null;

    if (nextAttemptId && data.activeAttempt) {
      for (const serverEntry of data.activeAttempt.answers) {
        recordAnswerTimestampFloor(
          nextAttemptId,
          serverEntry.competitionProblemId,
          serverEntry.clientUpdatedAt,
          serverEntry.lastSavedAt,
        );
      }
    }

    if (!options.fromRefresh) {
      lastAppliedRefreshSeqRef.current = ++refreshSeqRef.current;
    }

    if (!sameActiveAttempt) {
      competitionEndHandledAttemptRef.current = null;
      competitionEndInFlightAttemptRef.current = null;
      setCompetitionEndFinalization("idle");
    }

    if (!preservePending) {
      clearPendingSaves();
      clearAnswerConflicts();
      if (nextAttemptId) {
        for (const problem of data.problems) {
          bumpAnswerRevision(nextAttemptId, problem.competitionProblemId);
        }
      }
    } else {
      const reconcilePending = options.reconcilePending;
      let conflictsChanged = false;

      for (const [conflictProblemId, conflict] of Array.from(answerConflictsRef.current.entries())) {
        if (conflict.attemptId !== nextAttemptId) {
          answerConflictsRef.current.delete(conflictProblemId);
          conflictsChanged = true;
        }
      }

      // Preserve any already-committed local save that is strictly newer than this snapshot.
      for (const [problemId, snapshotAnswer] of nextAnswers.entries()) {
        if (answerConflictsRef.current.has(problemId)) {
          continue;
        }
        const isReconcilingCurrentRevision = Boolean(
          reconcilePending &&
            nextAttemptId &&
            problemId === reconcilePending.problemId &&
            nextAttemptId === reconcilePending.attemptId &&
            answerRevisionRef.current.get(getAnswerRevisionKey(nextAttemptId, problemId)) ===
              reconcilePending.revision,
        );
        if (isReconcilingCurrentRevision) {
          continue;
        }
        const previousAnswer = answersRef.current.get(problemId);
        if (!previousAnswer || previousAnswer.attemptId !== nextAttemptId || !previousAnswer.lastSavedAt) {
          continue;
        }
        const prevMs = previousAnswer.clientUpdatedAt
          ? Date.parse(previousAnswer.clientUpdatedAt)
          : Number.NaN;
        const snapMs = snapshotAnswer.clientUpdatedAt
          ? Date.parse(snapshotAnswer.clientUpdatedAt)
          : Number.NaN;
        if (!Number.isNaN(prevMs) && (Number.isNaN(snapMs) || prevMs > snapMs)) {
          nextAnswers.set(problemId, previousAnswer);
        }
      }

      // Refresh existing unresolved conflicts with the latest server version while keeping the retained draft separate.
      for (const [problemId] of Array.from(answerConflictsRef.current.entries())) {
        const previousDraft = answersRef.current.get(problemId);
        const freshServer = nextAnswers.get(problemId);
        if (!nextAttemptId || !freshServer || !previousDraft || previousDraft.attemptId !== nextAttemptId) {
          answerConflictsRef.current.delete(problemId);
          conflictsChanged = true;
          continue;
        }
        if (
          freshServer.lastSavedAt &&
          freshServer.localValue === previousDraft.localValue &&
          freshServer.statusFlag === previousDraft.statusFlag
        ) {
          answerConflictsRef.current.delete(problemId);
          conflictsChanged = true;
          continue;
        }
        answerConflictsRef.current.set(problemId, {
          attemptId: nextAttemptId,
          problemId,
          serverAnswer: { ...freshServer },
        });
        conflictsChanged = true;
        nextAnswers.set(problemId, {
          ...previousDraft,
          clientUpdatedAt: freshServer.clientUpdatedAt || previousDraft.clientUpdatedAt,
        });
      }

      for (const [problemId, pending] of Array.from(pendingSavesRef.current.entries())) {
        if (pending.attemptId !== nextAttemptId) {
          if (pending.timeoutId !== null) {
            window.clearTimeout(pending.timeoutId);
          }
          pendingSavesRef.current.delete(problemId);
          continue;
        }

        if (
          reconcilePending &&
          problemId === reconcilePending.problemId &&
          pending.attemptId === reconcilePending.attemptId &&
          pending.revision === reconcilePending.revision
        ) {
          const serverAnswer = nextAnswers.get(problemId);
          const serverMatchesDraft = Boolean(
            serverAnswer &&
              serverAnswer.lastSavedAt &&
              serverAnswer.localValue === reconcilePending.expectedValue &&
              serverAnswer.statusFlag === reconcilePending.expectedStatusFlag,
          );
          if (serverMatchesDraft) {
            if (pending.timeoutId !== null) {
              window.clearTimeout(pending.timeoutId);
            }
            pendingSavesRef.current.delete(problemId);
            if (answerConflictsRef.current.delete(problemId)) {
              conflictsChanged = true;
            }
            reconcileOutcome = "matched";
            continue;
          }
          if (nextAttemptId && serverAnswer) {
            answerConflictsRef.current.set(problemId, {
              attemptId: nextAttemptId,
              problemId,
              serverAnswer: { ...serverAnswer },
            });
            conflictsChanged = true;
            if (pending.timeoutId !== null) {
              window.clearTimeout(pending.timeoutId);
            }
            pendingSavesRef.current.delete(problemId);
          }
          reconcileOutcome = "conflict";
        }

        const existing = nextAnswers.get(problemId);
        const problem = data.problems.find((entry) => entry.competitionProblemId === problemId);
        if (!existing || !problem) {
          continue;
        }

        nextAnswers.set(problemId, {
          ...existing,
          answerLatex:
            problem.type === "numeric" || problem.type === "identification"
              ? pending.value
              : existing.answerLatex,
          answerTextNormalized:
            problem.type === "numeric" || problem.type === "identification"
              ? existing.answerTextNormalized
              : pending.value,
          statusFlag: pending.statusFlag,
          clientUpdatedAt:
            reconcileOutcome === "conflict" && problemId === reconcilePending?.problemId
              ? existing.clientUpdatedAt
              : pending.clientUpdatedAt,
          localValue: pending.value,
        });
      }

      if (conflictsChanged) {
        setAnswerConflictsState(new Map(answerConflictsRef.current));
      }
    }

    activeAttemptIdRef.current = nextAttemptId;
    answersRef.current = nextAnswers;
    setAnswersState(new Map(nextAnswers));
    setPageData(data);
    setSelectedProblemId((current) =>
      data.problems.some((problem) => problem.competitionProblemId === current)
        ? current
        : data.problems[0]?.competitionProblemId ?? "",
    );
    setRemainingSeconds(data.activeAttempt?.remainingSeconds ?? 0);

    if (options.resetRequest || attemptTransitioned) {
      setRequestState("idle");
      setRequestMessage(null);
    }

    return reconcileOutcome;
  }

  const applyInitialData = useEffectEvent(applyPageData);

  useEffect(() => {
    applyInitialData(initialData, {
      preservePending: false,
      resetRequest: true,
    });
  }, [initialData]);

  useEffect(() => {
    isUnmountedRef.current = false;
    const pendingSaves = pendingSavesRef.current;
    return () => {
      isUnmountedRef.current = true;
      for (const pending of pendingSaves.values()) {
        if (pending.timeoutId !== null) {
          window.clearTimeout(pending.timeoutId);
          pending.timeoutId = null;
        }
      }
    };
  }, []);

  async function refreshState(options?: ApplyPageDataOptions): Promise<boolean> {
    if (isUnmountedRef.current) {
      return false;
    }

    const requestSeq = ++refreshSeqRef.current;
    setConnectionState("syncing");
    try {
      const response = await fetch(
        `/api/mathlete/competition/${pageData.competition.id}/state`,
        {
          method: "GET",
          cache: "no-store",
        },
      );

      if (isUnmountedRef.current) {
        return false;
      }

      if (!response.ok) {
        if (requestSeq >= lastAppliedRefreshSeqRef.current) {
          setConnectionState("offline");
        }
        return false;
      }

      const payload = await readJson<{ data: ArenaPageData }>(response);
      if (isUnmountedRef.current) {
        return false;
      }

      if (requestSeq < lastAppliedRefreshSeqRef.current) {
        if (options?.reconcilePending) {
          const { attemptId, problemId, revision } = options.reconcilePending;
          const currentPending = pendingSavesRef.current.get(problemId);
          const stillNeedsReconcile = Boolean(
            currentPending &&
              currentPending.attemptId === attemptId &&
              currentPending.revision === revision,
          );
          if (stillNeedsReconcile) {
            if (!options.reconcileRetry) {
              return refreshState({
                preservePending: true,
                reconcilePending: options.reconcilePending,
                reconcileRetry: true,
              });
            }
            return false;
          }
        }
        return true;
      }

      lastAppliedRefreshSeqRef.current = requestSeq;
      const reconcileOutcome = applyPageData(payload.data, {
        preservePending: options?.preservePending ?? true,
        resetRequest: options?.resetRequest,
        fromRefresh: true,
        reconcilePending: options?.reconcilePending,
      });
      setConnectionState("live");
      if (options?.reconcilePending) {
        return reconcileOutcome === "matched";
      }
      return true;
    } catch {
      if (!isUnmountedRef.current && requestSeq >= lastAppliedRefreshSeqRef.current) {
        setConnectionState("offline");
      }
      return false;
    }
  }

  const refreshStateFromEffect = useEffectEvent(refreshState);

  async function closeIntervalForAttempt(competitionId: string, attemptId: string) {
    await fetch(`/api/mathlete/competition/${competitionId}/close`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        attemptId,
      }),
      keepalive: true,
    });
  }

  async function flushSave(problemId: string, options?: FlushSaveOptions): Promise<SaveFlushResult> {
    const pending = pendingSavesRef.current.get(problemId);
    if (!pending) {
      return { ok: true };
    }
    if (options?.attemptId && pending.attemptId !== options.attemptId) {
      return { ok: true };
    }

    if (pending.timeoutId !== null) {
      window.clearTimeout(pending.timeoutId);
      pending.timeoutId = null;
    }

    const {
      competitionId,
      attemptId,
      problemType,
      revision,
      clientUpdatedAt,
      value,
      statusFlag,
    } = pending;

    const existingInFlight = Array.from(inFlightSavesRef.current).find(
      (entry) =>
        entry.attemptId === attemptId &&
        entry.problemId === problemId &&
        entry.revision === revision,
    );
    if (existingInFlight) {
      return existingInFlight.promise;
    }

    const revisionKey = getAnswerRevisionKey(attemptId, problemId);
    const savePromise: Promise<SaveFlushResult> = (async () => {
      try {
        const response = await fetch(`/api/mathlete/competition/${competitionId}/answer`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            attemptId,
            competitionProblemId: problemId,
            problemType,
            rawValue: value,
            statusFlag,
            clientUpdatedAt,
          } satisfies Omit<SaveArenaAnswerInput, "actorUserId">),
          keepalive: options?.keepalive,
        });

        const payload = await readJsonOrEmpty<{
          code?: string;
          message?: string;
          machineCode?: string;
          data?: { lastSavedAt?: string | null };
        }>(response);

        const isSameAttempt = activeAttemptIdRef.current === attemptId;
        const isLatestRevision = answerRevisionRef.current.get(revisionKey) === revision;

        if (payload.machineCode === "answer_write_conflict") {
          if (!isSameAttempt || !isLatestRevision) {
            return { ok: true, stale: true };
          }

          if (options?.keepalive) {
            // Do not drop an unconfirmed draft without reading server truth.
            return {
              ok: false,
              message:
                payload.message ??
                "Your answer could not be confirmed due to a version conflict.",
            };
          }

          const matchedServer = await refreshState({
            preservePending: true,
            reconcilePending: {
              attemptId,
              problemId,
              revision,
              expectedValue: value,
              expectedStatusFlag: statusFlag,
            },
          });

          const supersededDuringRefresh =
            activeAttemptIdRef.current === attemptId &&
            answerRevisionRef.current.get(revisionKey) !== revision;
          if (supersededDuringRefresh || activeAttemptIdRef.current !== attemptId) {
            return { ok: true, stale: true };
          }

          if (matchedServer) {
            return { ok: true };
          }

          const unresolvedConflict = answerConflictsRef.current.get(problemId);
          const stillPending = pendingSavesRef.current.get(problemId);
          if (
            (unresolvedConflict && unresolvedConflict.attemptId === attemptId) ||
            (stillPending && stillPending.attemptId === attemptId && stillPending.revision === revision)
          ) {
            const conflictMessage =
              "Your draft differs from a newer saved answer on the server. Choose whether to save your answer or use the server answer before continuing.";
            setRequestState("error");
            setRequestMessage(conflictMessage);
            return {
              ok: false,
              message: conflictMessage,
            };
          }

          return {
            ok: false,
            message:
              payload.message ??
              "Could not reconcile your answer with the server. Check your connection and try again.",
          };
        }

        if (!response.ok) {
          if (isSameAttempt && !isLatestRevision) {
            return { ok: true, stale: true };
          }

          if (isSameAttempt && !options?.keepalive && !isUnmountedRef.current) {
            await refreshState({
              preservePending: true,
            });
            const supersededDuringRefresh =
              activeAttemptIdRef.current === attemptId &&
              answerRevisionRef.current.get(revisionKey) !== revision;
            if (supersededDuringRefresh) {
              return { ok: true, stale: true };
            }
          }

          return {
            ok: false,
            message: payload.message ?? "Could not save your answer. Please try again.",
          };
        }

        if (!isSameAttempt || !isLatestRevision) {
          return { ok: true, stale: true };
        }

        const currentPending = pendingSavesRef.current.get(problemId);
        if (
          currentPending &&
          currentPending.attemptId === attemptId &&
          currentPending.revision === revision
        ) {
          if (currentPending.timeoutId !== null) {
            window.clearTimeout(currentPending.timeoutId);
          }
          pendingSavesRef.current.delete(problemId);
        }

        recordAnswerTimestampFloor(attemptId, problemId, clientUpdatedAt, payload.data?.lastSavedAt);
        deleteAnswerConflict(problemId);

        const nextAnswers = new Map(answersRef.current);
        const existing = nextAnswers.get(problemId);
        if (existing) {
          nextAnswers.set(problemId, {
            ...existing,
            attemptId,
            answerLatex:
              problemType === "numeric" || problemType === "identification"
                ? value
                : existing.answerLatex,
            answerTextNormalized:
              problemType === "numeric" || problemType === "identification"
                ? existing.answerTextNormalized
                : value,
            statusFlag,
            lastSavedAt: payload.data?.lastSavedAt ?? existing.lastSavedAt,
            clientUpdatedAt,
            localValue: value,
          });
          answersRef.current = nextAnswers;
          setAnswersState(new Map(nextAnswers));
        }

        return { ok: true };
      } catch {
        const isSameAttempt = activeAttemptIdRef.current === attemptId;
        const isLatestRevision = answerRevisionRef.current.get(revisionKey) === revision;
        if (isSameAttempt && !isLatestRevision) {
          return { ok: true, stale: true };
        }

        if (isSameAttempt) {
          setConnectionState("offline");
        }
        return {
          ok: false,
          message: "Could not save your answer. Check your connection and try again.",
        };
      }
    })();

    const inFlightEntry: InFlightSave = {
      attemptId,
      problemId,
      revision,
      promise: savePromise,
    };
    inFlightSavesRef.current.add(inFlightEntry);
    try {
      return await savePromise;
    } finally {
      inFlightSavesRef.current.delete(inFlightEntry);
    }
  }

  async function flushAllSaves(options?: FlushSaveOptions): Promise<FlushAllSavesResult> {
    const targetAttemptId = options?.attemptId ?? activeAttemptIdRef.current;
    if (!targetAttemptId) {
      return { ok: true, errorMessage: null };
    }

    const problemErrors = new Map<string, string>();
    const attemptedRevisions = new Map<string, number>();

    while (true) {
      const pendingEntries = Array.from(pendingSavesRef.current.entries()).filter(
        ([problemId, pending]) =>
          pending.attemptId === targetAttemptId &&
          attemptedRevisions.get(problemId) !== pending.revision,
      );

      if (pendingEntries.length === 0) {
        break;
      }

      for (const [problemId] of pendingEntries) {
        const currentPending = pendingSavesRef.current.get(problemId);
        if (
          !currentPending ||
          currentPending.attemptId !== targetAttemptId ||
          attemptedRevisions.get(problemId) === currentPending.revision
        ) {
          continue;
        }

        attemptedRevisions.set(problemId, currentPending.revision);
        const result = await flushSave(problemId, {
          ...options,
          attemptId: targetAttemptId,
        });
        if (result.ok) {
          problemErrors.delete(problemId);
        } else {
          problemErrors.set(problemId, result.message);
        }
      }
    }

    const remainingInFlight = Array.from(inFlightSavesRef.current).filter(
      (entry) => entry.attemptId === targetAttemptId,
    );
    if (remainingInFlight.length > 0) {
      const settled = await Promise.all(remainingInFlight.map((entry) => entry.promise));
      for (let i = 0; i < settled.length; i += 1) {
        const entry = remainingInFlight[i];
        const result = settled[i];
        const latestRevision = answerRevisionRef.current.get(
          getAnswerRevisionKey(entry.attemptId, entry.problemId),
        );
        const isSuperseded = latestRevision !== undefined && latestRevision !== entry.revision;
        if (!result.ok && !isSuperseded && !problemErrors.has(entry.problemId)) {
          problemErrors.set(entry.problemId, result.message);
        }
      }
    }

    const firstErrorMessage = problemErrors.values().next().value ?? null;
    if (firstErrorMessage) {
      return { ok: false, errorMessage: firstErrorMessage };
    }

    const unresolvedConflict = Array.from(answerConflictsRef.current.values()).find(
      (conflict) => conflict.attemptId === targetAttemptId,
    );
    if (unresolvedConflict) {
      return {
        ok: false,
        errorMessage:
          "Your draft differs from a newer saved answer on the server. Choose whether to save your answer or use the server answer before continuing.",
      };
    }

    const hasRemainingPending = Array.from(pendingSavesRef.current.values()).some(
      (pending) => pending.attemptId === targetAttemptId,
    );
    if (hasRemainingPending) {
      return {
        ok: false,
        errorMessage: "Some answers have not finished saving yet. Please try again.",
      };
    }

    return { ok: true, errorMessage: null };
  }

  async function flushAllSavesBestEffort(options?: FlushSaveOptions) {
    try {
      await flushAllSaves(options);
    } catch {
      // Best-effort callers (unload, expiry, question navigation) never surface unhandled rejections.
    }
  }

  const refreshExpiredAttempt = useEffectEvent(async () => {
    const attemptId = pageData.activeAttempt?.id;
    try {
      await flushAllSavesBestEffort({ attemptId });
    } finally {
      if (!isUnmountedRef.current && (!attemptId || activeAttemptIdRef.current === attemptId)) {
        await refreshState({ preservePending: false });
      }
    }
  });

  const flushAndCloseInterval = useEffectEvent(async () => {
    const attemptId = pageData.activeAttempt?.id;
    const competitionId = pageData.competition.id;
    if (!attemptId) {
      return;
    }

    const existingClose = closingIntervalRef.current.get(attemptId);
    if (existingClose) {
      return existingClose;
    }

    const closePromise = (async () => {
      try {
        await flushAllSavesBestEffort({
          attemptId,
          keepalive: true,
        });
      } finally {
        try {
          await closeIntervalForAttempt(competitionId, attemptId);
        } catch {
          // Ignore unload/offline close errors.
        }
      }
    })();

    closingIntervalRef.current.set(attemptId, closePromise);
    try {
      await closePromise;
    } finally {
      if (closingIntervalRef.current.get(attemptId) === closePromise) {
        closingIntervalRef.current.delete(attemptId);
      }
    }
  });

  async function runCompetitionEndFinalization() {
    const attemptId = pageData.activeAttempt?.id;
    const competitionId = pageData.competition.id;
    if (!attemptId) {
      return;
    }
    if (
      competitionEndInFlightAttemptRef.current === attemptId ||
      competitionEndFinalization === "submitted"
    ) {
      return;
    }

    competitionEndInFlightAttemptRef.current = attemptId;
    setCompetitionEndFinalization("submitting");
    setRequestState("pending");
    setRequestMessage(null);

    try {
      const flushResult = await flushAllSaves({ attemptId });
      if (activeAttemptIdRef.current !== attemptId) {
        return;
      }
      if (!flushResult.ok) {
        setCompetitionEndFinalization("error");
        setRequestState("error");
        setRequestMessage(
          flushResult.errorMessage ??
            "Competition ended, but pending answers could not be saved before automatic submission.",
        );
        return;
      }

      const response = await fetch(`/api/mathlete/competition/${competitionId}/submit`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          attemptId,
        }),
      });
      const payload = await readJson<SubmitAttemptResponse>(response);
      if (activeAttemptIdRef.current !== attemptId) {
        return;
      }

      if (!response.ok) {
        setCompetitionEndFinalization("error");
        setRequestState("error");
        setRequestMessage(payload.message ?? "Competition ended, but automatic submission failed.");
        return;
      }

      const submittedAttemptId = payload.data?.attempt?.id ?? attemptId;
      setCompetitionEndFinalization("submitted");
      setRequestState("idle");
      setRequestMessage(null);
      router.push(getFinalSubmissionPath(competitionId, submittedAttemptId));
    } catch {
      if (activeAttemptIdRef.current !== attemptId) {
        return;
      }
      setCompetitionEndFinalization("error");
      setRequestState("error");
      setRequestMessage("Competition ended, but automatic submission failed. Check connection and try again.");
    } finally {
      if (competitionEndInFlightAttemptRef.current === attemptId) {
        competitionEndInFlightAttemptRef.current = null;
      }
    }
  }

  const finalizeEndedCompetition = useEffectEvent(runCompetitionEndFinalization);

  const activeAttemptId = pageData.activeAttempt?.id ?? null;
  const competitionHasEnded =
    pageData.competition.status === "ended" || pageData.competition.status === "archived";
  const latestAttempt = pageData.latestAttempt;
  const shouldOpenFinalSubmissionPage =
    !activeAttemptId &&
    latestAttempt?.status !== "disqualified" &&
    isTerminalAttemptStatus(latestAttempt?.status) &&
    (competitionHasEnded || latestAttempt?.status === "auto_submitted");
  const useFinalMinutePolling = remainingSeconds <= 60;

  useEffect(() => {
    if (!latestAttempt || !shouldOpenFinalSubmissionPage) {
      return;
    }

    router.replace(getFinalSubmissionPath(pageData.competition.id, latestAttempt.id));
  }, [
    latestAttempt,
    pageData.competition.id,
    router,
    shouldOpenFinalSubmissionPage,
  ]);

  useEffect(() => {
    if (!activeAttemptId) {
      return;
    }

    const intervalId = window.setInterval(() => {
      setRemainingSeconds((current) => Math.max(0, current - 1));
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [activeAttemptId]);

  useEffect(() => {
    setTimerAnnouncement(getTimerAnnouncementText(remainingSeconds));
  }, [remainingSeconds]);

  useEffect(() => {
    if (!activeAttemptId) {
      expiryHandledAttemptRef.current = null;
      return;
    }

    if (remainingSeconds > 0) {
      return;
    }

    if (expiryHandledAttemptRef.current === activeAttemptId) {
      return;
    }

    expiryHandledAttemptRef.current = activeAttemptId;
    void refreshExpiredAttempt();
  }, [activeAttemptId, remainingSeconds]);

  useEffect(() => {
    if (!activeAttemptId || !competitionHasEnded) {
      if (!activeAttemptId) {
        competitionEndHandledAttemptRef.current = null;
        setCompetitionEndFinalization("idle");
      }
      return;
    }

    if (competitionEndHandledAttemptRef.current === activeAttemptId) {
      return;
    }

    competitionEndHandledAttemptRef.current = activeAttemptId;
    void finalizeEndedCompetition();
  }, [activeAttemptId, competitionHasEnded]);

  useEffect(() => {
    if (!activeAttemptId) {
      return;
    }

    const refresh = () => {
      void refreshStateFromEffect();
    };

    const visibilityHandler = () => {
      if (document.visibilityState === "visible") {
        setConnectionState("syncing");
        void refreshStateFromEffect();
      } else {
        void flushAndCloseInterval();
      }
    };

    const offlineHandler = () => setConnectionState("offline");
    const onlineHandler = () => {
      setConnectionState("syncing");
      void refreshStateFromEffect();
    };

    const pollIntervalId = window.setInterval(() => {
      void refreshStateFromEffect();
    }, useFinalMinutePolling ? 5000 : 10000);
    const pagehideHandler = () => {
      void flushAndCloseInterval();
    };

    window.addEventListener("focus", refresh);
    window.addEventListener("online", onlineHandler);
    window.addEventListener("offline", offlineHandler);
    window.addEventListener("pagehide", pagehideHandler);
    document.addEventListener("visibilitychange", visibilityHandler);

    return () => {
      window.clearInterval(pollIntervalId);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", onlineHandler);
      window.removeEventListener("offline", offlineHandler);
      window.removeEventListener("pagehide", pagehideHandler);
      document.removeEventListener("visibilitychange", visibilityHandler);
    };
  }, [activeAttemptId, useFinalMinutePolling]);

  useEffect(() => {
    if (!activeAttemptId || pageData.competition.format !== "team") {
      return;
    }

    const client = createBrowserClient();
    const answerChannel = client
      .channel(`arena-answer-sync-${activeAttemptId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "attempt_answers",
          filter: `attempt_id=eq.${activeAttemptId}`,
        },
        (payload) => {
          const next = payload.new as Record<string, unknown>;
          const problemId = typeof next.competition_problem_id === "string" ? next.competition_problem_id : "";
          if (!problemId) {
            return;
          }

          const existing = answersRef.current.get(problemId);
          const nextAnswer: RuntimeAnswer = {
            id: typeof next.id === "string" ? next.id : existing?.id ?? `blank-${problemId}`,
            attemptId:
              typeof next.attempt_id === "string" ? next.attempt_id : existing?.attemptId ?? "",
            competitionProblemId: problemId,
            answerLatex:
              typeof next.answer_latex === "string" ? next.answer_latex : existing?.answerLatex ?? "",
            answerTextNormalized:
              typeof next.answer_text_normalized === "string"
                ? next.answer_text_normalized
                : existing?.answerTextNormalized ?? "",
            statusFlag:
              typeof next.status_flag === "string"
                ? (next.status_flag as AnswerStatusFlag)
                : existing?.statusFlag ?? "blank",
            lastSavedAt:
              typeof next.last_saved_at === "string" ? next.last_saved_at : existing?.lastSavedAt ?? "",
            clientUpdatedAt:
              typeof next.client_updated_at === "string"
                ? next.client_updated_at
                : existing?.clientUpdatedAt ?? "",
            localValue:
              existing?.localValue ??
              (typeof next.answer_latex === "string"
                ? next.answer_latex
                : typeof next.answer_text_normalized === "string"
                  ? next.answer_text_normalized
                  : ""),
          };

          const cloned = new Map(answersRef.current);
          cloned.set(problemId, nextAnswer);
          answersRef.current = cloned;
          setAnswersState(new Map(cloned));
        },
      )
      .subscribe();

    const attemptChannel = client
      .channel(`arena-attempt-sync-${activeAttemptId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "competition_attempts",
          filter: `id=eq.${activeAttemptId}`,
        },
        (payload) => {
          const next = payload.new as Record<string, unknown>;
          if (typeof next.status === "string" && next.status !== "in_progress") {
            void refreshStateFromEffect();
          }
        },
      )
      .subscribe();

    return () => {
      void client.removeChannel(answerChannel);
      void client.removeChannel(attemptChannel);
    };
  }, [activeAttemptId, pageData.competition.format]);

  async function startOrResumeAttempt() {
    const isOpenDirectEntry = pageData.competition.type === "open";
    if (!pageData.registration && !isOpenDirectEntry) {
      return;
    }

    setRequestState("pending");
    setRequestMessage(null);

    const endpoint = pageData.activeAttempt ? "resume" : "start";
    const response = await fetch(`/api/mathlete/competition/${pageData.competition.id}/${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        registrationId: pageData.registration?.id ?? null,
        attemptId: pageData.activeAttempt?.id ?? null,
      }),
    });

    const payload = await readJson<{ code?: string; message?: string; data?: ArenaPageData }>(response);
    if (!response.ok || !payload.data) {
      setRequestState("error");
      setRequestMessage(payload.message ?? "Attempt start failed.");
      return;
    }

    applyPageData(payload.data, {
      preservePending: false,
      resetRequest: true,
    });
  }

  async function openReviewPage() {
    const attemptId = pageData.activeAttempt?.id;
    const competitionId = pageData.competition.id;
    if (!attemptId) {
      return;
    }

    setRequestState("pending");
    setRequestMessage(null);

    const flushResult = await flushAllSaves({ attemptId });
    if (activeAttemptIdRef.current !== attemptId) {
      return;
    }
    if (!flushResult.ok) {
      setRequestState("error");
      setRequestMessage(
        flushResult.errorMessage ??
          "Could not save all answers. Stay on this page, check your connection, and try again.",
      );
      return;
    }

    setRequestState("idle");
    setRequestMessage(null);
    router.push(`/mathlete/competition/${competitionId}/review?attemptId=${attemptId}`);
  }

  async function withdrawRegistration() {
    if (!pageData.registration || pageData.activeAttempt || pageData.latestAttempt || withdrawPending) {
      return;
    }

    setWithdrawPending(true);
    setRequestState("pending");
    setRequestMessage(null);

    try {
      const response = await fetch("/api/mathlete/competition/withdraw", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          registrationId: pageData.registration.id,
          competitionId: pageData.competition.id,
          statusReason: pageData.registration.teamId ? "team_withdrew" : "participant_withdrew",
          requestIdempotencyToken: createIdempotencyToken(),
        }),
      });

      const payload = await readJson<{ tone?: string; message?: string }>(response);
      const message = payload.message ?? "Withdrawal failed.";

      if (!response.ok || payload.tone === "error") {
        setRequestState("error");
        setRequestMessage(message);
        return;
      }

      setWithdrawDialogOpen(false);
      setRequestState("idle");
      setRequestMessage(message);
      await refreshState({
        preservePending: false,
        resetRequest: false,
      });
      router.refresh();
    } catch {
      setRequestState("error");
      setRequestMessage("Withdrawal failed.");
    } finally {
      setWithdrawPending(false);
    }
  }

  function queueSave(
    problem: ArenaProblem,
    value: string,
    statusFlag: AnswerStatusFlag,
    attemptId: string,
    revision: number,
    existingClientUpdatedAt?: string,
  ) {
    const current = pendingSavesRef.current.get(problem.competitionProblemId);
    if (current && current.timeoutId !== null) {
      window.clearTimeout(current.timeoutId);
    }

    const clientUpdatedAt = nextMonotonicClientUpdatedAt(
      attemptId,
      problem.competitionProblemId,
      existingClientUpdatedAt,
    );
    const timeoutId = window.setTimeout(() => {
      void flushSave(problem.competitionProblemId, { attemptId }).catch(() => undefined);
    }, 600);

    pendingSavesRef.current.set(problem.competitionProblemId, {
      competitionId: pageData.competition.id,
      attemptId,
      problemType: problem.type,
      revision,
      clientUpdatedAt,
      value,
      statusFlag,
      timeoutId,
    });
  }

  function updateAnswer(problem: ArenaProblem, value: string, explicitStatusFlag?: AnswerStatusFlag) {
    const existing = answersRef.current.get(problem.competitionProblemId);
    const conflict = answerConflictsRef.current.get(problem.competitionProblemId);
    const attemptId = pageData.activeAttempt?.id ?? "";
    const nextStatusFlag = resolvePersistedAnswerStatusFlag(
      problem.type,
      value,
      explicitStatusFlag,
    );
    if (conflict && conflict.attemptId === attemptId) {
      recordAnswerTimestampFloor(
        attemptId,
        problem.competitionProblemId,
        conflict.serverAnswer.clientUpdatedAt,
        conflict.serverAnswer.lastSavedAt,
      );
      deleteAnswerConflict(problem.competitionProblemId);
    }
    const nextAnswers = new Map(answersRef.current);
    nextAnswers.set(problem.competitionProblemId, {
      id: existing?.id ?? `blank-${problem.competitionProblemId}`,
      attemptId: existing?.attemptId || attemptId,
      competitionProblemId: problem.competitionProblemId,
      answerLatex: problem.type === "numeric" || problem.type === "identification" ? value : "",
      answerTextNormalized:
        problem.type === "numeric" || problem.type === "identification" ? existing?.answerTextNormalized ?? "" : value,
      statusFlag: nextStatusFlag,
      lastSavedAt: existing?.lastSavedAt ?? "",
      clientUpdatedAt: conflict?.serverAnswer.clientUpdatedAt || existing?.clientUpdatedAt || "",
      localValue: value,
    });

    answersRef.current = nextAnswers;
    setAnswersState(new Map(nextAnswers));
    if (!attemptId) {
      return;
    }
    const revision = bumpAnswerRevision(attemptId, problem.competitionProblemId);
    queueSave(
      problem,
      value,
      nextStatusFlag,
      attemptId,
      revision,
      conflict?.serverAnswer.clientUpdatedAt || existing?.clientUpdatedAt,
    );
  }

  async function resolveConflictKeepLocal(problem: ArenaProblem) {
    const attemptId = pageData.activeAttempt?.id;
    const conflict = answerConflictsRef.current.get(problem.competitionProblemId);
    const currentDraft = answersRef.current.get(problem.competitionProblemId);
    if (!attemptId || !conflict || conflict.attemptId !== attemptId || !currentDraft) {
      return;
    }

    recordAnswerTimestampFloor(
      attemptId,
      problem.competitionProblemId,
      conflict.serverAnswer.clientUpdatedAt,
      conflict.serverAnswer.lastSavedAt,
    );
    deleteAnswerConflict(problem.competitionProblemId);
    const revision = bumpAnswerRevision(attemptId, problem.competitionProblemId);
    queueSave(
      problem,
      currentDraft.localValue,
      currentDraft.statusFlag,
      attemptId,
      revision,
      conflict.serverAnswer.clientUpdatedAt,
    );
    setRequestState("pending");
    setRequestMessage(null);
    const result = await flushSave(problem.competitionProblemId, { attemptId });
    if (activeAttemptIdRef.current !== attemptId) {
      return;
    }
    if (!result.ok) {
      setRequestState("error");
      setRequestMessage(result.message);
      return;
    }
    if (answerConflictsRef.current.size === 0) {
      setRequestState("idle");
      setRequestMessage(null);
      if (
        competitionHasEnded &&
        competitionEndFinalization === "error" &&
        activeAttemptIdRef.current === attemptId
      ) {
        void runCompetitionEndFinalization();
      }
    }
  }

  function resolveConflictKeepServer(problem: ArenaProblem) {
    const attemptId = pageData.activeAttempt?.id;
    const conflict = answerConflictsRef.current.get(problem.competitionProblemId);
    if (!attemptId || !conflict || conflict.attemptId !== attemptId) {
      return;
    }

    const pending = pendingSavesRef.current.get(problem.competitionProblemId);
    if (pending && pending.attemptId === attemptId) {
      if (pending.timeoutId !== null) {
        window.clearTimeout(pending.timeoutId);
      }
      pendingSavesRef.current.delete(problem.competitionProblemId);
    }
    recordAnswerTimestampFloor(
      attemptId,
      problem.competitionProblemId,
      conflict.serverAnswer.clientUpdatedAt,
      conflict.serverAnswer.lastSavedAt,
    );
    deleteAnswerConflict(problem.competitionProblemId);
    bumpAnswerRevision(attemptId, problem.competitionProblemId);

    const nextAnswers = new Map(answersRef.current);
    nextAnswers.set(problem.competitionProblemId, { ...conflict.serverAnswer });
    answersRef.current = nextAnswers;
    setAnswersState(new Map(nextAnswers));
    if (answerConflictsRef.current.size === 0) {
      setRequestState("idle");
      setRequestMessage(null);
      if (
        competitionHasEnded &&
        competitionEndFinalization === "error" &&
        activeAttemptIdRef.current === attemptId
      ) {
        void runCompetitionEndFinalization();
      }
    }
  }

  const answers = answersState;
  const selectedProblem =
    pageData.problems.find((problem) => problem.competitionProblemId === selectedProblemId) ??
    pageData.problems[0] ??
    null;
  const selectedAnswer = selectedProblem
    ? answers.get(selectedProblem.competitionProblemId)
    : undefined;
  const selectedConflict = selectedProblem
    ? answerConflictsState.get(selectedProblem.competitionProblemId)
    : undefined;
  const otherConflicts = Array.from(answerConflictsState.values()).filter(
    (conflict) =>
      conflict.attemptId === pageData.activeAttempt?.id &&
      conflict.problemId !== selectedProblem?.competitionProblemId,
  );
  const canStart = Boolean(
    pageData.attemptsRemaining > 0 &&
      ((pageData.registration?.status === "registered" && pageData.registration.actorCanStart) ||
        (pageData.competition.type === "open" && !pageData.registration)),
  );
  const safeExamBrowserRequired = pageData.competition.safeExamBrowserMode === "required";
  const safeExamBrowserConfigHref = `/api/mathlete/competition/${pageData.competition.id}/safe-exam-browser-config`;
  const canWrite = Boolean(
    pageData.registration?.actorCanWrite &&
      pageData.activeAttempt &&
      !competitionHasEnded &&
      competitionEndFinalization === "idle",
  );
  const canWithdraw = Boolean(
    pageData.registration?.status === "registered" && !pageData.activeAttempt && !pageData.latestAttempt,
  );
  const selectedProblemIndex = selectedProblem
    ? pageData.problems.findIndex((problem) => problem.competitionProblemId === selectedProblem.competitionProblemId)
    : -1;
  const selectedStatus = selectedAnswer?.statusFlag ?? "blank";
  const terminalAttemptNotice = getAttemptTerminalNotice(pageData.latestAttempt?.status);
  const selectedProblemTitle = selectedProblem
    ? `Problem #${selectedProblem.orderIndex}`
    : "Problem";
  const entryLabel = pageData.registration?.teamName
    ? pageData.registration.teamName
    : pageData.registration
      ? "Individual"
      : "Open access";

  return (
    <div
      className={cn(
        "min-h-screen bg-[#fafafb] px-4 py-6 font-['Poppins'] text-[#1a1e2e] sm:px-6 lg:px-10",
        pageData.mode === "arena_runtime" ? "arena-runtime-focus" : "",
      )}
    >
      <TabSwitchWarningObserver
        isActive={!!pageData.activeAttempt && pageData.activeAttempt.status === "in_progress"}
        onWarning={() => setTabSwitchWarningOpen(true)}
      />
      <TabSwitchWarningOverlay
        open={tabSwitchWarningOpen}
        onAcknowledge={() => setTabSwitchWarningOpen(false)}
      />
      {pageData.mode !== "arena_runtime" ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-[0.2em] text-slate-400">
                Mathlete
              </span>
              <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-semibold text-secondary-foreground">
                {pageData.competition.status}
              </span>
              <span className="rounded-full border border-border px-2.5 py-0.5 text-xs font-semibold text-foreground">
                {pageData.mode.replace("_", " ")}
              </span>
            </div>
            <h1 className="text-3xl font-black tracking-tight text-[#1a1e2e]">
              {pageData.competition.name}
            </h1>
            <p className="max-w-3xl text-sm leading-6 text-slate-500">
              {pageData.competition.description || "Competition details and arena controls live here."}
            </p>
          </div>

          {pageData.activeAttempt ? (
            <div className="rounded-3xl border border-slate-100 bg-white px-5 py-4 text-right shadow-sm">
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-slate-400">
                Remaining Time
              </p>
              <p className="mt-2 font-mono text-3xl font-black text-[#1a1e2e]">
                {formatTimerText(remainingSeconds)}
              </p>
              <p className="mt-2 text-xs text-slate-500">
                Sync: {connectionState}
              </p>
              <span className="sr-only" aria-live="polite">
                {timerAnnouncement}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      {requestMessage ? (
        <Alert variant={requestState === "error" ? "destructive" : "default"}>
          <p className="mb-2 text-sm font-semibold text-foreground">
            {requestState === "error" ? "Action blocked" : "Arena update"}
          </p>
          <AlertDescription>{requestMessage}</AlertDescription>
        </Alert>
      ) : null}

      {competitionHasEnded && pageData.activeAttempt ? (
        <Alert className="mt-4 border-2 border-[#f49700]/40 bg-[#fff7e8] text-[#8a5400]" role="status">
          <p className="mb-2 text-sm font-black">Competition ended</p>
          <AlertDescription>
            {competitionEndFinalization === "error"
              ? "Your work is locked. Automatic submission could not complete, so keep this page open and check your connection."
              : competitionEndFinalization === "submitted"
                ? "Your attempt was submitted. Redirecting to the final submission page."
                : "Your work is locked. Saving pending answers, submitting your attempt, and opening the final submission page."}
          </AlertDescription>
        </Alert>
      ) : null}

      {terminalAttemptNotice ? (
        <Alert
          variant={terminalAttemptNotice.tone === "destructive" ? "destructive" : "default"}
          className={cn(
            "mt-4 border-2",
            terminalAttemptNotice.tone === "warning"
              ? "border-[#f49700]/40 bg-[#fff7e8] text-[#8a5400]"
              : "",
          )}
          role="alert"
        >
          <p className="mb-2 text-sm font-black">{terminalAttemptNotice.title}</p>
          <AlertDescription>{terminalAttemptNotice.message}</AlertDescription>
        </Alert>
      ) : null}

      {pageData.mode === "detail_register" ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
          <Card className="border-border/70">
            <CardHeader>
              <CardTitle>Arena unavailable</CardTitle>
              <CardDescription>
                Branch 11 owns only pre-entry and runtime. Detail/register stays out of this branch.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="grid gap-3 text-sm text-muted-foreground">
                <p>Arena runtime stays locked until server promotes this route into pre-entry or active attempt.</p>
                <p>{formatCompetitionWindow("Starts", pageData.competition.startTime)}</p>
                <p>{formatCompetitionWindow("Ends", pageData.competition.endTime)}</p>
              </div>

              <div className="rounded-3xl border border-border/70 bg-muted/20 p-5">
                <p className="text-sm font-semibold text-foreground">Fail-closed behavior</p>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  Registration controls are intentionally absent here. If registration is missing,
                  this branch does not recreate branch-10 detail flow.
                </p>
              </div>
            </CardContent>
          </Card>

          <Card className="border-border/70">
            <CardHeader>
              <CardTitle>Entry status</CardTitle>
              <CardDescription>
                Register first, then this same route upgrades into pre-entry or arena runtime.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {pageData.registration ? (
                <div className="rounded-3xl border border-border/70 bg-muted/20 p-4 text-sm text-muted-foreground">
                  <p className="font-semibold text-foreground">
                    Registered
                    {pageData.registration.teamName ? ` as ${pageData.registration.teamName}` : ""}
                  </p>
                  <p className="mt-2">
                    Current status: {pageData.registration.status}
                    {pageData.latestAttempt ? `, latest attempt ${pageData.latestAttempt.status}` : ""}.
                  </p>
                  {!pageData.registration.actorCanStart ? (
                    <p className="mt-2 text-[#8a5400]">
                      Only active members of the registered team can start or submit team attempts.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {!pageData.registration && pageData.canRegister ? (
                <p className="text-sm text-muted-foreground">
                  Registration flow is not rendered by this branch. Arena stays closed until server
                  returns pre-entry or runtime mode.
                </p>
              ) : null}

              {!pageData.registration && !pageData.canRegister ? (
                <p className="text-sm text-muted-foreground">
                  Arena entry is unavailable until registration and lifecycle gates allow it.
                </p>
              ) : null}

            </CardContent>
          </Card>
        </div>
      ) : null}

      {pageData.mode === "pre_entry" ? (
        <section className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
          <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-sm sm:p-8 lg:p-10">
            <p className="text-[11px] font-bold uppercase tracking-[0.24em] text-[#f49700]">
              Arena pre-entry
            </p>
            <h2 className="mt-3 text-3xl font-black tracking-tight text-[#1a1e2e]">
              Rules and instructions acknowledgement
            </h2>
            <p className="mt-4 max-w-3xl text-sm leading-6 text-slate-500">
              {pageData.competition.instructions || "Read organizer instructions before starting."}
            </p>

            <div className="mt-8 space-y-4">
              {safeExamBrowserRequired ? (
                <div className="rounded-2xl border border-[#f49700]/30 bg-[#fff7e8] p-5 text-[#8a5400]">
                  <div className="flex items-start gap-3">
                    <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
                    <div className="space-y-2">
                      <p className="text-sm font-black">Safe Exam Browser required</p>
                      <p className="text-sm font-medium leading-6">
                        Download the quiz config, open it with Safe Exam Browser, then start the competition from inside SEB.
                      </p>
                      <a
                        href={safeExamBrowserConfigHref}
                        className="inline-flex items-center gap-2 rounded-xl bg-[#10182b] px-4 py-2 text-xs font-black uppercase tracking-[0.14em] text-white hover:bg-[#1f2a44]"
                      >
                        <Download className="h-4 w-4" />
                        Download SEB config
                      </a>
                    </div>
                  </div>
                </div>
              ) : null}

              <label className="flex cursor-pointer items-start gap-4 rounded-2xl border border-slate-100 bg-slate-50 p-5 transition hover:border-slate-200">
                <Checkbox
                  checked={acknowledgements.rules}
                  onCheckedChange={(checked) =>
                    setAcknowledgements((current) => ({ ...current, rules: checked === true }))
                  }
                  className="mt-0.5"
                />
                <span className="text-sm font-semibold leading-6 text-slate-700">
                  I read scoring and submission rules for this competition.
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-4 rounded-2xl border border-slate-100 bg-slate-50 p-5 transition hover:border-slate-200">
                <Checkbox
                  checked={acknowledgements.device}
                  onCheckedChange={(checked) =>
                    setAcknowledgements((current) => ({ ...current, device: checked === true }))
                  }
                  className="mt-0.5"
                />
                <span className="text-sm font-semibold leading-6 text-slate-700">
                  I am responsible for keeping this device awake, connected, and ready before I enter.
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-4 rounded-2xl border border-slate-100 bg-slate-50 p-5 transition hover:border-slate-200">
                <Checkbox
                  checked={acknowledgements.stability}
                  onCheckedChange={(checked) =>
                    setAcknowledgements((current) => ({ ...current, stability: checked === true }))
                  }
                  className="mt-0.5"
                />
                <span className="text-sm font-semibold leading-6 text-slate-700">
                  I understand reconnecting does not restore lost time because server timer keeps running.
                </span>
              </label>
            </div>
          </div>

          <aside className="flex flex-col gap-4 rounded-3xl border border-slate-100 bg-white p-6 shadow-sm">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.24em] text-slate-400">
                Entry summary
              </p>
              <div className="mt-5 divide-y divide-slate-100 rounded-2xl border border-slate-100">
                {[
                  ["Format", pageData.competition.format],
                  ["Attempt window", `${pageData.competition.durationMinutes} minutes`],
                  ["Attempts remaining", pageData.attemptsRemaining.toString()],
                  ["Entry", entryLabel],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between gap-4 px-4 py-3">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                      {label}
                    </span>
                    <span className="text-right text-sm font-black capitalize text-[#1a1e2e]">
                      {value}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {pageData.registration && !pageData.registration.actorCanStart ? (
              <Alert>
                <p className="mb-2 text-sm font-semibold text-foreground">Team membership required</p>
                <AlertDescription>
                  You must be an active member of the registered team to open the runtime.
                </AlertDescription>
              </Alert>
            ) : null}

            <Button
              type="button"
              className="mt-auto h-auto w-full rounded-xl bg-[#f49700] py-5 text-sm font-black uppercase tracking-[0.18em] text-white hover:bg-[#e08900]"
              onClick={() => void startOrResumeAttempt()}
              pending={requestState === "pending"}
              pendingText="Opening arena"
              disabled={
                requestState === "pending" ||
                !canStart ||
                !acknowledgements.rules ||
                !acknowledgements.device ||
                !acknowledgements.stability
              }
            >
              Start competition
            </Button>
            {canWithdraw ? (
              <Button
                type="button"
                variant="outline"
                className="h-auto w-full rounded-xl border-2 border-slate-200 py-3 font-bold text-[#1a1e2e] hover:bg-slate-50"
                onClick={() => setWithdrawDialogOpen(true)}
                disabled={requestState === "pending"}
              >
                Withdraw registration
              </Button>
            ) : null}
          </aside>
        </section>
      ) : null}

      {pageData.mode === "arena_runtime" && selectedProblem ? (
        <div className="flex min-h-screen flex-col justify-center gap-6 py-4 sm:py-6 lg:flex-row">
          <main className="flex w-full max-w-[960px] flex-col rounded-3xl border border-slate-200 bg-white p-6 shadow-[0_18px_55px_-35px_rgba(26,30,46,0.45)] ring-1 ring-slate-100 sm:p-8 lg:p-10">
            <div className="mb-8 flex flex-col justify-between gap-6 sm:flex-row sm:items-start">
              <div>
                <h2 className="max-w-[560px] text-3xl font-black leading-tight tracking-tight text-[#1a1e2e] md:text-4xl">
                  {selectedProblemTitle}
                </h2>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:justify-end">
                <div className="flex min-w-[78px] flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <span className="mb-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                    Difficulty
                  </span>
                  <span className="text-[13px] font-black uppercase text-[#f49700]">
                    {selectedProblem.difficulty ?? "Average"}
                  </span>
                </div>
                <div className="flex min-w-[78px] flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <span className="mb-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                    Score Weight
                  </span>
                  <span className="text-[13px] font-black text-[#1a1e2e]">
                    {selectedProblem.points ?? "-"}
                  </span>
                </div>
                <div className={cn("col-span-2 flex min-w-[78px] flex-col items-center justify-center rounded-xl border p-3", getBadgeStatusClassName(selectedStatus))}>
                  <span className="mb-1 text-[9px] font-bold uppercase tracking-wider opacity-70">
                    Status
                  </span>
                  <span className="text-[13px] font-black uppercase">
                    {formatStatusLabel(selectedStatus)}
                  </span>
                </div>
              </div>
            </div>

            <div className="mb-8 rounded-[20px] border border-slate-200 bg-slate-50 p-5 text-slate-700 shadow-inner shadow-slate-200/50">
              <KatexPreview
                latex={selectedProblem.contentLatex}
                className="min-h-24 text-base leading-7 md:text-lg"
                label={null}
                variant="arena"
                fallbackText="Problem statement unavailable."
              />
            </div>

            {selectedProblem.imagePath ? (
              <div className="mb-8 flex min-h-[220px] items-center justify-center overflow-hidden rounded-[20px] border border-slate-200 bg-slate-50 p-6 shadow-inner shadow-slate-200/50">
                {/* eslint-disable-next-line @next/next/no-img-element -- problem images may be Supabase/public asset paths outside Next image config. */}
                <img
                  src={selectedProblem.imagePath}
                  alt={`${selectedProblemTitle} reference`}
                  className="max-h-[320px] w-auto max-w-full object-contain"
                />
              </div>
            ) : null}

            {selectedProblem.type === "mcq" || selectedProblem.type === "tf" ? (
              <div className="mb-10 grid gap-4">
                {selectedProblem.options.map((option, optionIndex) => {
                  const selected = (selectedAnswer?.localValue ?? "") === option.id;
                  const optionMarker = formatOptionMarker(optionIndex);
                  return (
                    <button
                      key={option.id}
                      type="button"
                      className={cn(
                        "flex w-full items-start gap-4 rounded-[20px] border-2 p-5 text-left transition",
                        selected
                          ? "border-[#f49700] bg-[#fff7e8] text-[#1a1e2e] shadow-sm"
                          : "border-slate-200 bg-white text-slate-600 hover:border-[#f49700]/40 hover:bg-slate-50",
                      )}
                      aria-pressed={selected}
                      aria-label={`Option ${optionMarker}`}
                      disabled={!canWrite}
                      onClick={() => updateAnswer(selectedProblem, option.id)}
                    >
                      <span
                        className={cn(
                          "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-black",
                          selected
                            ? "border-[#f49700] bg-[#f49700] text-white"
                            : "border-slate-300 bg-white text-slate-500",
                        )}
                      >
                        {optionMarker}
                      </span>
                      <span className="min-w-0 flex-1 text-base md:text-lg">
                        <KatexPreview
                          latex={option.label}
                          label={null}
                          variant="choice"
                          className={cn("min-w-0 leading-6", selected ? "font-bold" : "")}
                          fallbackText={option.label}
                        />
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="mb-10">
                <MathliveField
                  id={`arena-answer-${selectedProblem.competitionProblemId}`}
                  label="Your answer"
                  value={selectedAnswer?.localValue ?? ""}
                  disabled={!canWrite}
                  preferredInitialMode={selectedProblem.type === "identification" ? "text" : "math"}
                  onChange={(nextValue) => updateAnswer(selectedProblem, nextValue)}
                  description="Answers autosave after a short idle window and on visibility changes."
                  previewLabel="Answer preview"
                  showPreviewToggle
                  variant="arena"
                />
              </div>
            )}

            {selectedConflict ? (
              <Alert variant="destructive" className="mb-6">
                <p className="mb-2 text-sm font-semibold">
                  Answer conflict on {selectedProblemTitle}
                </p>
                <AlertDescription>
                  Another session saved a newer version of this answer. Choose which version to keep
                  before submitting.
                </AlertDescription>
                <div className="mt-3 grid gap-1 text-xs sm:grid-cols-2">
                  <p>
                    <span className="font-semibold">Your unsaved draft:</span>{" "}
                    {formatConflictAnswerPreview(selectedProblem, selectedAnswer)}
                  </p>
                  <p>
                    <span className="font-semibold">Saved on server:</span>{" "}
                    {formatConflictAnswerPreview(selectedProblem, selectedConflict.serverAnswer)}
                  </p>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canWrite || requestState === "pending"}
                    onClick={() => void resolveConflictKeepLocal(selectedProblem)}
                  >
                    Save my answer
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={requestState === "pending"}
                    onClick={() => resolveConflictKeepServer(selectedProblem)}
                  >
                    Use server answer
                  </Button>
                </div>
              </Alert>
            ) : otherConflicts.length > 0 ? (
              <Alert variant="destructive" className="mb-6">
                <p className="mb-2 text-sm font-semibold">Unresolved answer conflict</p>
                <AlertDescription>
                  Resolve the saved answer conflict before submitting.
                </AlertDescription>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {otherConflicts.map((conflict) => {
                    const problem = pageData.problems.find(
                      (entry) => entry.competitionProblemId === conflict.problemId,
                    );
                    if (!problem) {
                      return null;
                    }
                    return (
                      <Button
                        key={conflict.problemId}
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setSelectedProblemId(problem.competitionProblemId)}
                      >
                        Review Problem #{problem.orderIndex}
                      </Button>
                    );
                  })}
                </div>
              </Alert>
            ) : null}

            {!pageData.registration?.actorCanWrite ? (
              <Alert className="mb-6">
                <p className="mb-2 text-sm font-semibold text-foreground">Read-only runtime</p>
                <AlertDescription>
                  You must be an active member of the registered team to write or submit.
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="mt-auto flex flex-col items-center justify-between gap-4 border-t border-slate-200 pt-6 sm:flex-row">
              <button
                type="button"
                onClick={() => updateAnswer(selectedProblem, selectedAnswer?.localValue ?? "", selectedStatus === "solved" ? "filled" : "solved")}
                disabled={!canWrite}
                className={cn(
                  "flex items-center gap-2 text-sm font-bold transition disabled:opacity-50",
                  selectedStatus === "solved" ? "text-[#f49700]" : "text-slate-400 hover:text-slate-600",
                )}
              >
                <Bookmark className="h-5 w-5" fill={selectedStatus === "solved" ? "currentColor" : "none"} />
                Mark as Solved
              </button>

              <div className="flex w-full gap-4 sm:w-auto">
                <Button
                  type="button"
                  variant="outline"
                  className="h-auto flex-1 rounded-xl border-2 border-slate-300 bg-white px-5 py-3 font-bold text-[#1a1e2e] shadow-sm hover:border-slate-400 hover:bg-slate-50 hover:text-[#1a1e2e] sm:flex-none"
                  disabled={selectedProblemIndex <= 0}
                  onClick={() => {
                    const previousProblem = pageData.problems[selectedProblemIndex - 1];
                    if (!previousProblem) {
                      return;
                    }
                    void flushAllSavesBestEffort({ attemptId: pageData.activeAttempt?.id });
                    setSelectedProblemId(previousProblem.competitionProblemId);
                  }}
                >
                  <ChevronLeft className="h-4 w-4" />
                  Previous Problem
                </Button>
                <Button
                  type="button"
                  className="h-auto flex-1 rounded-xl bg-[#1a1e2e] px-6 py-3 font-bold text-white shadow-lg shadow-[#1a1e2e]/20 hover:bg-[#0f121a] sm:flex-none"
                  disabled={selectedProblemIndex < 0 || selectedProblemIndex >= pageData.problems.length - 1}
                  onClick={() => {
                    const nextProblem = pageData.problems[selectedProblemIndex + 1];
                    if (!nextProblem) {
                      return;
                    }
                    void flushAllSavesBestEffort({ attemptId: pageData.activeAttempt?.id });
                    setSelectedProblemId(nextProblem.competitionProblemId);
                  }}
                >
                  Next Problem
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  className="h-auto flex-1 rounded-xl bg-[#f49700] px-6 py-3 font-bold text-white shadow-lg shadow-[#f49700]/20 hover:bg-[#e08900] sm:flex-none"
                  disabled={!pageData.registration?.actorCanWrite || requestState === "pending"}
                  onClick={() => void openReviewPage()}
                >
                  Review & Submit
                </Button>
              </div>
            </div>
          </main>

          <aside className="w-full shrink-0 lg:w-[340px]">
            <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-[0_16px_42px_-34px_rgba(26,30,46,0.42)] ring-1 ring-slate-100">
              <div className="mb-6 flex items-center justify-between gap-4">
                <h3 className="text-sm font-black uppercase tracking-wider text-[#1a1e2e]">
                  Question Grid
                </h3>
                <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-bold uppercase text-slate-500">
                  Set 1 of 1
                </span>
              </div>

              <div className="grid grid-cols-6 gap-2">
                {pageData.problems.map((problem) => {
                  const answer = answers.get(problem.competitionProblemId);
                  const statusFlag = answer?.statusFlag ?? "blank";
                  const isCurrent = selectedProblemId === problem.competitionProblemId;

                  return (
                    <button
                      key={problem.competitionProblemId}
                      type="button"
                      aria-label={`Q${problem.orderIndex} ${formatStatusLabel(statusFlag)}`}
                      onClick={() => {
                        void flushAllSavesBestEffort({ attemptId: pageData.activeAttempt?.id });
                        setSelectedProblemId(problem.competitionProblemId);
                      }}
                      className={cn(
                        "flex aspect-square w-full items-center justify-center rounded-lg border text-[13px] font-bold transition hover:scale-105",
                        getProblemStatusClassName(statusFlag),
                        isCurrent ? "border-2 border-[#f49700]" : "border-transparent",
                      )}
                    >
                      {problem.orderIndex}
                    </button>
                  );
                })}
              </div>
            </section>
          </aside>
        </div>
      ) : null}
      <ConfirmDialog
        open={withdrawDialogOpen}
        onOpenChange={setWithdrawDialogOpen}
        title="Withdraw registration?"
        description="This cancels your registration for this competition. You can register again while the registration window remains open."
        confirmLabel="Withdraw"
        confirmVariant="destructive"
        onConfirm={() => void withdrawRegistration()}
        pending={withdrawPending}
        pendingLabel="Withdrawing"
      />
    </div>
  );
}
