import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { RefreshCw, CloudCheck, CloudUpload } from 'lucide-react';
import { createCountdownClock, formatRemaining, type CountdownClock } from './remaining';
import { createRoot } from 'react-dom/client';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import { formatTime, sortedRows, personalRows, type PanelState, type Section, type TaskRow } from './model';
import { snapshotSchema, type PersonalRecord } from '../personal/model';
import './panel.css';

function sectionLabel(name: string, section: Section) {
  return name + ' ' + ({ idle: '—', loading: '—', confirmed: String(section.rows.length), partial: String(section.rows.length), failed: '확인 필요' }[section.status]);
}
const noSubscribe = () => () => {};
function Remaining({ row, clock }: { row: ReturnType<typeof sortedRows>[number]; clock: CountdownClock }) {
  const text = useSyncExternalStore(row.due.kind === 'known' ? clock.subscribe : noSubscribe, () => formatRemaining(row.due, clock.now()));
  const diff = row.due.kind === 'known' ? Date.parse(row.due.at) - clock.now() : Infinity;
  const label = row.due.kind === 'known' ? formatTime(row.due.at) + ' (한국 시간)' : text;
  return <span title={label} aria-label={text + ', ' + label} className={diff <= 0 ? 'expired' : diff < 3_600_000 ? 'urgent' : diff < 86_400_000 ? 'soon' : ''}>{text}</span>;
}
export function TodoPanel({ state, refresh, change }: { state: PanelState; refresh: () => void; change?: (record: PersonalRecord) => Promise<void> }) {
  const [tab, setTab] = useState<'todo' | 'handled'>('todo');
  const tabId = useId();
  const [saving, setSaving] = useState<string | null>(null);
  const savingRef = useRef(false);
  const [error, setError] = useState('');
  const lists = useMemo(() => personalRows(state), [state.assignments.rows, state.videos.rows, state.personal, state.termIds]);
  const rows = lists[tab];
  const toggle = async (row: TaskRow) => {
    if (!change || savingRef.current) return;
    savingRef.current = true;
    setSaving(row.key); setError('');
    try {
      const snapshot = snapshotSchema.parse({ key: row.key, courseId: row.courseId, termId: row.termId, courseName: row.courseName, title: row.title, type: row.type, due: row.due });
      await change({ schemaVersion: 1, value: tab === 'todo' ? 'handled' : 'none', mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot });
    } catch { setError('이 기기에 저장하지 못했습니다. 다시 시도해 주세요.'); }
    finally { savingRef.current = false; setSaving(null); }
  };
  const listRef = useRef<HTMLDivElement>(null);
  const [canScrollUp, setCanScrollUp] = useState(false);
  const [canScrollDown, setCanScrollDown] = useState(false);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const overflow = list.scrollHeight - list.clientHeight;
      setCanScrollUp(overflow > 0 && list.scrollTop > 0);
      setCanScrollDown(overflow - list.scrollTop > 1);
      const frame = list.parentElement!;
      const headerBottom = Math.max(...Array.from(list.querySelectorAll('th'), th => th.getBoundingClientRect().bottom));
      frame.style.setProperty('--task-header-height', `${headerBottom - frame.getBoundingClientRect().top}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(list);
    observer.observe(list.firstElementChild!);
    list.addEventListener('scroll', update, { passive: true });
    update();
    return () => { observer.disconnect(); list.removeEventListener('scroll', update); };
  }, [rows]);
  const clock = useMemo(createCountdownClock, []);
  useEffect(() => () => clock.dispose(), [clock]);
  useEffect(() => { clock.setDeadlines(rows.flatMap(row => row.due.kind === 'known' ? [Date.parse(row.due.at)] : [])); }, [clock, rows]);
  const refreshed = [state.assignments, state.videos].map((part, index) => (index ? '동영상' : '과제') + ': ' + (part.checkedAt === undefined ? '아직 조회하지 않음' : formatTime(part.checkedAt))).join('\n');
  const complete = state.assignments.status === 'confirmed' && state.videos.status === 'confirmed';
  return <section aria-label="나의 학습 TODO" aria-busy={state.busy}>
    <header><h2>나의 학습 TODO</h2><div className="summary" aria-live="polite"><span>{sectionLabel('과제', { ...state.assignments, rows: rows.filter(r => r.type === '과제') })}</span><span>{sectionLabel('동영상', { ...state.videos, rows: rows.filter(r => r.type === '동영상') })}</span></div>{state.personal && <span className="save-state" title={state.personal.status === 'saved' ? 'LMS에 저장됨' : '이 기기에 저장됨 · LMS 저장 대기'} aria-label={state.personal.status === 'saved' ? 'LMS에 저장됨' : 'LMS 저장 대기'}>{state.personal.status === 'saved' ? <CloudCheck size={16} /> : <CloudUpload size={16} />}</span>}<button className="refresh" disabled={state.busy} onClick={refresh} aria-label={state.busy ? '새로고침 중' : '새로고침'} title={state.busy ? '새로고침 중' : '새로고침\n' + refreshed}>
      <RefreshCw aria-hidden="true" className={state.busy ? 'spinning' : ''} size={22} strokeWidth={2} />
    </button></header>
    <div className="tabs" role="tablist" aria-label="학습 목록 분류">{(['todo', 'handled'] as const).map(value => <button key={value} id={`${tabId}-${value}`} role="tab" aria-controls={`${tabId}-panel`} tabIndex={tab === value ? 0 : -1} aria-selected={tab === value} onClick={() => setTab(value)} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 'todo' : event.key === 'End' ? 'handled' : value === 'todo' ? 'handled' : 'todo';
      setTab(next); (event.currentTarget.parentElement!.children[next === 'todo' ? 0 : 1] as HTMLButtonElement).focus();
    }}>{value === 'todo' ? '할 일' : '처리함'} {lists[value].length}</button>)}</div>
    {error && <p className="notice" role="alert">{error}</p>}
    {state.personal && ['failed', 'uncertain', 'auth'].includes(state.personal.status) && <p className="notice" role="status">{state.personal.status === 'uncertain' ? '저장 결과 확인 필요 · 새로고침으로 다시 확인해 주세요.' : 'LMS 저장 실패 · 이 기기의 기록은 유지됩니다. 새로고침으로 다시 시도해 주세요.'}</p>}
    {state.message && !state.busy && <p className="notice" role="status">{state.message}</p>}
    {[state.assignments, state.videos].some(s => s.status === 'partial' || s.status === 'failed') && <p className="notice">일부 항목을 불러오지 못했습니다.</p>}
    <div role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-${tab}`}>{rows.length ? <div className="task-list-frame" data-fade-top={canScrollUp} data-fade-bottom={canScrollDown}><div ref={listRef} className="task-list" role="region" aria-label="학습 목록" tabIndex={0}><table><thead><tr><th>과목 / 할 일</th><th>남은 시간</th></tr></thead><tbody>{rows.map(row => <tr key={row.key}>
      <td><div className="task-main"><input type="checkbox" aria-label={`${row.title} ${tab === 'handled' ? '개인 처리 해제' : '개인 처리'}`} checked={tab === 'handled'} disabled={!change || !state.personal || saving !== null || state.busy} onChange={() => void toggle(row)} /><a className="task-link" href={row.href} target="_blank" rel="noopener noreferrer" title={`${row.courseName}\n${row.title}`}><i className={`xnhti-icon ${row.type === '과제' ? 'assignment' : 'video'}`} role="img" aria-label={row.type} title={row.type} /><span className="task-text"><span className="course">{row.courseName}</span><strong>{row.title}</strong></span></a></div>{row.note && <small>{row.note}</small>}</td>
      <td data-label="남은 시간"><Remaining row={row} clock={clock} /></td>
    </tr>)}</tbody></table></div></div> : complete && !state.busy && <p className="empty">{tab === 'handled' ? '선택한 학기에 개인 처리한 항목이 없습니다.' : '선택한 학기에 표시할 과제·동영상이 없습니다.'}</p>}</div>
  </section>;
}

export async function createPanel(ctx: ContentScriptContext, refresh: () => void, change?: (record: PersonalRecord) => Promise<void>) {
  const ui = await createShadowRootUi(ctx, { name: 'ssu-lms-todo', position: 'inline', anchor: '.xn-main-section', append: 'first', isolateEvents: true,
    onMount(container) { return createRoot(container); }, onRemove(root) { root?.unmount(); },
  });
  return { mount: () => ui.mount(), remove: () => ui.remove(), connected: () => ui.shadowHost.isConnected,
    update: (state: PanelState) => ui.mounted?.render(<TodoPanel state={state} refresh={refresh} {...(change ? { change } : {})} />) };
}
