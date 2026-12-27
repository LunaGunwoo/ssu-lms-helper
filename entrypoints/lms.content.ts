import {preparePlannerJournal} from '../src/lms/planner-journal';
import { startPlannerRestore, type RestoreActions } from '../src/lms/planner-restore';
import { readArchivedMemo, readStoredArchive, startTrash, type LegacyArchiveCache, type PurgeAction } from "../src/lms/trash";
import {
  startPlannerDeletion,
  type DeleteActions,
} from "../src/lms/planner-delete";
import { startPlannerEditing, type EditActions } from "../src/lms/planner-edit";
import { memoFileReference, readPlannerFileMemo } from "../src/lms/planner-file";
import { startPlannerCreation } from "../src/lms/planner-create";
import type { CreateActions } from "../src/ui/planner-form";
import { logger } from "../src/logging";
import { createPanel } from "../src/ui/panel";
import {
  emptySection,
  assignmentSection,
  videoSection,
  plannerSection,
  type PanelState,
  type DetailLoader,
  type TaskRow,
} from "../src/ui/model";
import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import { isDashboard, waitForDashboard } from "../src/dashboard";
import { watchDashboardLayout } from "../src/dashboard-layout";
import { startCourseTitleLinks } from "../src/lms/course-title-links";
import { isCanvasUrl, PAGE_MATCHES } from "../src/messaging/ready";
import { reportReady } from "../src/messaging/report-ready";
import {
  getCurrentUser,
  reportCurrentUser,
  type CurrentUser,
} from "../src/lms/current-user";
import { LmsRequestError } from "../src/lms/client";
import { readTermSelection } from "../src/term-selection";
import { reportTermScope, type TermScope } from "../src/lms/terms";
import { reportCourses } from "../src/lms/courses";
import { getAssignmentDetail, reportAssignments, dueAssignmentCourses } from "../src/lms/assignments";
import { createAcademicReader, setAcademicReader, readMetadata, type MetadataReadResult } from '../src/lms/shared-read';
import { reportPendingVideos, type VideoScope } from "../src/lms/pending-videos";
import {
  learningListLink,
  moduleItemLink,
  readVideoTools,
} from "../src/lms/source-links";
import { createVideoResolver } from "../src/lms/video-links";
import { startPlannerSession } from "../src/lms/planner-session";
import { createTaskChecks, hasSavingChecks } from "../src/ui/task-checks";
import { startPersonalSession } from "../src/personal/session";
import { sourceKey } from "../src/personal/model";
import { initializeDebugLogging } from "../src/debug-settings";

export default defineContentScript({
  matches: PAGE_MATCHES,
  allFrames: true,
  runAt: "document_idle",
  world: "ISOLATED",
  cssInjectionMode: "ui",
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
    let personalUser = "";
    let personal: ReturnType<typeof startPersonalSession> | undefined;
    let planner: ReturnType<typeof startPlannerSession> | undefined;
    let editing: ReturnType<typeof startPlannerEditing> | undefined;
    let deleting: ReturnType<typeof startPlannerDeletion> | undefined;
    let restoring: ReturnType<typeof startPlannerRestore> | undefined;
    const restoreActions: RestoreActions = {restore: async e => {await restoring?.restore(e);}, recheck: async e => {await restoring?.recheck(e);}, connect: async (e,id) => {await restoring?.connect(e,id);}, retry: async e => {await restoring?.retry(e);}};
    let trash: ReturnType<typeof startTrash> | undefined;
    const purgeArchive: PurgeAction = async (entity, mutationId) =>
      (await trash?.permanent(entity, mutationId)) ?? "failed";
    const legacyArchives: LegacyArchiveCache = new Map();
    let legacyArchiveAccount: string | undefined;
    const deleteActions: DeleteActions = {
      async remove(id) {
        if (
          !deleting ||
          state.edits?.[id]?.saving ||
          state.edits?.[id]?.uncertain
        )
          return false;
        const result = await deleting.remove(id);
        return result;
      },
      async recheck(id) {
        const result = deleting ? await deleting.recheck(id) : false;
        return result;
      },
    };
    const editActions: EditActions = {
      read(id, signal) {
        if (!editing) throw new Error("ACCOUNT_CHANGED");
        return editing.read(id, signal);
      },
      async save(base, patch) {
        if (
          state.deletions?.[base.id]?.saving ||
          state.deletions?.[base.id]?.uncertain
        )
          return { status: "failed" };
        if (!editing) throw new Error("ACCOUNT_CHANGED");
        return editing.save(base, patch, () => {
          if (patch.courseId) {
            const scope = readTermSelection(document);
            if (
              scope.status !== "SELECTED" ||
              scope.ids.join(",") !== state.termIds?.join(",") ||
              !state.availableCourses?.some((c) => c.id === patch.courseId)
            )
              throw new Error("COURSE_CHANGED");
          }
        });
      },
      async recheck(id) {
        if (!editing) throw new Error("ACCOUNT_CHANGED");
        return editing.recheck(id);
      },
      clearFeedback(id) {
        editing?.clearFeedback(id);
      },
      async saveMemoTask(id, details, offset, checked, memoBody) {
        if (!editing || state.deletions?.[id]?.saving || state.deletions?.[id]?.uncertain)
          return { status: "failed" };
        return editing.saveMemoTask(id, details, offset, checked, memoBody);
      },
    };
    let creation: ReturnType<typeof startPlannerCreation> | undefined;
    const createActions: CreateActions = {
      async submit(input, retry) {
        if (!creation || !detailUser || session?.signal.aborted) return false;
        const validate = () => {
          if (input.courseId) {
            const selection = readTermSelection(document);
            if (
              selection.status !== "SELECTED" ||
              selection.ids.join(",") !== state.termIds?.join(",") ||
              !state.availableCourses?.some((c) => c.id === input.courseId)
            )
              throw new Error("COURSE_CHANGED");
          }
        };
        validate();
        return creation.submit(input, retry, validate);
      },
      async recheck() {
        await creation?.recheck();
      },
      async clearMemoRecovery(id) {
        await creation?.clearMemoRecovery(id);
      },
    };
    let detailUser: CurrentUser | undefined;
    let state: PanelState = {
      busy: false,
      message: "",
      assignments: emptySection(),
      videos: emptySection(),
    };
    const courseNames = new Map<string, string>();
    const courseModes = new Map<string, boolean | undefined>();
    const clearPlanner = () => {
      restoring = undefined;
      delete state.restorations;
      trash = undefined;
      delete state.trash;
      deleting = undefined;
      delete state.deletions;
      editing = undefined;
      delete state.edits;
      creation = undefined;
      delete state.creation;
      delete state.plannerAccount;
      delete state.availableCourses;
      courseNames.clear();
      courseModes.clear();
      state = { ...state, planner: emptySection() };
    };
    let videoLinks:PanelState['videoLinks'];
    let videoLinksKey='';
    const paint = () => {
      const tools=readVideoTools(document);
      const key=JSON.stringify([[...courseModes],tools]);
      if(key!==videoLinksKey){videoLinksKey=key;videoLinks={courses:new Map(courseModes),...tools};}
      panel?.update({
        ...state,
        videoLinks:videoLinks!,
      });
    };
    const reset = (message: string, busy = false) => {
      state = {
        ...state,
        busy,
        message,
        assignments: emptySection(busy ? "loading" : "idle"),
        videos: emptySection(busy ? "loading" : "idle"),
      };
      paint();
    };
    const clearPersonal = () => {
      personalController?.abort();
      personalUser = "";
      personal = undefined;
      delete state.personal;
      delete state.termIds;
    };
    const checks = createTaskChecks(
      () => state,
      async (command) => {
        if (command.row.type === "개인") {
          if (!planner) throw new Error("ACCOUNT_CHANGED");
          return planner.set(
            command.row.key.slice("planner:".length),
            command.checked,
          );
        }
        if (!personal || !command.record) throw new Error("ACCOUNT_CHANGED");
        return personal.setAndWait(command.record);
      },
      (value) => {
        state = { ...state, checks: value };
        paint();
      },
    );
    const failAll = () => {
      detailUser = undefined;
      legacyArchives.clear();
      legacyArchiveAccount = undefined;
      stopCollection();
      session?.abort();
      clearPersonal();
      clearPlanner();
      checks.clear();
      reset(
        "사용자 정보를 확인하지 못했습니다. 새로고침으로 다시 확인해 주세요.",
      );
    };
    const loadDetail: DetailLoader = async (row, signal) => {
      const user = detailUser;
      if (
        ctx.isInvalid ||
        !user ||
        !session ||
        session.signal.aborted
      )
        throw new LmsRequestError("ACCOUNT_CHANGED");
      const requestSignal = AbortSignal.any([signal, session.signal]);
      try {
        if (row.type === "개인") {
          let details = row.details;
          if (row.archiveMutationId) {
            const entity = /^archive:(planner:[1-9]\d*)$/.exec(row.key)?.[1];
            if (!entity || !row.archiveVersion) throw new LmsRequestError("INVALID_RESPONSE");
            const key = sourceKey(entity);
            const archive = await readStoredArchive(key, user.id, requestSignal, {
              schemaVersion: row.archiveVersion,
              mutationId: row.archiveMutationId,
            });
            if (!archive) throw new LmsRequestError("INVALID_RESPONSE");
            details = await readArchivedMemo(key, archive, user.id, requestSignal);
          }
          const ref = memoFileReference(details);
          if (ref) {
            const { body, usage } = await readPlannerFileMemo(user, ref, requestSignal, true);
            return { title: row.title, due: row.due, body: { kind: "text", value: body }, memoFileUsage: usage };
          }
          const actual = await getCurrentUser(requestSignal);
          requestSignal.throwIfAborted();
          if (actual.id !== user.id || actual.loginId !== user.loginId)
            throw new LmsRequestError("ACCOUNT_CHANGED");
          return { title: row.title, due: row.due, body: { kind: "text", value: details } };
        }
        const match = /^assignment:([1-9]\d*):([1-9]\d*)$/.exec(row.key);
        if (row.type !== "과제" || !match || (row.courseId && row.courseId !== match[1]))
          throw new LmsRequestError("INVALID_RESPONSE");
        return await getAssignmentDetail(
          user,
          match[1]!,
          match[2]!,
          requestSignal,
        );
      } catch (error) {
        if (!requestSignal.aborted) {
          const code =
            error instanceof LmsRequestError ? error.code : "REQUEST_FAILED";
          logger.warn("TASK_DETAIL", code);
          if (code === "ACCOUNT_CHANGED" || code === "AUTH_REQUIRED") failAll();
        }
        throw error;
      }
    };
    const openVideo = (row: TaskRow) => {
      const resolver = videoResolver,
        collection = courseController;
      if (
        row.type !== "동영상" ||
        !row.courseId ||
        ctx.isInvalid ||
        !isDashboard(document) ||
        !detailUser ||
        !resolver ||
        !collection ||
        collection.signal.aborted ||
        !session ||
        session.signal.aborted ||
        state.videoNavigation?.[row.key]?.status === "loading"
      )
        return;
      const source = { key: row.key, courseId: row.courseId, type: row.type };
      const signal = AbortSignal.any([
        collection.signal,
        session.signal,
        ctx.signal,
      ]);
      const termIds = state.termIds?.join(",");
      const isCurrent = () => {
        const selection = readTermSelection(document);
        return (
          !signal.aborted &&
          !ctx.isInvalid &&
          isDashboard(document) &&
          selection.status === "SELECTED" &&
          selection.ids.join(",") === termIds
        );
      };
      if (!isCurrent()) return;
      const tools = readVideoTools(document);
      const fallback = learningListLink(
        source.courseId,
        tools.moduleBuilderToolId,
      );
      state = {
        ...state,
        videoNavigation: {
          ...state.videoNavigation,
          [row.key]: { status: "loading" },
        },
      };
      paint();
      void (async () => {
        let href: string | null = null;
        try {
          if (courseModes.get(source.courseId) !== true)
            throw new LmsRequestError("INVALID_RESPONSE");
          const target = await resolver(source, tools.moduleBuilderToolId);
          if (!isCurrent()) return;
          href = moduleItemLink(
            target.courseId,
            target.moduleItemId,
            target.toolId,
          );
          const reply = await browser.runtime.sendMessage({
            type: "OPEN_VIDEO",
            ...target,
          });
          if (!isCurrent()) return;
          if (reply?.ok !== true) throw new LmsRequestError("REQUEST_FAILED");
          const next = { ...state.videoNavigation };
          delete next[row.key];
          state = { ...state, videoNavigation: next };
          paint();
        } catch (error) {
          if (!isCurrent()) return;
          const code =
            error instanceof LmsRequestError ? error.code : "REQUEST_FAILED";
          logger.warn("VIDEO_LINK", code);
          if (code === "ACCOUNT_CHANGED" || code === "AUTH_REQUIRED") {
            failAll();
            return;
          }
          state = {
            ...state,
            videoNavigation: {
              ...state.videoNavigation,
              [row.key]: {
                status: "failed",
                message: href
                  ? "새 탭을 열지 못했습니다."
                  : "영상 링크를 확인하지 못했습니다." +
                    (fallback ? "" : " 학습 목록 주소도 확인할 수 없습니다."),
                href: href ?? fallback,
                linkLabel: href ? "영상 열기" : "주차 학습 목록 열기",
              },
            },
          };
          paint();
        }
      })();
    };

    let stopDetection = () => {};
    let courseController: AbortController | undefined;
    let videoResolver: ReturnType<typeof createVideoResolver> | undefined;
    let unlockTimer: ReturnType<typeof setTimeout> | undefined;
    const stopCollection = () => {
      clearTimeout(unlockTimer);
      unlockTimer = undefined;
      courseController?.abort();
      videoResolver = undefined;
      delete state.videoNavigation;
    };
    ctx.signal.addEventListener(
      "abort",
      () => {
        stopCollection();
        session?.abort();
        setAcademicReader(undefined);
        clearPersonal();
        checks.clear();
        panel?.remove();
      },
      { once: true },
    );
    const onTermScope = (
      scope: TermScope,
      user: CurrentUser,
      automatic = false,
      metadata?:MetadataReadResult,
      previousVideos?: VideoScope,
    ) => {
      stopCollection();
      if (ctx.isInvalid) return;
      if(scope.fatal){failAll();return;}
      if(scope.status==='LOADING'){reset('학습 정보를 조회하고 있습니다.',true);return;}
      if (scope.status !== "CONFIRMED") {
        state.termIds = [];
        state.availableCourses = [];
        reset(
          scope.status === "NONE"
            ? "LMS에서 학기를 선택해 주세요."
            : scope.status === "PENDING"
              ? "학기 선택 정보를 기다리고 있습니다."
              : "학기 정보를 확인하지 못했습니다. 새로고침으로 다시 시도해 주세요.",
        );
        return;
      }
      state.availableCourses = [];
      state.termIds = scope.ids;
      if (!automatic) reset("선택한 학기의 목록을 조회하고 있습니다.", true);
      else {
        state = {
          ...state,
          busy: true,
          message: "",
          assignments: emptySection("loading"),
        };
        paint();
      }

      courseController = new AbortController();
      const signal = courseController.signal;
      const now = Date.now();
      const dueVideos = new Set([...previousVideos?.unlocks ?? []].filter(([, at]) => at <= now).map(([id]) => id));
      const refreshVideos = !automatic || dueVideos.size > 0;
      const videoScope: VideoScope = !refreshVideos && previousVideos
        ? previousVideos : { modules: new Map(), unlocks: new Map() };
      videoResolver = createVideoResolver(user, signal, videoScope.modules);
      const isCurrentScope = () => {
        if (signal.aborted || ctx.isInvalid || !isDashboard(document))
          return false;
        const selection = readTermSelection(document);
        return (
          selection.status === "SELECTED" &&
          selection.ids.join(",") === scope.ids.join(",")
        );
      };
      const collect = async () => {
        if (automatic) {
          setAcademicReader(createAcademicReader(user,{kind:'unlock',demand:crypto.randomUUID()},dueAssignmentCourses(user, now),false,dueVideos));
          if (!isCurrentScope()) return;
          const current = await getCurrentUser(signal);
          if (!isCurrentScope()) return;
          if (current.id !== user.id || current.loginId !== user.loginId) {
            logger.warn("ASSIGNMENTS", "ACCOUNT_CHANGED");
            failAll();
            return;
          }
        }
        if(automatic)metadata=await readMetadata(user,scope.ids,signal,false);
        const courses = metadata ? metadata.courses : await reportCourses(scope.ids, signal);
        if (signal.aborted) return;
        if (!courses) {
          reset("과목을 조회하지 못했습니다. 새로고침으로 다시 시도해 주세요.");
          return;
        }
        if (isCurrentScope()) {
          // Assignment-only refreshes reuse the previous video section.
          if (!refreshVideos) {
            const activeIds = new Set(courses.map(course => course.id));
            state.videos = {
              ...state.videos,
              rows: state.videos.rows.filter(row => row.courseId && activeIds.has(row.courseId)),
            };
            for (const id of videoScope.unlocks.keys()) if (!activeIds.has(id)) videoScope.unlocks.delete(id);
          }
          state.availableCourses = courses.map((course) => ({
            id: course.id,
            name: course.name,
          }));
          courses.forEach((course) => {
            courseNames.set(course.id, course.name);
            courseModes.set(course.id, course.usePureCanvas);
          });
          if (state.planner)
            state = {
              ...state,
              planner: {
                ...state.planner,
                rows: state.planner.rows.map((row) => {
                  const name = row.courseId && courseNames.get(row.courseId);
                  return name ? { ...row, courseName: name } : row;
                }),
              },
            };
          paint();
        }
        const courseTerms = new Map(courses.map(course=>[course.id,course.termId]));
        let pendingVideos = Promise.resolve(true);
        if (refreshVideos) {
          pendingVideos = reportPendingVideos(
            scope.ids,
            courses,
            user,
            signal,
            (result) => {
              if (!isCurrentScope()) return;
              if (result.fatal) {
                failAll();
                return;
              }
              const section = videoSection(result);
              section.rows.forEach((row) => {
                row.termId = courseTerms.get(row.courseId ?? '')!;
              });
              state = { ...state, videos: section };
              paint();
            },
            videoScope,
          );
        }
        const assignmentUnlock = await reportAssignments(
          courses,
          user,
          signal,
          (result) => {
            if (!isCurrentScope()) return;
            if (result.fatal) {
              failAll();
              return;
            }
            const section = assignmentSection(result);
            section.rows.forEach((row) => {
              row.termId = courseTerms.get(row.courseId ?? '')!;
            });
            state = { ...state, assignments: section };
            paint();
          },
          metadata?.access,
        );
        await pendingVideos;
        if (!isCurrentScope()) return;
        state = { ...state, busy: false, message: "" };
        paint();
        const nextUnlockAt = Math.min(assignmentUnlock ?? Infinity, ...videoScope.unlocks.values());
        if (!Number.isFinite(nextUnlockAt)) return;
        const schedule = () => {
          if (!isCurrentScope()) return;
          unlockTimer = setTimeout(
            () => {
              unlockTimer = undefined;
              if (!isCurrentScope()) return;
              if (Date.now() < nextUnlockAt) schedule();
              else onTermScope(scope, user, true, undefined, videoScope);
            },
            Math.min(Math.max(nextUnlockAt - Date.now(), 0), 2_147_483_647),
          );
        };
        schedule();
      };
      void collect().catch((error) => {
        if (!signal.aborted)
          logger.warn(
            "ASSIGNMENTS",
            error instanceof LmsRequestError ? error.code : "REQUEST_FAILED",
          );
        if (isCurrentScope()) failAll();
      });
    };
    let refreshDemand: string | undefined;
    const startSession = () => {
      if (
        ctx.isInvalid ||
        !isDashboard(document) ||
        hasSavingChecks(state) ||
        state.creation?.saving
      )
        return;
      stopCollection();
      session?.abort();
      session = new AbortController();
      detailUser = undefined;
      const signal = session.signal;
      checks.clear();
      planner = undefined;
      clearPlanner();
      state = { ...state, planner: emptySection("loading") };
      reset("학습 정보를 조회하고 있습니다.", true);
      void reportCurrentUser(signal)
        .then((user) => {
          if (signal.aborted) return;
          if (!user) {
            failAll();
            return;
          }
          detailUser = user;
          setAcademicReader(createAcademicReader(user, refreshDemand ? {kind:'manual',demand:refreshDemand} : {kind:'ttl'},undefined,true));
          refreshDemand = undefined;
          planner = startPlannerSession(user, signal, (result) => {
            if (signal.aborted || ctx.isInvalid || !isDashboard(document))
              return;
            if (result.fatal) {
              failAll();
              return;
            }
            state = { ...state, planner: plannerSection(result, courseNames) };
            paint();
            if (result.status !== "failed")
              checks.clearErrors(
                result.items
                  .filter((note) => note.markedComplete !== null)
                  .map((note) => `planner:${note.id}`),
              );
          });
          state.plannerAccount = user.id + ":" + user.loginId;
          if (legacyArchiveAccount !== state.plannerAccount) {
            legacyArchives.clear();
            legacyArchiveAccount = state.plannerAccount;
          }
          const ownerPlanner = planner;
          preparePlannerJournal(signal);
          trash = startTrash(
            user,
            signal,
            (value) => {
              if (!signal.aborted) {
                state = { ...state, trash: value };
                paint();
              }
            },
            failAll,
            legacyArchives,
          );
          restoring = startPlannerRestore(user, signal, restorations => {if (!signal.aborted) {state = {...state, restorations}; trash?.setRestoring(Object.entries(restorations).filter(([,r])=>r.saving || r.uncertain).map(([e])=>e)); paint();}}, note => ownerPlanner.accept(note, true), entity => {if (entity) trash?.removeRestored(entity);}, failAll);
          deleting = startPlannerDeletion(
            user,
            signal,
            (deletions) => {
              if (!signal.aborted) {
                state = { ...state, deletions };
                paint();
              }
            },
            ownerPlanner,
            failAll,
            (a,l) => trash?.acceptDeleted(a,l),
          );
          editing = startPlannerEditing(
            user,
            signal,
            (edits) => {
              if (!signal.aborted) {
                state = { ...state, edits };
                paint();
              }
            },
            ownerPlanner,
            failAll,
          );
          creation = startPlannerCreation(
            user,
            signal,
            (value) => {
              if (!signal.aborted) {
                state = { ...state, creation: value };
                paint();
              }
            },
            (note) => ownerPlanner.accept(note),
            (value) => ownerPlanner.setCreating(value),
            failAll,
          );
          if (personalUser !== user.id + ":" + user.loginId) {
            clearPersonal();
            personalUser = user.id + ":" + user.loginId;
            personalController = new AbortController();
            const personalSignal = personalController.signal;
            personal = startPersonalSession(user, personalSignal, (view) => {
              if (!personalSignal.aborted) {
                state = { ...state, personal: view };
                if (view.status === "auth") {
                  failAll();
                  return;
                }
                checks.clearErrors(
                  view.records
                    .filter(
                      (record) =>
                        !view.itemStates?.some(
                          (item) => item.key === record.snapshot.key,
                        ),
                    )
                    .map((record) => record.snapshot.key),
                );
                paint();
              }
            });
          } else void personal?.sync();
          return reportTermScope(user, document, signal, (scope,metadata) => {
            if (!signal.aborted) onTermScope(scope, user,false,metadata);
          });
        })
        .catch(() => {
          if (!signal.aborted) failAll();
        });
    };
    let courseTitleSection: Element | null = null;
    let stopCourseTitles: (() => void) | undefined;
    const syncCourseTitles = (section: Element | null) => {
      if (courseTitleSection === section) return;
      stopCourseTitles?.();
      courseTitleSection = section;
      stopCourseTitles = section ? startCourseTitleLinks(section) : undefined;
    };
    const detect = () => {
      if (initialized || ctx.isInvalid) return;
      stopDetection();
      stopDetection = waitForDashboard(
        document,
        () => {
          initialized = true;
          syncCourseTitles(document.querySelector(".xn-main-section"));
          void reportReady();
          const generation = ++mountGeneration;
          void (async () => {
            panel = await (panelPromise ??= createPanel(
              ctx,
              () => {
                if (
                  !state.busy &&
                  !hasSavingChecks(state) &&
                  !state.creation?.saving
                )
                  { refreshDemand = crypto.randomUUID(); startSession(); }
              },
              (row, checked) => {
                if (!ctx.isInvalid && session && !session.signal.aborted)
                  void checks.toggle(row, checked);
              },
              loadDetail,
              openVideo,
              createActions,
              editActions,
              deleteActions,
              restoreActions,
              purgeArchive,
            ));
            if (
              generation !== mountGeneration ||
              ctx.isInvalid ||
              !isDashboard(document)
            )
              return;
            panel.mount();
            startSession();
          })().catch(() => {
            initialized = false;
            logger.warn("UI", "UNAVAILABLE");
          });
        },
        ctx.signal,
      );
    };
    const syncLayout = watchDashboardLayout(document, ctx.signal);
    let main: Element | null = document.querySelector(".xn-main-section");
    const observer = new MutationObserver(() => {
      syncLayout();
      const current = document.querySelector(".xn-main-section");
      const dashboard = isDashboard(document);
      syncCourseTitles(dashboard ? current : null);
      if (initialized && !dashboard) {
        initialized = false;
        legacyArchives.clear();
        legacyArchiveAccount = undefined;
        stopCollection();
        session?.abort();
        clearPersonal();
        clearPlanner();
        checks.clear();
        panel?.remove();
      } else if (
        initialized &&
        (current !== main || !panel?.connected()) &&
        panel
      ) {
        panel.remove();
        panel.mount();
        paint();
      }
      main = current;
      if (!initialized && dashboard) detect();
    });
    observer.observe(document, { childList: true, subtree: true });
    ctx.signal.addEventListener(
      "abort",
      () => {
        observer.disconnect();
        stopDetection();
        stopCourseTitles?.();
      },
      { once: true },
    );
    ctx.addEventListener(window, "wxt:locationchange", detect);
    detect();
  },
});
