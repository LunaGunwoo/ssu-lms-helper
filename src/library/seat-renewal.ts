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

export type LibrarySnapshot = LibraryPage & { documentId: string; account?: string; renewedAttempt?: string };
export type LibraryAction = 'status' | 'connect' | 'refresh' | 'renew' | 'auto-on' | 'auto-reserve' | 'auto-off';
export type LibraryTarget = { key: string; used?: number };
export type LibraryResult = 'renewed' | 'renewed-unverified' | 'entry' | 'unknown' | 'changed' | 'limit' | 'unavailable';
export type LibraryView = {
  status: LibraryPage['status'] | 'load-error' | 'disconnected' | 'error';
  seat?: Seat;
  reservationName?: string;
  reservationKey?: string;
  autoEnabled?: boolean;
  autoWaiting?: boolean;
  pending?: 'checking';
  result?: LibraryResult;
  blocked?: boolean;
};

export type RenewalTarget = { attemptId: string; documentId: string; account: string; key: string; used: number };

export function canStartLibraryAuto(view: LibraryView) {
  return !!view.seat?.canWait && !view.blocked && !view.pending;
}

export function libraryAutoControl(view: LibraryView): {
  action: 'auto-on' | 'auto-reserve'; label: string; target: LibraryTarget;
} | {
  action: 'auto-off'; label: string; target?: never;
} | undefined {
  if (view.autoWaiting) return { action: 'auto-off', label: '자동연장 예약 취소' };
  if (view.autoEnabled) return { action: 'auto-off', label: '자동연장 중지' };
  if (view.status === 'reserved' && view.reservationKey && !view.blocked && !view.pending)
    return { action: 'auto-reserve', label: '자동연장 예약', target: { key: view.reservationKey } };
  if (view.seat && canStartLibraryAuto(view)) return { action: 'auto-on', label: '자동연장 시작', target: view.seat };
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

export function watchRenewalNotice(page: Document, onSuccess: () => void) {
  const selector = 'mat-snack-bar-container.toast-message';
  const existing = new Set(page.querySelectorAll(selector));
  const observer = new MutationObserver(() => {
    for (const notice of page.querySelectorAll(selector)) {
      if (!existing.has(notice) && notice.textContent?.trim() === '연장되었습니다.') {
        observer.disconnect();
        onSuccess();
        return;
      }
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
