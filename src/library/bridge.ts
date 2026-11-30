import { browser } from 'wxt/browser';
import {
  checkInterval, libraryLoginUrl, libraryOrigin, reservationsUrl, verificationTime,
  type LibraryAction, type LibraryResult, type LibrarySnapshot, type LibraryView, type RenewalTarget, type Seat,
} from './seat-renewal';

const alarm = 'library-renewal';
const storeKey = 'libraryPopupConnections';
const actions: readonly LibraryAction[] = ['status', 'connect', 'refresh', 'renew', 'auto-on', 'auto-off'];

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
  lastRead?: number;
  checkedAt?: number;
  auto?: { key: string; used: number };
  job?: Job;
  uncertainRound?: { name: string; used: number };
  result?: LibraryResult;
};
type Scope = { link?: Link; claims: Record<string, true> };
type Scopes = Partial<Record<'regular' | 'private', Scope>>;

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
    if (Object.values(scopes ?? {}).some(scope => scope?.link?.job || scope?.link?.auto)) {
      if (!(await browser.alarms.get(alarm)))
        await browser.alarms.create(alarm, { periodInMinutes: 1 });
    } else {
      await browser.alarms.clear(alarm);
    }
  }

  function claim(account: string, seat: { key: string; used: number }) {
    return JSON.stringify([account, seat.key, seat.used]);
  }

  function finish(link: Link, result: LibraryResult) {
    if ((result === 'unknown' || result === 'renewed-unverified') && link.job) {
      link.uncertainRound = { name: link.job.name, used: link.job.used };
    }
    delete link.job;
    if (result !== 'renewed') delete link.auto;
    link.result = result;
  }

  function blocked(scope: Scope, link: Link) {
    const { account, seat, job, uncertainRound } = link;
    return !!(job || (account && seat && (
      scope.claims[claim(account, seat)] ||
      (uncertainRound?.name === seat.name && uncertainRound.used === seat.used)
    )));
  }

  function startLoading(link: Link, previousDocument?: string) {
    delete link.seat;
    delete link.loginPage;
    delete link.lastRead;
    if (previousDocument) link.previousDocument = previousDocument;
    link.status = 'loading';
  }

  async function observe(link: Link, page: LibrarySnapshot) {
    const returningFromLogin = link.status === 'login' && link.loginPage && !link.loginReturnAttempted;
    delete link.seat;
    delete link.loginPage;
    delete link.previousDocument;
    link.lastRead = Date.now();
    link.status = page.status;
    if (page.status === 'login' || (link.account && page.account && page.account !== link.account)) {
      if (link.job) finish(link, link.job.acknowledged ? 'renewed-unverified' : 'unknown');
      else if (link.auto) finish(link, 'changed');
      if (page.status !== 'login') {
        link.status = 'disconnected';
        link.result = 'changed';
      } else if (link.result === 'renewed') {
        delete link.result;
      }
      if (page.status === 'login') link.loginPage = page.loginPage;
      delete link.account;
      delete link.uncertainRound;
      return;
    }
    if (!page.account) return;
    link.account = page.account;
    if (page.status === 'away') {
      if (link.job) finish(link, link.job.acknowledged ? 'renewed-unverified' : 'unknown');
      else delete link.auto;
      if (returningFromLogin) {
        link.loginReturnAttempted = true;
        const tab = await browser.tabs.update(link.tabId, { url: reservationsUrl }).catch(() => undefined);
        if (tab) startLoading(link, page.documentId);
        else link.status = 'load-error';
      }
      return;
    }
    if (page.status !== 'loading') delete link.loginReturnAttempted;
    if (page.status === 'seat') link.seat = page.seat;
    const { job, seat, auto, uncertainRound } = link;
    if (seat && uncertainRound &&
        (seat.name !== uncertainRound.name || seat.used > uncertainRound.used)) {
      delete link.uncertainRound;
    }
    if (page.status === 'entry' && (job || auto)) {
      finish(link, 'entry');
      return;
    }
    if (job) {
      if (page.documentId === job.documentId && page.renewedAttempt === job.id) {
        job.acknowledged = true;
        link.result = 'renewed';
      }
      if (seat && ((seat.key === job.key && seat.used > job.used) ||
          (job.acknowledged && seat.name === job.name && seat.used === job.used + 1))) {
        if (auto && seat.canWait) link.auto = { key: seat.key, used: seat.used };
        else delete link.auto;
        finish(link, 'renewed');
      }
    } else if (auto) {
      if (page.status === 'empty' || page.status === 'unsupported' ||
          (seat && (seat.key !== auto.key || seat.used !== auto.used))) {
        finish(link, 'changed');
      } else if (seat && !seat.canWait) {
        finish(link, seat.used >= seat.limit ? 'limit' : 'unavailable');
      }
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
    if (!seat?.renewable || !account || account !== page.account || blocked(scope, link)) return;
    const key = claim(account, seat);
    const attemptId = crypto.randomUUID();
    scope.claims[key] = true;
    delete link.result;
    link.job = {
      id: attemptId, documentId: page.documentId, key: seat.key, name: seat.name,
      used: seat.used, expires: Date.now() + verificationTime,
    };
    await save();
    const target: RenewalTarget = { attemptId, account, documentId: page.documentId, key: seat.key, used: seat.used };
    const response = await ask<string>(link.tabId, { type: 'LIBRARY_CONFIRM', target }, 5000);
    if (response === 'stopped') {
      delete scope.claims[key];
      finish(link, 'unavailable');
      return;
    }
    const result = await inspect(link.tabId);
    if (result) await observe(link, result);
  }

  async function check(
    scope: Scope, link: Link, action?: 'renew' | 'auto-on' | 'refresh' | 'tick', key?: string, used?: number,
  ) {
    const attempt = link.job;
    if (attempt) {
      const snapshot = await inspect(link.tabId);
      if (snapshot) await observe(link, snapshot);
      // Preserve time for the official notice before reloading this document.
      if (link.job && action && Date.now() >= attempt.expires - verificationTime + 15_000) {
        link.checkedAt = Date.now();
        const page = await query(link.tabId, true);
        if (page) await observe(link, page);
      }
      if (link.job && Date.now() >= attempt.expires) {
        finish(link, attempt.acknowledged ? 'renewed-unverified' : 'unknown');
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
      delete link.auto;
      await save();
      return;
    }
    await observe(link, page);
    const seat = link.seat;
    const selected = seat && seat.key === key && seat.used === used;
    if (action === 'auto-on' && selected && seat.canWait && !blocked(scope, link)) {
      link.auto = { key: seat.key, used: seat.used };
      delete link.result;
    }
    if (page?.status === 'seat' && seat?.renewable) {
      const manual = action === 'renew' && selected;
      const automatic = (action === 'tick' || action === 'auto-on') &&
        link.auto?.key === seat.key && link.auto.used === seat.used;
      if (manual || automatic) await confirm(scope, link, page);
    }
    await save();
  }

  function view(scope: Scope): LibraryView {
    const link = scope.link;
    if (!link) return { status: 'disconnected' };
    return {
      status: link.status,
      ...(link.seat ? { seat: link.seat } : {}),
      autoEnabled: !!link.auto,
      ...(link.job && !link.job.acknowledged ? { pending: 'checking' as const } : {}),
      ...(link.result ? { result: link.result } : {}),
      blocked: blocked(scope, link),
    };
  }

  async function openTab(privateWindow: boolean, url: string, windowId?: number) {
    const window = windowId === undefined || windowId < 0
      ? await browser.windows.getLastFocused({ windowTypes: ['normal'] })
      : await browser.windows.get(windowId);
    if (window.incognito !== privateWindow || window.id === undefined) return;
    return browser.tabs.create({ url, windowId: window.id, active: true });
  }

  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== browser.runtime.id || !message || typeof message !== 'object') return;
    if (message.type === 'LIBRARY_PAGE') {
      const tabId = sender.tab?.id;
      if (tabId === undefined || sender.frameId !== 0 || !sender.url?.startsWith(libraryOrigin + '/')) return;
      void serial(async state => {
        const link = state[sender.tab?.incognito ? 'private' : 'regular']?.link;
        if (link?.tabId !== tabId) return;
        const page = await inspect(tabId);
        if (!page || page.status === 'loading' || page.documentId === link.previousDocument) return;
        await observe(link, page);
        await save();
      }).catch(() => {});
      respond(true);
      return;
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
      if (!context) return { status: 'error' };
      return serial(async state => {
        const scope = state[context.incognito ? 'private' : 'regular'] ??= { claims: {} };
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
              if (url) {
                if (existing.job) finish(existing, existing.job.acknowledged ? 'renewed-unverified' : 'unknown');
                else delete existing.auto;
                delete existing.loginReturnAttempted;
                startLoading(existing, page?.documentId);
                await save();
              } else if (page && page.status !== 'loading') {
                if (existing.status === 'disconnected') delete existing.result;
                await observe(existing, page);
                await save();
              }
              return view(scope);
            }
            delete scope.link;
            await save();
          }
          const tab = await openTab(context.incognito, reservationsUrl, context.windowId);
          if (tab?.id === undefined) return { status: 'error' };
          scope.link = { tabId: tab.id, status: 'loading' };
          await save();
          return view(scope);
        }
        const link = scope.link;
        if (!link) return view(scope);
        if (action === 'auto-off' && link.auto) {
          delete link.auto;
          await save();
        } else if (action === 'refresh' && link.status !== 'disconnected') {
          await check(scope, link, 'refresh');
        } else if (action === 'status' && (link.job || link.lastRead === undefined) && link.status !== 'disconnected') {
          await check(scope, link);
        } else if (action === 'status' && (link.status === 'seat' || link.status === 'empty' || link.status === 'loading') &&
            Date.now() - Math.max(link.checkedAt ?? 0, link.lastRead ?? 0) >= checkInterval) {
          await check(scope, link, 'tick');
        } else if ((action === 'renew' || action === 'auto-on') && !link.auto && link.account && link.seat &&
            link.seat.key === message.key && link.seat.used === message.used && !blocked(scope, link)) {
          await check(scope, link, action, message.key, message.used);
        }
        return view(scope);
      });
    })().then(respond, () => respond({ status: 'error' } satisfies LibraryView));
    return true;
  });

  browser.alarms.onAlarm.addListener(event => {
    if (event.name !== alarm) return;
    void serial(async state => {
      for (const scope of Object.values(state)) {
        const link = scope?.link;
        if (link && (link.job || link.auto) && Date.now() - (link.checkedAt ?? 0) >= checkInterval) {
          await check(scope, link, 'tick');
        }
      }
    }).catch(() => {});
  });

  browser.tabs.onRemoved.addListener(tabId => {
    void serial(async state => {
      for (const scope of Object.values(state)) {
        if (scope?.link?.tabId !== tabId) continue;
        delete scope.link;
        await save();
      }
    }).catch(() => {});
  });
}
