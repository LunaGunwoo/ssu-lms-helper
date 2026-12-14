export const libraryOrigin = 'https://oasis.ssu.ac.kr';
export const reservationsPath = '/mylibrary/seat/reservations';
export const reservationsUrl = libraryOrigin + reservationsPath;
export const libraryLoginUrl = libraryOrigin + '/login?returnUrl=' + encodeURIComponent(reservationsPath);
export const checkInterval = 60_000;
export const verificationTime = 2 * checkInterval;
export const dialogSelector = 'mat-dialog-container, [role="dialog"], [role="alertdialog"]';

export type Seat = {
  key: string;
  name: string;
  remaining?: string;
  endsAt?: number;
  used: number;
  limit: number;
  renewable: boolean;
  canWait: boolean;
};

export type LibraryPage =
  | { status: 'login'; loginPage: boolean }
  | { status: 'loading' | 'away' | 'busy' | 'empty' | 'unsupported' }
  | { status: 'seat'; seat: Seat }
  | { status: 'reserved'; reservationName: string; reservationKey: string }
  | { status: 'entry' };

export type LibrarySnapshot = LibraryPage & {
  documentId: string;
  account?: string;
  renewedAttempt?: string;
  entryAttempt?: string;
};
export type LibraryAction = 'status' | 'connect' | 'refresh';
export type LibraryResult = 'renewed' | 'renewed-unverified' | 'entry' | 'unknown' | 'changed' | 'unavailable';
export type LibraryView = {
  status: LibraryPage['status'] | 'load-error' | 'disconnected' | 'error';
  seat?: Seat;
  reservationName?: string;
  entryRetryNeedsRefresh?: boolean;
  pending?: 'checking';
  result?: LibraryResult;
  blocked?: boolean;
};

export type RenewalTarget = { attemptId: string; documentId: string; account: string; key: string; used: number };

export function libraryNotice(view: LibraryView) {
  switch (view.status) {
    case 'login': return '도서관 탭에서 로그인해 주세요.';
    case 'entry': return '도서관 탭에서 출입 확인을 진행해 주세요.';
    case 'busy': return '도서관 탭에서 진행 중인 작업을 확인해 주세요.';
    case 'away': return '좌석 자동연장으로 예약현황 탭을 다시 열어 주세요.';
    case 'disconnected': return view.result === 'changed' ? '도서관 계정이 바뀌었습니다. 좌석 자동연장을 다시 눌러 주세요.' : '';
    case 'error': return '도서관 연결 상태를 확인하지 못했습니다.';
    case 'load-error': return '예약현황을 불러오지 못했습니다. 잠시 후 다시 확인합니다.';
    case 'loading': return '예약현황을 확인하고 있어요.';
  }
  if (view.pending) return '연장 결과를 확인하고 있어요.';
  if (view.entryRetryNeedsRefresh) return '출입 확인 후 확장 팝업에서 좌석 새로고침을 눌러 주세요.';
  if (view.status === 'reserved') return '좌석 이용이 시작되면 자동연장합니다.';
  if (view.status === 'empty') return '새 좌석 예약을 기다리고 있어요.';
  if (view.status === 'unsupported') return '연장할 좌석을 확인할 수 없습니다.';
  if (view.result === 'renewed') return '좌석이 연장됐습니다.';
  if (view.blocked) return view.result === 'renewed-unverified'
    ? '좌석이 연장됐습니다. 새 연장 횟수를 확인하고 있어요.'
    : '이 회차의 연장 결과를 확인할 수 없어 재시도를 보류합니다.';
  if (view.seat && view.seat.used >= view.seat.limit) return '이 좌석의 연장 가능 횟수를 모두 사용했습니다.';
  if (view.result === 'entry') return '출입 안내가 닫혔습니다. 연장 가능 여부를 확인합니다.';
  if (view.result === 'unavailable' && view.seat?.renewable)
    return '연장을 실행하지 못했습니다. 잠시 후 다시 시도합니다.';
  if (view.seat?.renewable) return '좌석 연장을 준비하고 있어요.';
  return view.seat?.canWait ? '연장 가능 시점을 기다리고 있어요.' : '이 좌석은 현재 연장할 수 없습니다.';
}

function button(root: ParentNode, selector: string, label: string) {
  return Array.from(root.querySelectorAll<HTMLButtonElement>(selector))
    .find(element => element.textContent?.trim() === label && !element.disabled);
}

function row(root: Element, label: string) {
  return Array.from(root.querySelectorAll('.ikc-panel-content li'))
    .find(element => element.querySelector('label')?.textContent?.trim() === label)
    ?.querySelector('span');
}

function textNodes(element: Element) {
  return Array.from(element.childNodes)
    .filter(node => node.nodeType === 3).map(node => node.textContent).join('').trim();
}

function endingTime(remaining: string | undefined, observedAt: number) {
  if (remaining && /^\d+$/.test(remaining)) {
    const minutes = Number(remaining);
    if (Number.isSafeInteger(minutes * 60_000)) return observedAt + minutes * 60_000;
    return;
  }
  const parts = /^(?:(\d+)\s*시간\s*)?(?:(\d+)\s*분\s*)?(?:(\d+)\s*초)?$/.exec(remaining ?? '');
  if (!parts || !parts.slice(1).some(Boolean)) return;
  return observedAt + (Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 +
    Number(parts[3] ?? 0)) * 1000;
}

export function remainingMinutes(endsAt: number, now = Date.now()) {
  return Math.max(0, Math.ceil((endsAt - now) / 60_000));
}

export function readSeatReservation(root: Element, observedAt = Date.now()) {
  const panels = root.querySelectorAll('mat-accordion > mat-expansion-panel');
  if (panels.length !== 1) return;
  const panel = panels[0]!;
  const actions = panel.querySelector('mat-action-row');
  const name = panel.querySelector('mat-panel-title .ikc-titleStatement')?.textContent
    ?.replace(/\s+/g, ' ').trim();
  const reservedAt = panel.querySelector('mat-panel-description li:first-child > span')
    ?.textContent?.trim();
  if (!actions || !name || !reservedAt) return;
  const key = JSON.stringify([name, reservedAt]);
  if (!button(actions, 'button[color="accent"]', '반납')) {
    if (button(actions, 'button[color="accent"]', '예약취소'))
      return { status: 'reserved' as const, reservationName: name, reservationKey: key };
    return;
  }
  const count = row(panel, '연장');
  const parts = count && /^(\d+)\s*\/\s*(\d+)$/.exec(textNodes(count));
  if (!parts) return;
  const [used, limit] = [Number(parts[1]), Number(parts[2])];
  if (!Number.isSafeInteger(used) || !Number.isSafeInteger(limit) || used > limit) return;

  const renew = used < limit && button(actions, 'button[color="primary"]', '연장') || undefined;
  const left = row(panel, '잔여시간');
  const remaining = left?.firstElementChild?.textContent?.trim() || left?.textContent?.trim();
  const endsAt = endingTime(remaining, observedAt);
  const seat: Seat = {
    key,
    name,
    used,
    limit,
    renewable: !!renew,
    canWait: used < limit && (renew !== undefined || count!.children.length === 0),
    ...(remaining ? { remaining } : {}),
    ...(endsAt === undefined ? {} : { endsAt }),
  };
  return { status: 'seat' as const, seat, renew };
}

export function currentSeat(root: Element, observedAt = Date.now()) {
  const reservation = readSeatReservation(root, observedAt);
  if (reservation?.status === 'seat') return reservation;
}

export function renewalConfirmation(dialog: Element | null) {
  if (dialog?.querySelector('[md-dialog-title]')?.textContent?.trim() !== '연장 확인' ||
      dialog.querySelector('[mat-dialog-content]')?.textContent?.trim() !==
        '연장하시겠습니까?') return;
  return button(dialog, '[md-dialog-actions] button[color="primary"]', '확인');
}

export function watchRenewalNotice(page: Document, onSuccess: () => void, onEntry?: () => boolean | void) {
  const selector = 'mat-snack-bar-container.toast-message';
  const existing = new Set(page.querySelectorAll(selector));
  let entryReported = !!page.getElementById('checkinGuideDialog');
  const observer = new MutationObserver(() => {
    for (const notice of page.querySelectorAll(selector)) {
      if (!existing.has(notice) && notice.textContent?.trim() === '연장되었습니다.') {
        observer.disconnect();
        onSuccess();
        return;
      }
    }
    if (!entryReported && page.getElementById('checkinGuideDialog')) {
      entryReported = onEntry?.() !== false;
    }
  });
  observer.observe(page.body, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
}

// OASIS keeps a JSON login profile on its own origin. Only the patron ID leaves
// this document. The profile and its credential fields are never forwarded.
export function libraryAccount(cookies: string, now = Date.now()) {
  const prefix = 'LOPE_PYXIS3_SSU=';
  const value = cookies.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(prefix));
  if (!value) return;
  try {
    const { id, expireDate } = JSON.parse(decodeURIComponent(value.slice(prefix.length)));
    if (typeof expireDate !== 'string' || !(Date.parse(expireDate) > now)) return;
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
    if (typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id)) return id;
  } catch {
    return;
  }
}
