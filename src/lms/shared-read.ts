import {readWire} from './read-wire';
import { browser } from 'wxt/browser';
import { z } from 'zod';
import { getAssignments } from './assignments';
import { getCourses, getRestrictedCourseIds, type Course } from './courses';
import { getTerms, type Term } from './terms';
import { getPendingVideos } from './pending-videos';
import { getVideos } from './modules';
import { getCurrentUser, type CurrentUser } from './current-user';
import { LmsRequestError, setReadPermit } from './client';
import type { ReadPolicy, ReadOutcome, MetadataContext } from './read-broker';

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
export function hasAcademicReader(){return !!reader;}
const validatedBatches = new WeakSet<AbortSignal>();
const validatedVideos = new WeakSet<AbortSignal>();
const videoTimes=new WeakMap<AbortSignal,number>();
export function videoCheckedAt(signal:AbortSignal) {return videoTimes.get(signal) ?? Date.now();}
export function consumeVideoValidation(signal:AbortSignal) {const valid=validatedVideos.has(signal);validatedVideos.delete(signal);return valid;}
export function consumeAssignmentValidation(signal: AbortSignal) { const validated=validatedBatches.has(signal); validatedBatches.delete(signal); return validated; }
export function setAcademicReader(value: typeof reader) { reader?.retire(); reader = value; setReadPermit(value?.permit); }
export type MetadataReadResult = {courses:Course[]|null; access:ReadOutcome; valid:boolean};
export async function readMetadata(user:CurrentUser, ids:readonly string[], signal:AbortSignal, includeTerms=true, initialProof=false):Promise<MetadataReadResult|undefined> {
  if(!reader)return undefined;
  const startup=reader.takeStartupProof() && initialProof;
  const selected=[...new Set(ids)].sort();
  const descriptors:AcademicDescriptor[]=[...(includeTerms?[{kind:'terms' as const}]:[]),{kind:'courses',terms:selected},{kind:'restricted'}];
  const results=await reader.outcomes(descriptors,signal,false,{selected,...(includeTerms?{termsKey:key({kind:'terms'})}:{})});
  if(!results.every(result=>result.validated) && !(startup && results.every(result=>result.cached))) {
    const current=await getCurrentUser(signal);
    if(current.id!==user.id || current.loginId!==user.loginId)throw new LmsRequestError('ACCOUNT_CHANGED');
  }
  signal.throwIfAborted();
  for(const result of results)if(result.error==='AUTH_REQUIRED' || result.error==='ACCOUNT_CHANGED')throw new LmsRequestError(result.error);
  const terms=includeTerms?results.shift()!:undefined;
  if(terms?.error)throw new LmsRequestError(terms.error as LmsRequestError['code']);
  return {valid:!terms || selected.every(id=>(terms.value as Term[]).some(term=>term.id===id)),courses:results[0]!.error?null:results[0]!.value as Course[],access:results[1]!};
}
export function readAcademic<T>(descriptor: AcademicDescriptor, signal: AbortSignal, direct: () => Promise<T>): Promise<T> {
  return reader ? reader.outcomes([descriptor], signal).then(values => {const outcome=values[0]!;if(outcome.error)throw new LmsRequestError(outcome.error as LmsRequestError['code'],outcome.status);if(descriptor.kind==='videos'){if(outcome.validated)validatedVideos.add(signal);if(outcome.checkedAt!==undefined)videoTimes.set(signal,outcome.checkedAt);}return outcome.value as T;}) : direct();
}
export function readAssignmentBatch(courses: readonly Course[], signal: AbortSignal) {
  return reader?.outcomes(courses.map(course => ({kind:'assignments',course:course.id})), signal).then(results => { if(results.length && results.every(result=>result.validated && !['ACCOUNT_CHANGED','AUTH_REQUIRED'].includes(result.error ?? ''))) validatedBatches.add(signal); return results; });
}
export function readModuleBatch(ids: string[], signal: AbortSignal) {
  return reader?.outcomes(ids.map(course => ({kind:'modules', course})), signal);
}
export function createAcademicReader(user: CurrentUser, policy: ReadPolicy = {kind:'ttl'}, unlockCourses?: Set<string>, startupProof=false, unlockVideos = new Set<string>()) {
  const port = browser.runtime.connect({name:'academic-read-v1'});
  const gates=new Map<string,Set<()=>void>>();
  const waiting = new Map<string, {keys:string[]; proofs:Set<string>; values: Map<string, ReadOutcome>; resolve(value: unknown[]):void; reject(error:unknown):void}>();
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
  const foreignTerm=(id:string,termKey:string,signal:AbortSignal):Promise<unknown>=>new Promise((resolve,reject)=>{
    const check=()=>{if(signal.aborted || disconnected){cleanup();reject(signal.reason??new LmsRequestError('REQUEST_FAILED'));return;}const value=waiting.get(id)?.values.get(termKey);if(!value)return;cleanup();if(value.error)reject(new LmsRequestError(value.error as LmsRequestError['code']));else resolve(value.value);};
    const cleanup=()=>{const listeners=gates.get(id);listeners?.delete(check);if(!listeners?.size)gates.delete(id);signal.removeEventListener('abort',check);};
    const listeners=gates.get(id)??new Set();listeners.add(check);gates.set(id,listeners);signal.addEventListener('abort',check,{once:true});check();
  });

  const wire=readWire(message=>port.postMessage(message), message => {
    if (message.type === 'permit') { permits.get(message.id)?.resolve(); return; }
    if (message.type === 'abort') { controllers.get(message.token)?.abort(); return; }
    if (message.type === 'execute') {
      heartbeat ??= setInterval(()=>{try{port.postMessage({type:'heartbeat'});}catch{}},20000);
      void (async () => {
        let earlyCheck: Promise<void> | undefined;
        let earlyFailure: string | undefined;
        const context=message.metadata as MetadataContext|undefined;
        const ownTerms=message.jobs.find((job:any)=>job.descriptor.kind==='terms');
        let termsPromise:Promise<unknown>|undefined;
        if(ownTerms){const controller=new AbortController();controllers.set(ownTerms.token,controller);termsPromise=execute(academicDescriptor.parse(ownTerms.descriptor),controller.signal);void termsPromise.catch(()=>{});}
        const settled = await Promise.all(message.jobs.map(async (job: {descriptor:unknown;token:string}) => {
          const controller = controllers.get(job.token) ?? new AbortController(); controllers.set(job.token, controller);
          try {
            const descriptor=academicDescriptor.parse(job.descriptor);
            if(context?.termsKey && descriptor.kind==='courses'){
              const terms=await (termsPromise ?? foreignTerm(message.request,context.termsKey,controller.signal)) as Term[];
              if(!context.selected.every(id=>terms.some(term=>term.id===id)))throw new LmsRequestError('INVALID_RESPONSE');
            }
            return {token:job.token,outcome:{value:await (descriptor.kind==='terms' && termsPromise ? termsPromise : execute(descriptor,controller.signal))}};
          }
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
        const proofIds=[...waiting.get(message.request)?.values.values()??[]].flatMap(value=>value.proofId?[value.proofId]:[]);
        const batchTokens=message.jobs.map((job:any)=>job.token as string);
        let authError: string | undefined = earlyFailure;
          try { const current = await getCurrentUser(new AbortController().signal); if (current.id !== user.id || current.loginId !== user.loginId) authError = 'ACCOUNT_CHANGED'; }
          catch { authError = 'AUTH_REQUIRED'; }
        if(!authError)for(const id of [...proofIds,...batchTokens])waiting.get(message.request)?.proofs.add(id);
        const finished=[];
        for (const result of settled) {
          controllers.delete(result.token);
          const outcome = authError ? {error:authError} : result.outcome.error === 'AUTH_REQUIRED' ? {...result.outcome,error:'REQUEST_FAILED'} : result.outcome;
          const value = 'value' in outcome ? outcome.value as {invalidItems?:number} : undefined;
          finished.push({token:result.token,outcome,cacheable:!outcome.error && !value?.invalidItems});
        }
        try{wire.send({type:'finishBatch',results:finished});}catch{}
        if(!controllers.size){clearInterval(heartbeat);heartbeat=undefined;}
        if (retired) retire();
      })();
      return;
    }
    if (message.type === 'result') {
      const request = waiting.get(message.request); if (!request) return;
      request.values.set(message.key, message.outcome);
      for(const notify of gates.get(message.request)??[])notify();
      if (request.values.size !== request.keys.length) return;
      waiting.delete(message.request);
      const outcomes = request.keys.map(key => {const value=request.values.get(key)!;return {...value,validated:value.validated || !!value.proofId && request.proofs.has(value.proofId)};});
      // Per-course failures stay isolated by the assignment reporter.
      request.resolve(outcomes);
      if(retired)retire();
    }
  },()=>port.disconnect());
  port.onMessage.addListener(message=>wire.receive(message));
  port.onDisconnect.addListener(() => {
    wire.clear();
    disconnected = true;
    clearInterval(heartbeat);heartbeat=undefined;
    for (const request of waiting.values()) request.reject(new LmsRequestError('REQUEST_FAILED'));
    for(const listeners of gates.values())for(const notify of listeners)notify();
    waiting.clear(); for (const controller of controllers.values()) controller.abort(); controllers.clear();
    for (const permit of permits.values()) permit.reject(new LmsRequestError('REQUEST_FAILED')); permits.clear();
  });
  const outcomes = async (descriptors: AcademicDescriptor[], signal: AbortSignal, retried = false, metadata?:MetadataContext): Promise<ReadOutcome[]> => {
      signal.throwIfAborted(); if (!descriptors.length) return [];
      if(disconnected && !retried) { const next=createAcademicReader(user,policy,unlockCourses,false,unlockVideos);setAcademicReader(next);return next.outcomes(descriptors,signal,true,metadata); }
      try {
        if (policy.kind === 'unlock' && unlockCourses && descriptors.some(d => d.kind === 'assignments' || d.kind === 'modules')) {
          const force: AcademicDescriptor[] = [], reuse: AcademicDescriptor[] = [];
          for (const descriptor of descriptors) {
            const due = descriptor.kind === 'modules' ? unlockVideos.has(descriptor.course)
              : descriptor.kind !== 'assignments' || unlockCourses.has(descriptor.course);
            (due ? force : reuse).push(descriptor);
          }
          const groups = await Promise.all([request(force,signal,policy),request(reuse,signal,{kind:'ttl'})]);
          const values = groups.flat();
          const indexed = new Map([...force,...reuse].map((d,index)=>[key(d),values[index]!]));
          return descriptors.map(d=>indexed.get(key(d))!);
        }
        return await request(descriptors,signal,policy,metadata);
      }
      catch(error) { if(disconnected && !retried && !signal.aborted) {const next=createAcademicReader(user,policy,unlockCourses,false,unlockVideos);setAcademicReader(next);return next.outcomes(descriptors,signal,true,metadata);}throw error; }
  };
  const request = async (descriptors: AcademicDescriptor[], signal: AbortSignal, policy: ReadPolicy, metadata?:MetadataContext): Promise<ReadOutcome[]> => {
      if (!descriptors.length) return [];
      const id = crypto.randomUUID();
      const values = await new Promise<ReadOutcome[]>((resolve,reject) => {
        const abort = () => { waiting.delete(id); try { port.postMessage({type:'cancel',request:id}); } catch {} reject(signal.reason); };
        signal.addEventListener('abort',abort,{once:true});
        waiting.set(id,{keys:descriptors.map(key),proofs:new Set(),values:new Map(),resolve:values=>{signal.removeEventListener('abort',abort);resolve(values as ReadOutcome[]);},reject:error=>{signal.removeEventListener('abort',abort);reject(error);}});
        wire.send({type:'read',request:id,jobs:descriptors.map(descriptor=>({key:key(descriptor),descriptor:academicDescriptor.parse(descriptor)})),policy,metadata});
      });
      return values;
  };
  return {
    outcomes,
    takeStartupProof(){const available=startupProof;startupProof=false;return available;},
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
