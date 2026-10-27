import { defineContentScript } from 'wxt/utils/define-content-script';
import { waitForDashboard } from '../src/dashboard';
import { isCanvasUrl, PAGE_MATCHES } from '../src/messaging/ready';
import { reportReady } from '../src/messaging/report-ready';
import { reportCurrentUser } from '../src/lms/current-user';
import { reportTermScope, type TermScope } from '../src/lms/terms';
import { reportCourses } from '../src/lms/courses';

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
    ctx.signal.addEventListener('abort', () => courseController?.abort(), { once: true });
    const onTermScope = (scope: TermScope) => {
      courseController?.abort();
      if (ctx.isInvalid || scope.status !== 'CONFIRMED') return;
      courseController = new AbortController();
      void reportCourses(scope.ids, courseController.signal);
    };
    const detect = () => {
      if (initialized || ctx.isInvalid) return;
      stopDetection();
      stopDetection = waitForDashboard(document, () => {
        initialized = true;
        void reportReady();
        void reportCurrentUser(ctx.signal).then(user => {
          if (user && !ctx.isInvalid) return reportTermScope(user, document, ctx.signal, onTermScope);
        });
      }, ctx.signal);
    };
    ctx.addEventListener(window, 'wxt:locationchange', detect);
    detect();
  },
});
