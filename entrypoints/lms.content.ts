import { logger } from '../src/logging';
import { createPanel } from '../src/ui/panel';
import { emptySection, assignmentSection, videoSection, plannerSection, type PanelState } from '../src/ui/model';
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
import { startPlannerSession } from '../src/lms/planner-session';
import { createTaskChecks, hasSavingChecks } from '../src/ui/task-checks';
import { startPersonalSession } from '../src/personal/session';
import { initializeDebugLogging } from '../src/debug-settings';

export default defineContentScript({
  matches: PAGE_MATCHES,
  allFrames: true,
  runAt: 'document_idle',
  world: 'ISOLATED',
  cssInjectionMode: 'ui',
  async main(ctx) {
    if (!isCanvasUrl(location.href) || ctx.isInvalid) return;
    await initializeDebugLogging(ctx.signal);
    if (ctx.isInvalid) return;

    let initialized = false;
    let mountGeneration = 0;
    let panelPromise: ReturnType<typeof createPanel> | undefined;
    let session: AbortController | undefined;
    let panel: Awaited<ReturnType<typeof createPanel>> | undefined;
    let personalController: AbortController | undefined;
    let personalUser = '';
    let personal: ReturnType<typeof startPersonalSession> | undefined;
    let planner: ReturnType<typeof startPlannerSession> | undefined;
    let state: PanelState = { busy: false, message: '', assignments: emptySection(), videos: emptySection() };
    const courseNames = new Map<string, string>();
    const clearPlanner = () => { courseNames.clear(); state = { ...state, planner: emptySection() }; };
    const paint = () => panel?.update(state);
    const reset = (message: string, busy = false) => { state = { ...state, busy, message, assignments: emptySection(busy ? 'loading' : 'idle'), videos: emptySection(busy ? 'loading' : 'idle') }; paint(); };
    const clearPersonal = () => { personalController?.abort(); personalUser = ''; personal = undefined; delete state.personal; delete state.termIds; };
    const checks = createTaskChecks(() => state, async command => {
      if (command.row.type === '개인') {
        if (!planner) throw new Error('ACCOUNT_CHANGED');
        return planner.set(command.row.key.slice('planner:'.length), command.checked);
      }
      if (!personal || !command.record) throw new Error('ACCOUNT_CHANGED');
      return personal.setAndWait(command.record);
    }, value => { state = { ...state, checks: value }; paint(); });
    const failAll = () => { stopCollection(); session?.abort(); clearPersonal(); clearPlanner(); checks.clear(); reset('사용자 정보를 확인하지 못했습니다. 새로고침으로 다시 확인해 주세요.'); };

    let stopDetection = () => {};
    let courseController: AbortController | undefined;
    let unlockTimer: ReturnType<typeof setTimeout> | undefined;
    const stopCollection = () => {
      clearTimeout(unlockTimer);
      unlockTimer = undefined;
      courseController?.abort();
    };
    ctx.signal.addEventListener('abort', () => { stopCollection(); session?.abort(); clearPersonal(); checks.clear(); panel?.remove(); }, { once: true });
    const onTermScope = (scope: TermScope, user: CurrentUser, automatic = false) => {
      stopCollection();
      if (ctx.isInvalid) return;
      if (scope.status !== 'CONFIRMED') {
        state.termIds = [];
        reset(scope.status === 'NONE' ? 'LMS에서 학기를 선택해 주세요.' : scope.status === 'PENDING' ? '학기 선택 정보를 기다리고 있습니다.' : '학기 정보를 확인하지 못했습니다. 새로고침으로 다시 시도해 주세요.');
        return;
      }
      state.termIds = scope.ids;
      if (!automatic) reset('선택한 학기의 목록을 조회하고 있습니다.', true);
      else { state = { ...state, busy: true, message: '', assignments: emptySection('loading') }; paint(); }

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
            logger.warn('ASSIGNMENTS', 'ACCOUNT_CHANGED');
            failAll();
            return;
          }
        }
        const courses = await reportCourses(scope.ids, signal);
        if (signal.aborted) return;
        if (!courses) { reset('과목을 조회하지 못했습니다. 새로고침으로 다시 시도해 주세요.'); return; }
        if (isCurrentScope()) {
          courses.forEach(course => courseNames.set(course.id, course.name));
          if (state.planner) state = { ...state, planner: { ...state.planner, rows: state.planner.rows.map(row => {
            const name = row.courseId && courseNames.get(row.courseId);
            return name ? { ...row, courseName: name } : row;
          }) } };
          paint();
        }
        if (!automatic) {
          const canContinue = await reportPendingVideos(scope.ids, courses, user, signal, result => {
            if (!isCurrentScope()) return;
            if (result.fatal) { failAll(); return; }
            const section = videoSection(result);
            section.rows.forEach(row => { row.termId = courses.find(c => c.id === row.courseId)?.termId!; });
            state = { ...state, videos: section }; paint();
          });
          if (!canContinue || signal.aborted) return;
        }
        const nextUnlockAt = await reportAssignments(courses, user, signal, result => {
          if (!isCurrentScope()) return;
          if (result.fatal) { failAll(); return; }
          const section = assignmentSection(result);
          section.rows.forEach(row => { row.termId = courses.find(c => c.id === row.courseId)?.termId!; });
          state = { ...state, assignments: section }; paint();
        });
        if (!isCurrentScope()) return;
        state = { ...state, busy: false, message: '' }; paint();
        if (nextUnlockAt === null) return;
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
        if (!signal.aborted) logger.warn('ASSIGNMENTS',
          error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
        if (isCurrentScope()) failAll();
      });
    };
    const startSession = () => {
      if (ctx.isInvalid || !isDashboard(document) || hasSavingChecks(state)) return;
      stopCollection(); session?.abort(); session = new AbortController();
      const signal = session.signal;
      checks.clear(); planner = undefined; clearPlanner(); state = { ...state, planner: emptySection('loading') };
      reset('학습 정보를 조회하고 있습니다.', true);
      void reportCurrentUser(signal).then(user => {
        if (signal.aborted) return;
        if (!user) { failAll(); return; }
        planner = startPlannerSession(user, signal, result => {
          if (signal.aborted || ctx.isInvalid || !isDashboard(document)) return;
          if (result.fatal) { failAll(); return; }
          state = { ...state, planner: plannerSection(result, courseNames) }; paint();
          if (result.status !== 'failed') checks.clearErrors(result.items.filter(note => note.markedComplete !== null).map(note => `planner:${note.id}`));
        });
        if (personalUser !== user.id + ':' + user.loginId) {
          clearPersonal(); personalUser = user.id + ':' + user.loginId; personalController = new AbortController();
          const personalSignal = personalController.signal;
          personal = startPersonalSession(user, personalSignal, view => { if (!personalSignal.aborted) { state = { ...state, personal: view }; if (view.status === 'auth') { failAll(); return; } checks.clearErrors(view.records.filter(record => !view.itemStates?.some(item => item.key === record.snapshot.key)).map(record => record.snapshot.key)); paint(); } });
        } else void personal?.sync();
        return reportTermScope(user, document, signal, scope => { if (!signal.aborted) onTermScope(scope, user); });
      }).catch(() => { if (!signal.aborted) failAll(); });
    };
    const detect = () => {
      if (initialized || ctx.isInvalid) return;
      stopDetection();
      stopDetection = waitForDashboard(document, () => {
        initialized = true;
        void reportReady();
        const generation = ++mountGeneration;
        void (async () => {
          panel = await (panelPromise ??= createPanel(ctx, () => { if (!state.busy && !hasSavingChecks(state)) startSession(); }, (row, checked) => { if (!ctx.isInvalid && session && !session.signal.aborted) void checks.toggle(row, checked); }));
          if (generation !== mountGeneration || ctx.isInvalid || !isDashboard(document)) return;
          panel.mount(); startSession();
        })().catch(() => { initialized = false; logger.warn('UI', 'UNAVAILABLE'); });
      }, ctx.signal);
    };
    let main: Element | null = document.querySelector('.xn-main-section');
    const observer = new MutationObserver(() => {
      const current = document.querySelector('.xn-main-section');
      if (initialized && !isDashboard(document)) {
        initialized = false; stopCollection(); session?.abort(); clearPersonal(); clearPlanner(); checks.clear(); panel?.remove();
      } else if (initialized && (current !== main || !panel?.connected()) && panel) {
        panel.remove(); panel.mount(); paint();
      }
      main = current;
      if (!initialized && isDashboard(document)) detect();
    });
    observer.observe(document, { childList: true, subtree: true });
    ctx.signal.addEventListener('abort', () => { observer.disconnect(); stopDetection(); }, { once: true });
    ctx.addEventListener(window, 'wxt:locationchange', detect);
    detect();
  },
});
