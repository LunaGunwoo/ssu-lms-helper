// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from 'vitest';
const local = vi.hoisted(()=>({value:{} as Record<string,unknown>}));
vi.mock('wxt/browser',()=>({browser:{storage:{local:{get:async()=>structuredClone(local.value),set:async(o:object)=>{Object.assign(local.value,structuredClone(o));},remove:async(k:string)=>{delete local.value[k];}}}}}));
import {startPlannerDeletion} from '../src/lms/planner-delete';
import {startPlannerRestore, type RestoreState} from '../src/lms/planner-restore';
import {startPlannerSession} from '../src/lms/planner-session';
import {startTrash} from '../src/lms/trash';
const user={id:'42',loginId:'fixture'};
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
it.each([[false,false],[true,false],[false,true]])('counts actual HTTP requests and recovers lost responses, completed=%s lost=%s',async (completed,lost)=>{
  vi.useFakeTimers();local.value={};document.cookie='_csrf_token=synthetic';
  let notes:any[]=[{id:1,user_id:42,title:'Synthetic',details:'Memo',course_id:null,todo_date:new Date().toISOString(),workflow_state:'active'}];
  const overrides:any[]=completed?[{id:7,user_id:42,plannable_type:'planner_note',plannable_id:1,marked_complete:true,dismissed:false,workflow_state:'active'}]:[];
  const data:Record<string,any>={}, calls:string[]=[];
  const prefix='/api/v1/users/self/custom_data/ssu_lms_todo/v1/';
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
      else if(data[key])out={data:data[key]};else{out={message:'no data for scope'};status=400;}
    }
    else if(p==='/api/v1/planner_notes'&&method==='GET')out=notes.filter(n=>n.workflow_state==='active');
    else if(p==='/api/v1/planner_notes'&&method==='POST'){out={...JSON.parse(init.body as string),id:2,user_id:42,workflow_state:'active'};notes.push(out);if(lost)throw new Error('lost POST response');}
    else if(p==='/api/v1/planner/overrides'&&method==='GET')out=overrides;
    else if(p==='/api/v1/planner/overrides'&&method==='POST'){out={...JSON.parse(init.body as string),id:8,user_id:42,workflow_state:'active'};overrides.push(out);}
    else if(p.startsWith('/api/v1/planner/overrides/')){out=overrides.find(n=>String(n.id)===p.split('/').pop());if(method==='PUT')Object.assign(out,JSON.parse(init.body as string));}
    else if(p.startsWith('/api/v1/planner_notes/')){out=notes.find(n=>String(n.id)===p.split('/').pop());if(method==='DELETE')out.workflow_state='deleted';}
    else throw new Error('Unexpected HTTP '+method+' '+p);
    const response=new Response(JSON.stringify(out),{status});Object.defineProperty(response,'url',{value:url.href});return response;
  }));
  const abort=new AbortController(),removed=vi.fn(),accepted=vi.fn(),patch=vi.fn();let states:Record<string,RestoreState>={};
  try{
    const deletion=startPlannerDeletion(user,abort.signal,()=>{},{acquire(){},release(){},removeContent:removed},()=>{throw new Error('fatal');},patch);
    expect(await deletion.remove('1')).toBe(true);
    expect(calls).toHaveLength(11);expect(calls.filter(c=>c.endsWith('/profile'))).toHaveLength(3);
    expect(calls.filter(c=>c==='GET /api/v1/planner_notes')).toHaveLength(0);expect(patch).toHaveBeenCalledOnce();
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
    expect(calls).toHaveLength(completed?18:17);expect(calls.filter(c=>c.endsWith('/profile'))).toHaveLength(4);
    expect(calls.filter(c=>c==='GET /api/v1/planner_notes')).toHaveLength(1);
    expect(calls.filter(c=>c==='GET /api/v1/planner/overrides')).toHaveLength(0);
    expect(accepted).toHaveBeenCalledWith(expect.objectContaining({id:'2',markedComplete:completed}));
    calls.length=0;
    let trashStatus='loading';
    startTrash(user,abort.signal,r=>{trashStatus=r.status;},()=>{throw new Error('fatal');});
    await vi.waitFor(()=>expect(trashStatus).toBe('confirmed'));
    expect(calls).toHaveLength(4);expect(calls.filter(c=>c.endsWith('/profile'))).toHaveLength(2);
    let ready=false;
    const session=startPlannerSession(user,abort.signal,r=>{ready=r.status==='confirmed';});
    await vi.waitFor(()=>expect(ready).toBe(true));
    calls.length=0;
    expect((await session.set('2',!completed)).status).toBe('saved');
    expect(calls).toHaveLength(completed?4:3);

  } finally{abort.abort();}
});
