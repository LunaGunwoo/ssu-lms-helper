import { defineContentScript } from 'wxt/utils/define-content-script';
import { isDashboard, waitForDashboard } from '../src/dashboard';
import { isCanvasUrl, PAGE_MATCHES } from '../src/messaging/ready';
import { reportReady } from '../src/messaging/report-ready';
import { getCurrentUser, reportCurrentUser, type CurrentUser } from '../src/lms/current-user';
import { LmsRequestError } from '../src/lms/client';
import { readTermSelection } from '../src/term-selection';
import { reportTermScope, type TermScope } from '../src/lms/terms';
import { reportCourses } from '../src/lms/courses';
import { reportAssignments } from '../src/lms/assignments';
import { reportPendingVideos } from '../src/lms/pending-videos';

export default defineContentScript({
  matches: PAGE_MATCHES,
  allFrames: true,
  runAt: 'document_idle',
  world: 'ISOLATED',
  main(ctx) {
    if (!isCanvasUrl(location.href) || ctx.isInvalid) return;

    let initialized = false;
    let stopDetection = () => {};
    let courseController: AbortController | undefined;
    let unlockTimer: ReturnType<typeof setTimeout> | undefined;
    const stopCollection = () => {
      clearTimeout(unlockTimer);
      unlockTimer = undefined;
      courseController?.abort();
    };
    ctx.signal.addEventListener('abort', stopCollection, { once: true });
    const onTermScope = (scope: TermScope, user: CurrentUser, automatic = false) => {
      stopCollection();
      if (ctx.isInvalid || scope.status !== 'CONFIRMED') return;
      courseController = new AbortController();
      const signal = courseController.signal;
      const isCurrentScope = () => {
        if (signal.aborted || ctx.isInvalid || !isDashboard(document)) return false;
        const selection = readTermSelection(document);
        return selection.status === 'SELECTED' && selection.ids.join(',') === scope.ids.join(',');
      };
      const collect = async () => {
        if (automatic) {
          if (!isCurrentScope()) return;
          const current = await getCurrentUser(signal);
          if (!isCurrentScope()) return;
          if (current.id !== user.id || current.loginId !== user.loginId) {
            console.warn('[ssu-lms-helper]', 'ASSIGNMENTS', 'ACCOUNT_CHANGED');
            return;
          }
        }
        const courses = await reportCourses(scope.ids, signal);
        if (!courses || signal.aborted) return;
        if (!automatic) {
          const canContinue = await reportPendingVideos(scope.ids, courses, user, signal);
          if (!canContinue || signal.aborted) return;
        }
        const nextUnlockAt = await reportAssignments(courses, user, signal);
        if (nextUnlockAt === null || !isCurrentScope()) return;
        const schedule = () => {
          if (!isCurrentScope()) return;
          unlockTimer = setTimeout(() => {
            unlockTimer = undefined;
            if (!isCurrentScope()) return;
            if (Date.now() < nextUnlockAt) schedule();
            else onTermScope(scope, user, true);
          }, Math.min(Math.max(nextUnlockAt - Date.now(), 0), 2_147_483_647));
        };
        schedule();
      };
      void collect().catch(error => {
        if (!signal.aborted) console.warn('[ssu-lms-helper]', 'ASSIGNMENTS',
          error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
      });
    };
    const detect = () => {
      if (initialized || ctx.isInvalid) return;
      stopDetection();
      stopDetection = waitForDashboard(document, () => {
        initialized = true;
        void reportReady();
        void reportCurrentUser(ctx.signal).then(user => {
          if (user && !ctx.isInvalid) return reportTermScope(user, document, ctx.signal, scope => onTermScope(scope, user));
        });
      }, ctx.signal);
    };
    ctx.addEventListener(window, 'wxt:locationchange', detect);
    detect();
  },
});
