import { useEffect, useId, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  canStartLibraryAuto, libraryAutoControl, remainingMinutes, type LibraryAction, type LibraryResult,
  type LibraryTarget, type LibraryView,
} from '../library/seat-renewal';

export type LibraryCommand = (action: LibraryAction, target?: LibraryTarget) => Promise<LibraryView>;

const messages: Partial<Record<LibraryView['status'], string>> = {
  login: '도서관 로그인이 필요합니다.',
  loading: '예약현황을 불러오는 중입니다.',
  away: '도서관 예약현황을 열어 주세요.',
  'load-error': '예약현황을 불러오지 못했습니다.',
  busy: '도서관 화면에서 진행 중인 작업을 확인하세요.',
  empty: '이용 중인 좌석이 없습니다.',
  reserved: '자동연장을 미리 예약할 수 있어요.',
  unsupported: '연장할 좌석을 확인할 수 없습니다. 예약현황을 확인하세요.',
  entry: '도서관 출입 확인이 필요합니다.',
  error: '도서관 연결 상태를 확인하지 못했습니다.',
};

const results: Record<LibraryResult, string> = {
  renewed: '좌석 연장이 완료됐습니다.',
  'renewed-unverified': '좌석이 연장됐습니다. 새 연장 횟수를 확인할 수 없어 자동연장을 종료했습니다.',
  entry: '도서관 화면에서 출입 확인을 진행하세요.',
  unknown: '연장 결과를 확인하지 못했습니다. 도서관 예약현황을 확인하세요.',
  changed: '계정 또는 좌석 상태가 바뀌어 자동연장을 종료했습니다.',
  limit: '이 좌석의 연장 가능 횟수를 모두 사용했습니다.',
  unavailable: '지금은 연장을 실행할 수 없습니다. 예약현황을 확인하세요.',
};

export function LibrarySeatCard({ command }: { command: LibraryCommand }) {
  const id = useId();
  const [view, setView] = useState<LibraryView>({ status: 'disconnected' });
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const revision = useRef(0);
  const inFlight = useRef<LibraryAction | undefined>(undefined);

  async function run(action: LibraryAction, target?: LibraryTarget) {
    if (inFlight.current && (action === 'status' || inFlight.current !== 'status')) return;
    const request = ++revision.current;
    inFlight.current = action;
    if (action !== 'status') setBusy(true);
    const next = await command(action, target).catch(() => undefined);
    if (revision.current === request) {
      setNow(Date.now());
      setView(next ?? { status: 'error' });
      setBusy(false);
      inFlight.current = undefined;
    }
  }

  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) {
        setNow(Date.now());
        void run('status');
      }
    };
    refresh();
    const timer = setInterval(refresh, 3000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', refresh);
      revision.current++;
      inFlight.current = undefined;
    };
  }, [command]);

  const { seat, reservationName, status, pending, result, autoEnabled, autoWaiting } = view;
  const needsReservations = status === 'away' || status === 'load-error';
  const needsConnection = status === 'disconnected' || status === 'error' ||
    status === 'loading' || status === 'login' || needsReservations;
  const needsTab = status === 'entry' || status === 'busy';
  const canStart = canStartLibraryAuto(view);
  const canRenew = !autoEnabled && !autoWaiting && canStart && seat?.renewable;
  const control = libraryAutoControl(view);
  const notice = status === 'entry' || status === 'login' || status === 'busy' || needsReservations ? messages[status]
    : autoWaiting ? '좌석 이용이 확인되면 자동으로 시작돼요.'
    : status === 'reserved' ? messages.reserved
    : pending === 'checking' ? '도서관 연장 상태 확인 중'
      : result && status !== 'loading' ? results[result] : messages[status];

  return (
    <section className="library-seat-card" aria-labelledby={id}>
      <header className="library-seat-heading">
        <h1 id={id}>중앙도서관 좌석</h1>
        {needsConnection ? (
          <button type="button" className="library-connect" disabled={busy} onClick={() => void run('connect')}>
            좌석 자동연장 연결
          </button>
        ) : !needsTab && (
          <button type="button" className="library-refresh" aria-label="좌석 새로고침" title="좌석 새로고침"
            disabled={busy} onClick={() => void run('refresh')}>
            <RefreshCw size={17} aria-hidden="true" />
          </button>
        )}
      </header>
      {needsConnection && notice && <p className="library-seat-note" role="status">{notice}</p>}
      {(seat || reservationName || autoEnabled || autoWaiting) && (
        <div className="library-seat-row">
          {seat && (
            <div className="library-seat-info">
              <strong title={seat.name}>{seat.name}</strong>
              <div className="library-seat-meta">
                <span>{seat.endsAt === undefined ? '잔여시간 확인 필요' : `잔여 ${remainingMinutes(seat.endsAt, now)}분`}</span>
                <span>연장 {seat.used}/{seat.limit}회</span>
              </div>
            </div>
          )}
          {reservationName && (
            <div className="library-seat-info"><strong title={reservationName}>{reservationName} · 예약됨</strong></div>
          )}
          {control && (
            <button type="button" className="library-auto-toggle" data-active={autoEnabled || undefined}
              disabled={busy} onClick={() => void run(control.action, control.target)}>
              {control.label}
            </button>
          )}
        </div>
      )}
      {!needsConnection && notice && <span className="library-seat-info" role="status">{notice}</span>}
      {(needsTab || canRenew) && (
        <div className="library-seat-actions">
          {needsTab && (
            <button type="button" disabled={busy} onClick={() => void run('connect')}>도서관 탭 열기</button>
          )}
          {canRenew && (
            <button type="button" disabled={busy} onClick={() => void run('renew', seat)}>지금 1회 연장</button>
          )}
        </div>
      )}
    </section>
  );
}
