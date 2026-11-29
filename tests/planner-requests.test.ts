// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from 'vitest';
const local = vi.hoisted(()=>({value:{} as Record<string,unknown>}));
vi.mock('wxt/browser',()=>({browser:{storage:{local:{get:async()=>structuredClone(local.value),set:async(o:object)=>{Object.assign(local.value,structuredClone(o));},remove:async(k:string)=>{delete local.value[k];}}}}}));
import {startPlannerDeletion} from '../src/lms/planner-delete';
import {startPlannerRestore, type RestoreState} from '../src/lms/planner-restore';
import {startPlannerSession} from '../src/lms/planner-session';
import {startPlannerCreation} from '../src/lms/planner-create';
import {startPlannerEditing, type EditState} from '../src/lms/planner-edit';
import {readArchivedMemo, readStoredArchive, startTrash, type TrashReport} from '../src/lms/trash';
import {sourceKey} from '../src/personal/model';
const user={id:'42',loginId:'fixture'};
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
it.each([[false,false,false],[true,false,false],[false,true,false],[false,false,true]])('round trips Planner records, completed=%s lost=%s long memo=%s',async (completed,lost,longMemo)=>{
  vi.useFakeTimers();local.value={};document.cookie='_csrf_token=synthetic';
  const notes:any[]=longMemo?[]:[{id:1,user_id:42,title:'Synthetic',details:'Memo',course_id:null,todo_date:new Date().toISOString(),workflow_state:'active'}];
  const overrides:any[]=completed?[{id:7,user_id:42,plannable_type:'planner_note',plannable_id:1,marked_complete:true,dismissed:false,workflow_state:'active'}]:[];
  const data:Record<string,any>={}, calls:string[]=[];
  const prefix='/api/v1/users/self/custom_data/ssu_lms_todo/v1/';
  let rejectNextEdit = false;
  let rejectedEditRedirect: RequestRedirect | undefined;
  vi.stubGlobal('fetch',vi.fn(async(input:string,init:RequestInit={})=>{
    const url=new URL(input),p=url.pathname,method=init.method??'GET';calls.push(method+' '+p);let out:any,status=200;
    if(p==='/api/v1/users/self/profile')out={id:42,login_id:'fixture'};
    else if(p.startsWith(prefix)){
      const key=p.slice(prefix.length);
      if(method==='PUT'){data[key]=JSON.parse(init.body as string).data;out={data:data[key]};}
      else if(method==='DELETE'){out={data:data[key]};delete data[key];}
      else if(key==='manual'||key==='archives'){
        const d:Record<string,any>={};for(const [k,v] of Object.entries(data))if(k.startsWith(key+'/')){const a=k.split('/');if(key==='manual')(d[a[1]!]??={})[a[2]!]=v;else d[a[1]!]=v;}out={data:d};
      } else if(key.startsWith('manual/')&&key.split('/').length===2){const d:Record<string,any>={};for(const [k,v]of Object.entries(data))if(k.startsWith(key+'/'))d[k.split('/')[2]!]=v;out={data:d};}
      else if(data[key])out={data:data[key]};
      else if(longMemo){out={data:null};}
      else{out={message:'no data for scope'};status=400;}
    }
    else if(p==='/api/v1/planner_notes'&&method==='GET')out=notes.filter(n=>n.workflow_state==='active');
    else if(p==='/api/v1/planner_notes'&&method==='POST'){out={...JSON.parse(init.body as string),id:notes.length+1,user_id:42,workflow_state:'active'};notes.push(out);if(lost)throw new Error('lost POST response');}
    else if(p==='/api/v1/planner/overrides'&&method==='GET')out=overrides;
    else if(p==='/api/v1/planner/overrides'&&method==='POST'){out={...JSON.parse(init.body as string),id:8,user_id:42,workflow_state:'active'};overrides.push(out);}
    else if(p.startsWith('/api/v1/planner/overrides/')){out=overrides.find(n=>String(n.id)===p.split('/').pop());if(method==='PUT')Object.assign(out,JSON.parse(init.body as string));}
    else if(p.startsWith('/api/v1/planner_notes/')){
      out=notes.find(n=>String(n.id)===p.split('/').pop());
      if (method === 'PUT') {
        if (rejectNextEdit) {
          rejectNextEdit = false;
          rejectedEditRedirect = init.redirect;
          throw new TypeError('Redirect blocked by fetch');
        }
        Object.assign(out, JSON.parse(init.body as string));
      }
      if(method==='DELETE')out.workflow_state='deleted';
    }
    else throw new Error('Unexpected HTTP '+method+' '+p);
    const response=new Response(JSON.stringify(out),{status});Object.defineProperty(response,'url',{value:url.href});return response;
  }));
  const abort=new AbortController(),removed=vi.fn(),accepted=vi.fn(),patch=vi.fn();let states:Record<string,RestoreState>={};
  try{
    let details = 'Memo';
    if (longMemo) {
      const original = '안녕하세요. '.repeat(34312) + '\r\n';
      expect(original).toHaveLength(240186);
      let ready = false;
      const creation = startPlannerCreation(user, abort.signal, state => { ready = state.ready; }, accepted, () => {}, () => { throw new Error('fatal'); });
      await vi.waitFor(() => expect(ready).toBe(true));
      expect(await creation.submit({ title: 'Synthetic', details: original, todoDate: new Date().toISOString(), courseId: null })).toBe(true);
      let editState: EditState | undefined;
      const editing = startPlannerEditing(user, abort.signal, state => { editState = state['1']; }, {
        acquire() {}, release() {}, removeContent() {}, updateContent() {},
      }, () => { throw new Error('fatal'); });
      const base = await editing.read('1', abort.signal);
      expect(base.details).toBe(original);
      details = original + '  수정\r\n ';
      rejectNextEdit = true;
      expect(await editing.save(base, { details })).toEqual({ status: 'failed' });
      expect(notes[0].details).toBe(original);
      expect(rejectedEditRedirect).toBe('error');
      expect(editState).toMatchObject({ uncertain: false, message: '메모를 저장하지 못했습니다. 다시 시도하거나 ‘개인 파일 (.md)’로 바꿔 저장해 보세요.' });
      expect(calls.filter(call => call === 'PUT /api/v1/planner_notes/1')).toHaveLength(1);
      expect(await editing.save(base, { details })).toMatchObject({ status: 'saved', note: { details } });
      calls.length = 0;
    }
    const deletion=startPlannerDeletion(user,abort.signal,()=>{},{acquire(){},release(){},removeContent:removed},()=>{throw new Error('fatal');},patch);
    expect(await deletion.remove('1')).toBe(true);
    expect(calls).toHaveLength(12);expect(calls.filter(c=>c.endsWith('/profile'))).toHaveLength(3);
    expect(calls.filter(c=>c==='GET /api/v1/planner_notes')).toHaveLength(0);expect(patch).toHaveBeenCalledOnce();
    const key = sourceKey('planner:1');
    const lifecycle = data[`manual/${key}/lifecycle`];
    const archivePath = `archive_records/${key}/${lifecycle.mutationId}`;
    const archive = data[archivePath];
    expect(archive).toMatchObject({ schemaVersion: 3, value: { details } });
    expect(lifecycle.archive.summary).not.toHaveProperty('details');
    expect(calls.filter(call => call.startsWith('PUT ' + prefix + 'archive_'))).toEqual(['PUT ' + prefix + archivePath]);
    if (longMemo) {
      for (let id = 2; id <= 9; id++) {
        const entityId = `planner:${id}`;
        const entityKey = sourceKey(entityId);
        data[`archive_records/${entityKey}/${archive.mutationId}`] = { ...archive, value: { ...archive.value, id: String(id), entityId } };
        data[`manual/${entityKey}/lifecycle`] = {
          ...lifecycle, archive: { ...lifecycle.archive, summary: { ...lifecycle.archive.summary, id: String(id), entityId } },
        };
      }
      let report: TrashReport | undefined;
      calls.length = 0;
      startTrash(user, abort.signal, value => { report = value; }, () => { throw new Error('fatal'); });
      await vi.waitFor(() => expect(report?.status).toBe('confirmed'));
      expect(report?.items).toHaveLength(9);
      expect(calls.filter(call => call.includes('/custom_data/'))).toEqual(['GET ' + prefix + 'manual']);
      const record = await readStoredArchive(key, user.id, abort.signal, archive);
      expect(await readArchivedMemo(key, record!, user.id, abort.signal)).toBe(details);
    }
    calls.length=0;
    const restore=startPlannerRestore(user,abort.signal,s=>{states=s;},accepted,patch,()=>{throw new Error('fatal');});
    await restore.restore('planner:1');
    if(lost){
      expect(states['planner:1']?.uncertain).toBe(true);
      await restore.recheck('planner:1');
      expect(states['planner:1']?.candidates?.map(n=>n.id)).toEqual(['2']);
      await restore.connect('planner:1','2');
      expect(calls.filter(c=>c==='POST /api/v1/planner_notes')).toHaveLength(1);
      expect(states['planner:1']?.uncertain).toBe(false);return;
    }
    expect(states['planner:1']?.uncertain).toBe(false);
    expect(calls).toHaveLength(completed?21:20);
    expect(calls.filter(c=>c==='GET /api/v1/planner_notes')).toHaveLength(1);
    expect(calls.filter(c=>c==='GET /api/v1/planner/overrides')).toHaveLength(0);
    expect(accepted).toHaveBeenCalledWith(expect.objectContaining({id:'2',markedComplete:completed,details}));
    expect(data[archivePath]).toBeUndefined();
    expect(data[`manual/${key}/lifecycle`]).toMatchObject({ value: 'active', archiveCleaned: true });
    expect(data[`manual/${key}/lifecycle`]).not.toHaveProperty('archive');
    calls.length=0;
    let trashStatus='loading';
    startTrash(user,abort.signal,r=>{trashStatus=r.status;},()=>{throw new Error('fatal');});
    await vi.waitFor(()=>expect(trashStatus).toBe('confirmed'));
    expect(calls).toHaveLength(3);expect(calls.filter(c=>c.endsWith('/profile'))).toHaveLength(2);
    let ready=false;
    const session=startPlannerSession(user,abort.signal,r=>{ready=r.status==='confirmed';});
    await vi.waitFor(()=>expect(ready).toBe(true));
    calls.length=0;
    expect((await session.set('2',!completed)).status).toBe('saved');
    expect(calls).toHaveLength(completed?4:3);

  } finally{abort.abort();}
});
