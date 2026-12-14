import { useEffect, useId, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { libraryNotice, remainingMinutes, type LibraryAction, type LibraryView } from '../library/seat-renewal';

export type LibraryCommand = (action: LibraryAction) => Promise<LibraryView>;

export function LibrarySeatCard({ command }: { command: LibraryCommand }) {
  const id = useId();
  const [view, setView] = useState<LibraryView>({ status: 'disconnected' });
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const revision = useRef(0);
  const inFlight = useRef<LibraryAction | undefined>(undefined);

  async function run(action: LibraryAction) {
    if (inFlight.current && (action === 'status' || inFlight.current !== 'status')) return;
    const request = ++revision.current;
    inFlight.current = action;
    if (action !== 'status') setBusy(true);
    const next = await command(action).catch(() => undefined);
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

  const { seat, reservationName, status } = view;
  const showRefresh = ['seat', 'reserved', 'empty', 'unsupported', 'load-error'].includes(status);
  const notice = libraryNotice(view);

  return (
    <section className="library-seat-card" aria-labelledby={id}>
      <header className="library-seat-heading">
        <h1 id={id}>중앙도서관 좌석</h1>
        <div className="library-seat-actions">
          <button type="button" className="library-connect" disabled={busy} onClick={() => void run('connect')}>
            좌석 자동연장
          </button>
          {showRefresh && (
            <button type="button" className="library-refresh" aria-label="좌석 새로고침" title="좌석 새로고침"
              disabled={busy} onClick={() => void run('refresh')}>
              <RefreshCw size={17} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>
      {(seat || reservationName) && (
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
        </div>
      )}
      {notice && <p className="library-seat-note" role="status">{notice}</p>}
    </section>
  );
}
