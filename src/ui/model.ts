import type { AssignmentDisplay } from '../lms/assignments';
import type { PendingVideo } from '../lms/pending-videos';
import type { CollectionReport } from '../lms/report';
import type { PersonalView } from '../personal/model';
import { sourceHref } from '../personal/model';

export type TaskRow = { key: string; courseId?: string; termId?: string; courseName: string; title: string; type: '과제' | '동영상'; due: PendingVideo['due']; href: string; note: string };
export type Section = { status: 'loading' | 'idle' | 'confirmed' | 'partial' | 'failed'; rows: TaskRow[]; checkedAt?: number };
export type PanelState = { busy: boolean; message: string; assignments: Section; videos: Section; personal?: PersonalView; termIds?: string[] };
export const emptySection = (status: Section['status'] = 'idle'): Section => ({ status, rows: [] });
export function assignmentSection(report: CollectionReport<AssignmentDisplay>): Section {
  return { status: report.status, checkedAt: report.checkedAt, rows: report.items.map(item => ({
    key: `assignment:${item.courseId}:${item.id}`, courseId: item.courseId, courseName: item.courseName, title: item.title, type: '과제', due: item.due,
    href: `https://canvas.ssu.ac.kr/courses/${item.courseId}/assignments/${item.id}`,
    note: [item.officialState === 'resubmit_required' ? '재제출 요청' : ['unknown', 'review_required'].includes(item.officialState) ? '제출 상태 확인 필요' : '', item.lockedForUser === null ? '접근 정보 확인 필요' : ''].filter(Boolean).join(' · '),
  })) };
}
export function videoSection(report: CollectionReport<PendingVideo>): Section {
  return { status: report.status, checkedAt: report.checkedAt, rows: report.items.map(item => ({
    key: `video:${JSON.stringify([item.courseId, item.sectionId, item.unitId, item.componentId, item.generatedFromLectureContent])}`,
    courseId: item.courseId, courseName: item.courseName, title: item.title, type: '동영상', due: item.due,
    href: `https://canvas.ssu.ac.kr/courses/${item.courseId}`, note: '',
  })) };
}
const order = { known: 0, none: 1, unknown: 2 };
export function personalRows(state: PanelState) {
  const current = sortedRows(state);
  const records = state.personal?.records.filter(r => r.value === 'handled' && (!state.termIds || state.termIds.includes(r.snapshot.termId))) ?? [];
  const handledKeys = new Set(records.map(r => r.snapshot.key));
  const handled: TaskRow[] = records.map(r => current.find(row => row.key === r.snapshot.key) ?? { ...r.snapshot, href: sourceHref(r.snapshot), note: '마지막 확인 정보 · 현재 목록에서 확인되지 않음' });
  return { todo: current.filter(row => !handledKeys.has(row.key)), handled: sortedRows({ ...state, assignments: { status: 'confirmed', rows: handled }, videos: emptySection() }) };
}
const collator = new Intl.Collator('ko');
export function sortedRows(state: PanelState) {
  return [...state.assignments.rows, ...state.videos.rows].sort((a, b) => order[a.due.kind] - order[b.due.kind] ||
    (a.due.kind === 'known' && b.due.kind === 'known' ? Date.parse(a.due.at) - Date.parse(b.due.at) : 0) ||
    collator.compare(a.courseName, b.courseName) || collator.compare(a.title, b.title) || a.key.localeCompare(b.key));
}
export const formatTime = (at: number | string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(at));
