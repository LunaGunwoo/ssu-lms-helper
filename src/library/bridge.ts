import { browser } from 'wxt/browser';
import {
  checkInterval, libraryLoginUrl, libraryOrigin, reservationsPath, reservationsUrl, verificationTime,
  type LibraryAction, type LibraryResult, type LibrarySnapshot, type LibraryView, type RenewalTarget, type Seat,
} from './seat-renewal';

const alarm = 'library-renewal';
const storeKey = 'libraryPopupConnections';
const actions: readonly LibraryAction[] = ['status', 'connect', 'refresh'];

type Job = {
  id: string;
  documentId: string;
  key: string;
  name: string;
  used: number;
  expires: number;
  acknowledged?: boolean;
};
type Link = {
  tabId: number;
  account?: string;
  status: LibraryView['status'];
  loginPage?: boolean;
  loginReturnAttempted?: boolean;
  previousDocument?: string;
  seat?: Seat;
  reservationName?: string;
  lastRead?: number;
  checkedAt?: number;
  job?: Job;
  result?: LibraryResult;
};
type Round = Pick<Job, 'key' | 'name' | 'used'>;
type Scope = {
  link?: Link;
  claims: Record<string, true | 'completed'>;
  entryRetries?: Partial<Record<string, boolean>>;
  uncertainRounds?: Partial<Record<string, Round>>;
};
type Scopes = Partial<Record<'regular' | 'private', Scope>>;

function watching(link: Link) {
  return link.status !== 'away' && link.status !== 'disconnected';
}

async function ask<T>(tabId: number, message: object, timeout: number): Promise<T | undefined> {
  let timer: ReturnType<typeof globalThis.setTimeout> | number | undefined;
  try {
    return await Promise.race([
      browser.tabs.sendMessage(tabId, message, { frameId: 0 }) as Promise<T>,
      new Promise<undefined>(resolve => { timer = setTimeout(resolve, timeout); }),
    ]);
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}

function inspect(tabId: number) {
  return ask<LibrarySnapshot>(tabId, { type: 'LIBRARY_INSPECT' }, 1000);
}

async function ready(tabId: number, previousDocument?: string) {
  const deadline = Date.now() + 7000;
  let page: LibrarySnapshot | undefined;
  do {
    page = await inspect(tabId);
    if (page && page.documentId !== previousDocument && page.status !== 'loading') return page;
    if (Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (Date.now() < deadline);
  return page?.documentId !== previousDocument ? page : undefined;
}

export function installLibraryBridge() {
  let queue = Promise.resolve();
  let scopes: Scopes | undefined;

  function serial<T>(work: (state: Scopes) => Promise<T>) {
    const current = queue.then(async () => {
      scopes ??= (await browser.storage.session.get(storeKey))[storeKey] as Scopes ?? {};
      return work(scopes);
    });
    queue = current.then(() => {}, () => { scopes = undefined; });
    return current;
  }

  async function save() {
    await browser.storage.session.set({ [storeKey]: scopes });
    if (Object.values(scopes ?? {}).some(scope => scope?.link && watching(scope.link))) {
      if (!(await browser.alarms.get(alarm)))
        await browser.alarms.create(alarm, { periodInMinutes: 1 });
    } else {
      await browser.alarms.clear(alarm);
    }
    for (const scope of Object.values(scopes ?? {})) {
      if (scope?.link)
        void browser.tabs.sendMessage(scope.link.tabId, { type: 'LIBRARY_TAB_CHANGED' }, { frameId: 0 }).catch(() => {});
    }
  }

  function claim(account: string, seat: { key: string; used: number }) {
    return JSON.stringify([account, seat.key, seat.used]);
  }

  function finish(scope: Scope, link: Link, result: LibraryResult) {
    if (result === 'renewed' && link.job && link.account)
      scope.claims[claim(link.account, link.job)] = 'completed';
    if ((result === 'unknown' || result === 'renewed-unverified') && link.job && link.account) {
      const { key, name, used } = link.job;
      (scope.uncertainRounds ??= {})[JSON.stringify(link.account)] = { key, name, used };
    }
    delete link.job;
    link.result = result;
  }

  // Only a fresh, authenticated empty list retires completed rounds.
  function retireCompleted(account: string) {
    const prefix = '[' + JSON.stringify(account) + ',';
    for (const scope of Object.values(scopes ?? {})) {
      for (const [key, status] of Object.entries(scope.claims)) {
        if (status === 'completed' && key.startsWith(prefix)) delete scope.claims[key];
      }
      for (const key of Object.keys(scope.entryRetries ?? {})) {
        if (key.startsWith(prefix)) delete scope.entryRetries?.[key];
      }
    }
  }

  function blocked(link: Link) {
    const { account, seat, job } = link;
    if (job) return true;
    if (!account || !seat) return false;
    const key = claim(account, seat);
    return Object.values(scopes ?? {}).some(scope => {
      const uncertain = scope.uncertainRounds?.[JSON.stringify(account)];
      return scope.claims[key] || (uncertain?.name === seat.name && uncertain.used === seat.used);
    });
  }

  function retryOwner(key: string) {
    return Object.values(scopes ?? {}).find(scope => scope.entryRetries?.[key] !== undefined);
  }

  function retryKey(link: Link) {
    return link.account && link.seat ? claim(link.account, link.seat) : undefined;
  }

  function eligible(link: Link, manual = false) {
    const key = retryKey(link);
    if (link.status !== 'seat' || !link.seat?.renewable || !key || blocked(link)) return false;
    const owner = retryOwner(key);
    if (owner?.link?.status === 'entry' && owner.link.account === link.account) return false;
    return manual || owner?.entryRetries?.[key] !== true;
  }

  function startLoading(link: Link, previousDocument?: string) {
    delete link.seat;
    delete link.reservationName;
    delete link.loginPage;
    delete link.lastRead;
    if (previousDocument) link.previousDocument = previousDocument;
    link.status = 'loading';
  }

  async function observe(scope: Scope, link: Link, page: LibrarySnapshot) {
    const returningFromLogin = link.loginPage && !link.loginReturnAttempted;
    const previousSeat = link.seat;
    delete link.seat;
    delete link.reservationName;
    delete link.loginPage;
    delete link.previousDocument;
    link.lastRead = Date.now();
    link.status = page.status;
    if (page.status === 'login') {
      link.loginPage = page.loginPage;
      return;
    }
    if (!page.account) return;
    if (link.account && page.account !== link.account) {
      if (link.job) finish(scope, link, link.job.acknowledged ? 'renewed-unverified' : 'unknown');
      link.status = 'disconnected';
      link.result = 'changed';
      return;
    }
    link.account = page.account;
    if (page.status === 'away') {
      if (returningFromLogin) {
        link.loginReturnAttempted = true;
        const tab = await browser.tabs.update(link.tabId, { url: reservationsUrl }).catch(() => undefined);
        if (tab) startLoading(link, page.documentId);
        else link.status = 'load-error';
      } else if (link.job) finish(scope, link, link.job.acknowledged ? 'renewed-unverified' : 'unknown');
      return;
    }
    if (page.status !== 'loading') delete link.loginReturnAttempted;
    if (page.status === 'seat') link.seat = page.seat;
    if (page.status === 'reserved') link.reservationName = page.reservationName;
    const { job, seat } = link;
    const accountKey = JSON.stringify(page.account);
    const uncertain = scope.uncertainRounds?.[accountKey];
    if (uncertain && ((page.status === 'reserved' && page.reservationKey !== uncertain.key) ||
        (seat && (seat.name !== uncertain.name || seat.used > uncertain.used)))) {
      delete scope.uncertainRounds?.[accountKey];
    }
    if (job) {
      if (page.documentId === job.documentId && page.renewedAttempt === job.id) {
        job.acknowledged = true;
        link.result = 'renewed';
      }
      if (seat && ((seat.key === job.key && seat.used > job.used) ||
          (job.acknowledged && seat.name === job.name && seat.used === job.used + 1))) {
        finish(scope, link, 'renewed');
      } else if (!job.acknowledged && page.documentId === job.documentId && page.entryAttempt === job.id) {
        const key = claim(page.account, job);
        delete scope.claims[key];
        const retries = (retryOwner(key) ?? scope).entryRetries ??= {};
        retries[key] ??= false;
        finish(scope, link, 'entry');
      }
    } else if (page.status === 'empty' || page.status === 'reserved' ||
        (seat && previousSeat && seat.key !== previousSeat.key) ||
        (seat && link.result === 'entry' && !retryOwner(claim(page.account, seat)))) {
      delete link.result;
    }
  }

  async function query(tabId: number, fresh: boolean, previousDocument?: string) {
    const page = await ready(tabId, previousDocument);
    // Keep the login form or an open dialog in place while the user acts.
    if (!fresh || previousDocument || !page || page.status === 'entry' || page.status === 'login' ||
        page.status === 'busy' || page.status === 'loading' || page.status === 'away')
      return page;
    await browser.tabs.reload(tabId);
    return ready(tabId, page.documentId);
  }

  async function confirm(scope: Scope, link: Link, page: LibrarySnapshot) {
    const seat = link.seat;
    const account = link.account;
    if (!seat?.renewable || !account || account !== page.account || blocked(link)) return;
    const key = claim(account, seat);
    const attemptId = crypto.randomUUID();
    const entryRetries = retryOwner(key)?.entryRetries;
    const firstEntryRetry = entryRetries?.[key] === false;
    if (firstEntryRetry) entryRetries[key] = true;
    scope.claims[key] = true;
    delete link.result;
    link.job = {
      id: attemptId, documentId: page.documentId, key: seat.key, name: seat.name,
      used: seat.used, expires: Date.now() + verificationTime,
    };
    await save();
    const target: RenewalTarget = { attemptId, account, documentId: page.documentId, key: seat.key, used: seat.used };
    const response = await ask<string>(link.tabId, { type: 'LIBRARY_CONFIRM', target, view: view(scope) }, 5000);
    if (response === 'stopped') {
      delete scope.claims[key];
      if (firstEntryRetry) entryRetries[key] = false;
      finish(scope, link, 'unavailable');
      return;
    }
    const result = await inspect(link.tabId);
    if (result) await observe(scope, link, result);
  }

  async function check(
    scope: Scope, link: Link, action?: 'refresh' | 'tick' | 'transition',
  ) {
    const attempt = link.job;
    if (attempt) {
      const snapshot = await inspect(link.tabId);
      if (snapshot) await observe(scope, link, snapshot);
      // Preserve time for the official notice before reloading this document.
      if (link.job && action && Date.now() >= attempt.expires - verificationTime + 15_000) {
        link.checkedAt = Date.now();
        const page = await query(link.tabId, true);
        if (page) await observe(scope, link, page);
      }
      if (link.job && Date.now() >= attempt.expires) {
        finish(scope, link, attempt.acknowledged ? 'renewed-unverified' : 'unknown');
      }
      await save();
      return;
    }
    if (action) link.checkedAt = Date.now();
    const page = await query(link.tabId, !!action, link.previousDocument);
    if (!page || page.status === 'loading') {
      startLoading(link);
      link.lastRead = Date.now();
      link.status = 'load-error';
      await save();
      return;
    }
    await observe(scope, link, page);
    if (action && link.status === 'empty' && link.account && page.account === link.account)
      retireCompleted(link.account);
    if (eligible(link, action === 'refresh')) await confirm(scope, link, page);
    await save();
  }

  function view(scope: Scope): LibraryView {
    const link = scope.link;
    if (!link) return { status: 'disconnected' };
    const key = retryKey(link);
    return {
      status: link.status,
      ...(link.seat ? { seat: link.seat } : {}),
      ...(link.reservationName ? { reservationName: link.reservationName } : {}),
      ...(key && retryOwner(key)?.entryRetries?.[key] === true && !blocked(link) ? { entryRetryNeedsRefresh: true } : {}),
      ...(link.job && !link.job.acknowledged ? { pending: 'checking' as const } : {}),
      ...(link.result ? { result: link.result } : {}),
      blocked: blocked(link),
    };
  }

  async function runAction(scope: Scope, action: LibraryAction) {
    const link = scope.link;
    if (!link || !watching(link)) return view(scope);
    if (action === 'refresh') {
      await check(scope, link, 'refresh');
    } else if (action === 'status' && (link.job || link.lastRead === undefined)) {
      await check(scope, link);
    }
    return view(scope);
  }

  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== browser.runtime.id || !message || typeof message !== 'object') return;
    if (message.type === 'LIBRARY_PAGE') {
      const tabId = sender.tab?.id;
      if (tabId === undefined || sender.frameId !== 0 || !sender.url?.startsWith(libraryOrigin + '/')) return;
      void serial(async state => {
        const scope = state[sender.tab?.incognito ? 'private' : 'regular'];
        const link = scope?.link;
        if (!scope || !link || !watching(link) || link.tabId !== tabId) return;
        const page = await inspect(tabId);
        if (!page || page.status === 'loading' || page.documentId === link.previousDocument) return;
        const wasEligible = eligible(link);
        const hadJob = !!link.job;
        await observe(scope, link, page);
        if (!wasEligible && (!hadJob || link.result === 'entry') && eligible(link)) {
          await check(scope, link, 'transition');
        } else await save();
      }).catch(() => {});
      respond(true);
      return;
    }
    if (message.type === 'LIBRARY_TAB') {
      const tabId = sender.tab?.id;
      const url = sender.url && URL.canParse(sender.url) ? new URL(sender.url) : undefined;
      const path = url?.pathname.replace(/\/$/, '');
      const action = message.action;
      if (tabId === undefined || sender.frameId !== 0 || url?.origin !== libraryOrigin ||
          (sender.documentLifecycle && sender.documentLifecycle !== 'active') ||
          (action === 'status' ? path !== reservationsPath && path !== '/login'
            : path !== reservationsPath || action !== 'resume')) {
        respond(null);
        return;
      }
      void serial(async state => {
        const scope = state[sender.tab?.incognito ? 'private' : 'regular'];
        const link = scope?.link;
        if (!scope || link?.tabId !== tabId) return null;
        if (action === 'status') return view(scope);
        if (!watching(link) || link.job || !['empty', 'reserved'].includes(link.status) ||
            Date.now() - (link.checkedAt ?? 0) < 5000) return view(scope);
        const page = await inspect(tabId);
        if (!page || page.documentId !== message.documentId || page.status === 'login' || page.status === 'away')
          return null;
        await check(scope, link, 'tick');
        return view(scope);
      }).then(respond, () => respond(action === 'status' ? null : { status: 'error' } satisfies LibraryView));
      return true;
    }
    if (message.type !== 'LIBRARY_CARD') return;
    const action: LibraryAction = message.action;
    const popup = browser.runtime.getURL('/popup.html');
    if (sender.url !== popup || sender.tab || !actions.includes(action)) {
      respond({ status: 'error' } satisfies LibraryView);
      return;
    }

    void (async (): Promise<LibraryView> => {
      const contexts = await browser.runtime.getContexts({
        contextTypes: ['POPUP'], documentUrls: [popup],
        ...(sender.documentId ? { documentIds: [sender.documentId] } : {}),
      });
      // Chrome can omit the sender document ID for an action popup.
      const context = contexts.length === 1 ? contexts[0] : undefined;
      // A spanning popup can use the regular profile even in a private window.
      const windowId = message.windowId;
      if (!context || !Number.isInteger(windowId) || windowId < 0 ||
          (context.windowId >= 0 && context.windowId !== windowId)) return { status: 'error' };
      const window = await browser.windows.get(windowId);
      if (window.id !== windowId) return { status: 'error' };
      return serial(async state => {
        const scope = state[window.incognito ? 'private' : 'regular'] ??= { claims: {} };
        if (action === 'connect') {
          const existing = scope.link;
          if (existing) {
            const page = await inspect(existing.tabId);
            const url = page?.status === 'login' && !page.loginPage ? libraryLoginUrl
              : !page || page.status === 'away' || (page.status === 'loading' && existing.status === 'load-error')
                ? reservationsUrl : undefined;
            const tab = await browser.tabs.update(existing.tabId, {
              active: true,
              ...(url ? { url } : {}),
            }).catch(() => undefined);
            if (tab) {
              await browser.windows.update(tab.windowId, { focused: true });
              const link: Link = watching(existing) ? existing : { tabId: existing.tabId, status: 'loading' };
              scope.link = link;
              if (url) {
                delete link.loginReturnAttempted;
                startLoading(link, page?.documentId);
              } else if (page && page.status !== 'loading') {
                await observe(scope, link, page);
                if (eligible(link)) await check(scope, link, 'transition');
              }
              await save();
              return view(scope);
            }
            if (existing.job) finish(scope, existing, existing.job.acknowledged ? 'renewed-unverified' : 'unknown');
            delete scope.link;
            await save();
          }
          const tab = await browser.tabs.create({ url: reservationsUrl, windowId, active: true });
          if (tab?.id === undefined) return { status: 'error' };
          scope.link = { tabId: tab.id, status: 'loading' };
          await save();
          return view(scope);
        }
        return runAction(scope, action);
      });
    })().then(respond, () => respond({ status: 'error' } satisfies LibraryView));
    return true;
  });

  browser.alarms.onAlarm.addListener(event => {
    if (event.name !== alarm) return;
    void serial(async state => {
      for (const scope of Object.values(state)) {
        const link = scope?.link;
        if (link && watching(link) && Date.now() - (link.checkedAt ?? 0) >= checkInterval) {
          await check(scope, link, 'tick');
        }
      }
    }).catch(() => {});
  });

  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    const url = change.url ?? (change.status === 'complete' ? tab.url : undefined);
    if (url?.startsWith(libraryOrigin + '/') || (!url && change.status !== 'complete')) return;
    void serial(async state => {
      const scope = state[tab.incognito ? 'private' : 'regular'];
      const link = scope?.link;
      if (!scope || !link || !watching(link) || link.tabId !== tabId) return;
      // A tab URL can be withheld outside our host permissions.
      if (!url && await ready(tabId)) return;
      if (link.job) finish(scope, link, link.job.acknowledged ? 'renewed-unverified' : 'unknown');
      startLoading(link);
      link.status = 'away';
      await save();
    }).catch(() => {});
  });

  browser.tabs.onRemoved.addListener(tabId => {
    void serial(async state => {
      for (const scope of Object.values(state)) {
        if (scope?.link?.tabId !== tabId) continue;
        const { link } = scope;
        if (link.job) finish(scope, link, link.job.acknowledged ? 'renewed-unverified' : 'unknown');
        delete scope.link;
        await save();
      }
    }).catch(() => {});
  });
}
