import {readWire} from './read-wire';
import { browser } from 'wxt/browser';
import { z } from 'zod';
import { getAssignments } from './assignments';
import { getCourses, getRestrictedCourseIds, type Course } from './courses';
import { getTerms } from './terms';
import { getPendingVideos } from './pending-videos';
import { getVideos } from './modules';
import { getCurrentUser, type CurrentUser } from './current-user';
import { LmsRequestError, setReadPermit } from './client';
import type { ReadPolicy, ReadOutcome } from './read-broker';

export const academicDescriptor = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('terms')}),
  z.object({kind: z.literal('courses'), terms: z.array(z.string().regex(/^[1-9]\d*$/))}),
  z.object({kind: z.literal('restricted')}),
  z.object({kind: z.literal('assignments'), course: z.string().regex(/^[1-9]\d*$/)}),
  z.object({kind: z.literal('modules'), course: z.string().regex(/^[1-9]\d*$/)}),
  z.object({kind: z.literal('videos'), terms: z.array(z.string()), courses: z.array(z.object({id:z.string(),termId:z.string(),name:z.string(),ended:z.boolean()}))}),
]);
export type AcademicDescriptor = z.infer<typeof academicDescriptor>;
const key = (descriptor: AcademicDescriptor) => JSON.stringify(academicDescriptor.parse(descriptor));
let reader: ReturnType<typeof createAcademicReader> | undefined;
const validatedBatches = new WeakSet<AbortSignal>();
const validatedVideos = new WeakSet<AbortSignal>();
const videoTimes=new WeakMap<AbortSignal,number>();
export function videoCheckedAt(signal:AbortSignal) {return videoTimes.get(signal) ?? Date.now();}
export function consumeVideoValidation(signal:AbortSignal) {const valid=validatedVideos.has(signal);validatedVideos.delete(signal);return valid;}
export function consumeAssignmentValidation(signal: AbortSignal) { const validated=validatedBatches.has(signal); validatedBatches.delete(signal); return validated; }
export function setAcademicReader(value: typeof reader) { reader?.retire(); reader = value; setReadPermit(value?.permit); }
export function readAcademic<T>(descriptor: AcademicDescriptor, signal: AbortSignal, direct: () => Promise<T>): Promise<T> {
  return reader ? reader.outcomes([descriptor], signal).then(values => {const outcome=values[0]!;if(outcome.error)throw new LmsRequestError(outcome.error as LmsRequestError['code'],outcome.status);if(descriptor.kind==='videos'){if(outcome.validated)validatedVideos.add(signal);if(outcome.checkedAt!==undefined)videoTimes.set(signal,outcome.checkedAt);}return outcome.value as T;}) : direct();
}
export function readAssignmentBatch(courses: readonly Course[], signal: AbortSignal) {
  return reader?.outcomes(courses.map(course => ({kind:'assignments',course:course.id})), signal).then(results => { if(results.length && results.every(result=>result.validated && !['ACCOUNT_CHANGED','AUTH_REQUIRED'].includes(result.error ?? ''))) validatedBatches.add(signal); return results; });
}
export function createAcademicReader(user: CurrentUser, policy: ReadPolicy = {kind:'ttl'}, unlockCourses?: Set<string>) {
  const port = browser.runtime.connect({name:'academic-read-v1'});
  const waiting = new Map<string, {keys:string[]; values: Map<string, ReadOutcome>; resolve(value: unknown[]):void; reject(error:unknown):void}>();
  const controllers = new Map<string, AbortController>();
  const permits = new Map<string,{resolve():void;reject(error:unknown):void}>();
  let retired = false;
  let disconnected = false;
  let heartbeat:ReturnType<typeof setInterval>|undefined;
  const retire = () => { retired = true; if (!waiting.size && !controllers.size && !permits.size) port.disconnect(); };
  port.postMessage({type:'register', user});
  const execute = async (d: AcademicDescriptor, signal: AbortSignal) => {
    switch(d.kind) {
      case 'terms': return getTerms(user.loginId, signal);
      case 'courses': return getCourses(d.terms, signal);
      case 'restricted': return [...await getRestrictedCourseIds(signal)];
      case 'assignments': return getAssignments(d.course, signal);
      case 'modules': return getVideos(d.course, signal);
      case 'videos': return getPendingVideos(d.terms, d.courses, signal);
    }
  };
  const wire=readWire(message=>port.postMessage(message), message => {
    if (message.type === 'permit') { permits.get(message.id)?.resolve(); return; }
    if (message.type === 'abort') { controllers.get(message.token)?.abort(); return; }
    if (message.type === 'execute') {
      heartbeat ??= setInterval(()=>{try{port.postMessage({type:'heartbeat'});}catch{}},20000);
      void (async () => {
        let earlyCheck: Promise<void> | undefined;
        let earlyFailure: string | undefined;
        const settled = await Promise.all(message.jobs.map(async (job: {descriptor:unknown;token:string}) => {
          const controller = new AbortController(); controllers.set(job.token, controller);
          try { return {token:job.token, outcome:{value:await execute(academicDescriptor.parse(job.descriptor), controller.signal)}}; }
          catch(error) {
            if (error instanceof LmsRequestError && error.code === 'AUTH_REQUIRED') {
              await (earlyCheck ??= (async () => {
                try { const current = await getCurrentUser(new AbortController().signal); if(current.id !== user.id || current.loginId !== user.loginId) earlyFailure = 'ACCOUNT_CHANGED'; }
                catch { earlyFailure = 'AUTH_REQUIRED'; }
                if(earlyFailure) for(const controller of controllers.values()) controller.abort();
              })());
            }
            return {token:job.token, outcome:{error:error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED', status:error instanceof LmsRequestError ? error.status : undefined}};
          }
        }));
        let authError: string | undefined = earlyFailure;
          try { const current = await getCurrentUser(new AbortController().signal); if (current.id !== user.id || current.loginId !== user.loginId) authError = 'ACCOUNT_CHANGED'; }
          catch { authError = 'AUTH_REQUIRED'; }
        for (const result of settled) {
          controllers.delete(result.token);
          const outcome = authError ? {error:authError} : result.outcome.error === 'AUTH_REQUIRED' ? {...result.outcome,error:'REQUEST_FAILED'} : result.outcome;
          const value = 'value' in outcome ? outcome.value as {invalidItems?:number} : undefined;
          try { wire.send({type:'finish', token:result.token, outcome, cacheable:!outcome.error && !value?.invalidItems}); } catch { /* Disconnected consumers have already rejected. */ }
        }
        if(!controllers.size){clearInterval(heartbeat);heartbeat=undefined;}
        if (retired) retire();
      })();
      return;
    }
    if (message.type === 'result') {
      const request = waiting.get(message.request); if (!request) return;
      request.values.set(message.key, message.outcome);
      if (request.values.size !== request.keys.length) return;
      waiting.delete(message.request);
      const outcomes = request.keys.map(key => request.values.get(key)!);
      // Per-course failures stay isolated by the assignment reporter.
      request.resolve(outcomes);
    }
  },()=>port.disconnect());
  port.onMessage.addListener(message=>wire.receive(message));
  port.onDisconnect.addListener(() => {
    wire.clear();
    disconnected = true;
    clearInterval(heartbeat);heartbeat=undefined;
    for (const request of waiting.values()) request.reject(new LmsRequestError('REQUEST_FAILED'));
    waiting.clear(); for (const controller of controllers.values()) controller.abort(); controllers.clear();
    for (const permit of permits.values()) permit.reject(new LmsRequestError('REQUEST_FAILED')); permits.clear();
  });
  const outcomes = async (descriptors: AcademicDescriptor[], signal: AbortSignal, retried = false): Promise<ReadOutcome[]> => {
      signal.throwIfAborted(); if (!descriptors.length) return [];
      if(disconnected && !retried) { const next=createAcademicReader(user,policy,unlockCourses);setAcademicReader(next);return next.outcomes(descriptors,signal,true); }
      try {
      if (policy.kind === 'unlock' && unlockCourses && descriptors.some(d=>d.kind==='assignments')) {
        const force = descriptors.filter(d=>d.kind !== 'assignments' || unlockCourses.has(d.course));
        const reuse = descriptors.filter(d=>!force.includes(d));
        const groups = await Promise.all([request(force,signal,policy),request(reuse,signal,{kind:'ttl'})]);
        const indexed = new Map([...force,...reuse].map((d,index)=>[key(d),groups.flat()[index]!]));
        return descriptors.map(d=>indexed.get(key(d))!);
      }
        return await request(descriptors,signal,policy);
      }
      catch(error) { if(disconnected && !retried && !signal.aborted) {const next=createAcademicReader(user,policy,unlockCourses);setAcademicReader(next);return next.outcomes(descriptors,signal,true);}throw error; }
  };
  const request = async (descriptors: AcademicDescriptor[], signal: AbortSignal, policy: ReadPolicy): Promise<ReadOutcome[]> => {
      if (!descriptors.length) return [];
      const id = crypto.randomUUID();
      const values = await new Promise<ReadOutcome[]>((resolve,reject) => {
        const abort = () => { waiting.delete(id); try { port.postMessage({type:'cancel',request:id}); } catch {} reject(signal.reason); };
        signal.addEventListener('abort',abort,{once:true});
        waiting.set(id,{keys:descriptors.map(key),values:new Map(),resolve:values=>{signal.removeEventListener('abort',abort);resolve(values as ReadOutcome[]);},reject:error=>{signal.removeEventListener('abort',abort);reject(error);}});
        wire.send({type:'read',request:id,jobs:descriptors.map(descriptor=>({key:key(descriptor),descriptor:academicDescriptor.parse(descriptor)})),policy});
      });
      return values;
  };
  return {
    outcomes,
    retire,
    async permit(signal: AbortSignal) {
      const id = crypto.randomUUID();
      const release = () => { permits.delete(id); try {port.postMessage({type:'release',id});}catch{} };
      await new Promise<void>((resolve,reject) => {
        const abort = () => { release(); reject(signal.reason); };
        signal.addEventListener('abort',abort,{once:true});
        permits.set(id,{resolve:()=>{signal.removeEventListener('abort',abort);resolve();},reject:error=>{signal.removeEventListener('abort',abort);reject(error);}});
        port.postMessage({type:'permit',id});
      });
      return release;
    },
    async read<T>(descriptors: AcademicDescriptor[], signal: AbortSignal): Promise<T[]> {
      return (await outcomes(descriptors, signal)).map(outcome => {
        if (outcome.error) throw new LmsRequestError(outcome.error as LmsRequestError['code'],outcome.status);
        return outcome.value as T;
      });
    },
    close() { port.disconnect(); },
  };
}
