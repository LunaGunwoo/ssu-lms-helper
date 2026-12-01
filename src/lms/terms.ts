import { logger } from '../logging';
import { z } from 'zod';
import { getLearningXJson, lmsIdSchema, LmsRequestError } from './client';
import type { CurrentUser } from './current-user';
import { observeTermSelection } from '../term-selection';
import { readAcademic, readMetadata, hasAcademicReader, type MetadataReadResult } from './shared-read';

const termsSchema = z.object({
  enrollment_terms: z.array(z.object({ id: lmsIdSchema, name: z.string().trim().min(1) })),
}).transform(data => data.enrollment_terms);
export type Term = z.infer<typeof termsSchema>[number];
export type TermScope = {
  status: 'CONFIRMED' | 'NONE' | 'PENDING' | 'LOADING' | 'UNAVAILABLE' | 'INVALID' | 'FAILED';
  ids: string[];
  fatal?:boolean;
};

export async function getTerms(loginId: string, signal: AbortSignal): Promise<Term[]> {
  const data = await getLearningXJson(
    `/learningx/api/v1/users/${encodeURIComponent(loginId)}/terms?include_invited_course_contained=true`, signal,
  );
  const terms = termsSchema.safeParse(data);
  if (!terms.success) throw new LmsRequestError('INVALID_RESPONSE');
  return terms.data;
}

export async function reportTermScope(
  user: CurrentUser,
  doc: Document,
  signal: AbortSignal,
  onChange?: (scope: TermScope, metadata?:MetadataReadResult) => void,
): Promise<void> {
  if(hasAcademicReader()) {
    let active:AbortController|undefined, first=true;
    signal.addEventListener('abort',()=>active?.abort(),{once:true});
    observeTermSelection(doc,selection=>{
      active?.abort();const initialProof=first;first=false;
      if(selection.status!=='SELECTED'){onChange?.({status:selection.status,ids:[]});return;}
      active=new AbortController();const current=AbortSignal.any([signal,active.signal]);
      onChange?.({status:'LOADING',ids:selection.ids});
      void readMetadata(user,selection.ids,current,true,initialProof).then(metadata=>{
        if(current.aborted || !metadata)return;
        onChange?.({status:metadata.valid?'CONFIRMED':'INVALID',ids:metadata.valid?selection.ids:[]},metadata);
      }).catch(error=>{if(!current.aborted)onChange?.({status:'FAILED',ids:[],fatal:error instanceof LmsRequestError && ['AUTH_REQUIRED','ACCOUNT_CHANGED'].includes(error.code)});});
    },signal);
    return;
  }
  try {
    const terms = await readAcademic<Term[]>({kind:'terms'}, signal, () => getTerms(user.loginId, signal));
    if (signal.aborted) return;
    const ids = new Set(terms.map(term => term.id));
    observeTermSelection(doc, selection => {
      const status = selection.status === 'SELECTED'
        ? selection.ids.every(id => ids.has(id)) ? 'CONFIRMED' : 'INVALID'
        : selection.status;
      if (status === 'CONFIRMED') logger.info('TERM_SCOPE', status, { count: selection.ids.length });
      else if (status === 'INVALID' || status === 'UNAVAILABLE') logger.warn('TERM_SCOPE', status);
      else logger.info('TERM_SCOPE', status);
      onChange?.({ status, ids: status === 'CONFIRMED' ? selection.ids : [] });
    }, signal);
  } catch (error) {
    if (!signal.aborted) onChange?.({ status: 'FAILED', ids: [] });
    if (!signal.aborted) logger.warn('TERM_SCOPE',
      error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
  }
}
