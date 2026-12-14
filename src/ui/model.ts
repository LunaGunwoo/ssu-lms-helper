import type { RestoreState } from '../lms/planner-restore';
import type { TrashReport } from "../lms/trash";
import type { EditState } from "../lms/planner-edit";
import type { CreationState } from "../lms/planner-create";
import type { AssignmentDisplay } from "../lms/assignments";
import type { PendingVideo } from "../lms/pending-videos";
import type { CollectionReport } from "../lms/report";
import type { PersonalView } from "../personal/model";
import { sourceLink, type VideoLinkContext } from "../lms/source-links";
import type { PlannerNote } from "../lms/planner";
import { taskCheckState, type CheckOperations } from "./task-checks";
import type { MemoFileUsage } from "../lms/planner-file";

export type TaskRow = {
  key: string;
  expiresAt?: string;
  restoring?: boolean;
  archiveMutationId?: string;
  archiveVersion?: 2 | 3;
  courseId?: string;
  termId?: string;
  courseName: string;
  title: string;
  due: PendingVideo["due"];
  note: string;
} & (
  | { type: "과제" | "동영상" | "퀴즈"; href: string; quizId?: string | undefined }
  | {
      type: "개인";
      markedComplete: boolean | null;
      details: string;
      href?: never;
    }
);
export type TaskDetail = {
  title: string;
  due: TaskRow["due"];
  body: { kind: "html" | "text"; value: string };
  restricted?: boolean;
  memoFileUsage?: MemoFileUsage;
};
export type DetailLoader = (
  row: TaskRow,
  signal: AbortSignal,
) => Promise<TaskDetail>;
export type VideoNavigation =
  | { status: "loading" }
  | {
      status: "failed";
      message: string;
      href: string | null;
      linkLabel: string;
    };
export type Section = {
  status: "loading" | "idle" | "confirmed" | "partial" | "failed";
  rows: TaskRow[];
  checkedAt?: number;
};
export type PanelState = {
  trash?: TrashReport;
  restorations?: Record<string, RestoreState>;
  deletions?: Record<string, EditState>;
  edits?: Record<string, EditState>;
  creation?: CreationState;
  plannerAccount?: string;
  availableCourses?: { id: string; name: string }[];
  busy: boolean;
  message: string;
  assignments: Section;
  videos: Section;
  planner?: Section;
  personal?: PersonalView;
  termIds?: string[];
  checks?: CheckOperations;
  videoLinks?: VideoLinkContext;
  videoNavigation?: Record<string, VideoNavigation>;
};
export const emptySection = (status: Section["status"] = "idle"): Section => ({
  status,
  rows: [],
});
export function assignmentSection(
  report: CollectionReport<AssignmentDisplay>,
): Section {
  return {
    status: report.status,
    checkedAt: report.checkedAt,
    rows: report.items.map((item) => {
      const quiz = item.quizId !== undefined;
      const source = {
        key: `assignment:${item.courseId}:${item.id}`,
        courseId: item.courseId,
        type: quiz ? "퀴즈" as const : "과제" as const,
        ...(item.quizId ? { quizId: item.quizId } : {}),
      };
      const notes = [];
      if (item.officialState === "resubmit_required") notes.push(quiz ? "재응시 요청" : "재제출 요청");
      if (["unknown", "review_required"].includes(item.officialState))
        notes.push(quiz ? "응시 상태 확인 필요" : "제출 상태 확인 필요");
      if (item.lockedForUser === null) notes.push("접근 정보 확인 필요");
      return {
        ...source, courseName: item.courseName, title: item.title, due: item.due,
        href: sourceLink(source).href, note: notes.join(" · "),
      };
    }),
  };
}
export function videoSection(report: CollectionReport<PendingVideo>): Section {
  return {
    status: report.status,
    checkedAt: report.checkedAt,
    rows: report.items.map((item) => {
      const key = `video:${JSON.stringify([item.courseId, item.sectionId, item.unitId, item.componentId, item.generatedFromLectureContent])}`;
      return {
        key,
        courseId: item.courseId,
        courseName: item.courseName,
        title: item.title,
        type: "동영상",
        due: item.due,
        href: "",
        note: item.accessUnknown ? "접근 정보 확인 필요" : "",
      };
    }),
  };
}
const order = { known: 0, none: 1, unknown: 2 };
export function plannerSection(
  report: CollectionReport<PlannerNote>,
  courseNames: ReadonlyMap<string, string>,
): Section {
  return {
    status: report.status,
    checkedAt: report.checkedAt,
    rows: report.items.map((item) => ({
      key: `planner:${item.id}`,
      ...(item.courseId ? { courseId: item.courseId } : {}),
      type: "개인",
      courseName:
        item.courseId === null
          ? "공통"
          : (courseNames.get(item.courseId) ??
            `과목 ${item.courseId} (과목명 확인 필요)`),
      title: item.title,
      due: item.due,
      markedComplete: item.markedComplete,
      details: item.details,
      note: item.markedComplete === null ? "완료 여부 확인 필요" : "",
    })),
  };
}
export function personalRows(state: PanelState) {
  const current = sortedRows(state).map((row) =>
    row.type === "동영상" && row.courseId
      ? {
          ...row,
          href: sourceLink(
            { key: row.key, courseId: row.courseId, type: row.type },
            state.videoLinks,
          ).href,
        }
      : row,
  );
  const records =
    state.personal?.records.filter(
      (r) =>
        r.value === "handled" &&
        (!state.termIds || state.termIds.includes(r.snapshot.termId)),
    ) ?? [];
  const currentKeys = new Set(current.map(row=>row.key));
  const candidates = sortRows([
    ...current,
    ...records
      .filter(
        (record) => !currentKeys.has(record.snapshot.key),
      )
      .map((record) => {
        const link = sourceLink(record.snapshot, state.videoLinks);
        return {
          ...record.snapshot,
          ...link,
          note: ["마지막 확인 정보 · 현재 목록에서 확인되지 않음", link.note]
            .filter(Boolean)
            .join(" · "),
        };
      }),
  ]);
  return {
    todo: candidates.filter(
      (row) => taskCheckState(row, state).checked !== true,
    ),
    handled: candidates.filter(
      (row) => taskCheckState(row, state).checked === true,
    ),
  };
}
const collator = new Intl.Collator("ko");
export function sortedRows(state: PanelState) {
  return sortRows([
    ...state.assignments.rows,
    ...state.videos.rows,
    ...(state.planner?.rows ?? []),
  ]);
}
function sortRows(rows: TaskRow[]) {
  return rows.sort(
    (a, b) =>
      order[a.due.kind] - order[b.due.kind] ||
      (a.due.kind === "known" && b.due.kind === "known"
        ? Date.parse(a.due.at) - Date.parse(b.due.at)
        : 0) ||
      collator.compare(a.courseName, b.courseName) ||
      collator.compare(a.title, b.title) ||
      a.key.localeCompare(b.key),
  );
}
export const formatTime = (at: number | string) =>
  new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
