// @vitest-environment happy-dom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ReadBroker} from '../src/lms/read-broker';
import {createAcademicReader,setAcademicReader,readMetadata} from '../src/lms/shared-read';
import {getCurrentUser} from '../src/lms/current-user';
import {reportAssignments} from '../src/lms/assignments';
import {reportTermScope} from '../src/lms/terms';
import {reportPendingVideos} from '../src/lms/pending-videos';
vi.mock('../src/lms/current-user',()=>({getCurrentUser:vi.fn(async()=>({id:'42',loginId:'fixture'}))}));
let broker:ReadBroker;
let peer=0;
const disconnects:(()=>void)[]=[];
vi.mock('wxt/browser',()=>({browser:{runtime:{connect:()=>{
  const id=String(++peer), listeners:((m:any)=>void)[]=[], closed:(()=>void)[]=[];
  let disconnected=false;
  const send=(message:any)=>queueMicrotask(()=>{if(!disconnected)for(const listen of listeners)listen(message);});
  const disconnect=()=>{if(disconnected)return;disconnected=true;broker.disconnect(id);for(const listen of closed)listen();};
  disconnects.push(disconnect);
  return {onMessage:{addListener:(fn:any)=>listeners.push(fn)},onDisconnect:{addListener:(fn:any)=>closed.push(fn)},disconnect,
    postMessage:(m:any)=>{if(disconnected)throw new Error('disconnected');
      if(m.type==='register')broker.connect(id,{account:JSON.stringify(m.user),send});
      if(m.type==='read')broker.read(id,m.request,m.jobs,m.policy,m.metadata);
      if(m.type==='finish')broker.finish(id,m.token,m.outcome,m.cacheable);
      if(m.type==='finishBatch')broker.finishBatch(id,m.results);
      if(m.type==='cancel')broker.cancel(id,m.request);
      if(m.type==='permit')send({type:'permit',id:m.id});
    }};
}}}}));
const user={id:'42',loginId:'fixture'};
beforeEach(()=>{
  vi.mocked(getCurrentUser).mockImplementation(async()=>user);
  broker=new ReadBroker();peer=0;vi.mocked(getCurrentUser).mockClear();
  vi.stubGlobal('fetch',vi.fn(async(input:string)=>Object.defineProperty(new Response('[]'), 'url',{value:String(input)})));
});
afterEach(()=>{setAcademicReader(undefined);for(const close of disconnects.splice(0))close();vi.unstubAllGlobals();});
it('routes real assignment GETs through one producer across three clients, then serves a warm client without GET',async()=>{
  const descriptors=Array.from({length:13},(_,i)=>({kind:'assignments' as const,course:String(i+1)}));
  const clients=[createAcademicReader(user),createAcademicReader(user),createAcademicReader(user)];
  const results=await Promise.all(clients.map(client=>client.read(descriptors,new AbortController().signal)));
  expect(fetch).toHaveBeenCalledTimes(13);
  expect(getCurrentUser).toHaveBeenCalledTimes(1); // One producer check for the whole batch.
  expect(results.every(result=>result.length===13)).toBe(true);
  const warm=createAcademicReader(user);
  await warm.read(descriptors,new AbortController().signal);
  expect(fetch).toHaveBeenCalledTimes(13);
});
it('does not cache or deliver account-mismatched producer values as successful data',async()=>{
  vi.mocked(getCurrentUser).mockResolvedValueOnce({id:'43',loginId:'other'});
  const client=createAcademicReader(user);
  await expect(client.read([{kind:'assignments',course:'1'}],new AbortController().signal)).rejects.toMatchObject({code:'ACCOUNT_CHANGED'});
  const retry=createAcademicReader(user);
  await retry.read([{kind:'assignments',course:'1'}],new AbortController().signal);
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('refreshes only the due course at unlock and reuses the other course results',async()=>{
  const descriptors=Array.from({length:13},(_,i)=>({kind:'assignments' as const,course:String(i+1)}));
  await createAcademicReader(user).read(descriptors,new AbortController().signal);
  const unlocking=createAcademicReader(user,{kind:'unlock',demand:'after-start'},new Set(['3']));
  await unlocking.read(descriptors,new AbortController().signal);
  expect(fetch).toHaveBeenCalledTimes(14);
  expect(String(vi.mocked(fetch).mock.calls.at(-1)![0])).toContain('/courses/3/assignments?');
});
it('refreshes only the opening video course even with a warm module cache',async()=>{
  metadataFetch();
  const descriptors = ['1','2'].map(course => ({ kind: 'modules' as const, course }));
  const signal = new AbortController().signal;
  await createAcademicReader(user).read(descriptors,signal);
  const unlocking = createAcademicReader(user,{kind:'unlock',demand:'video'},new Set(),false,new Set(['2']));
  await unlocking.read(descriptors,signal);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(String(vi.mocked(fetch).mock.calls.at(-1)![0])).toContain('/courses/2/modules?');
});
it('can reconnect after two separate idle disconnections',async()=>{
  const client=createAcademicReader(user);
  await client.read([{kind:'assignments',course:'1'}],new AbortController().signal);
  disconnects[0]!();
  await client.read([{kind:'assignments',course:'2'}],new AbortController().signal);
  disconnects[1]!();
  await client.read([{kind:'assignments',course:'3'}],new AbortController().signal);
  expect(fetch).toHaveBeenCalledTimes(3);
});
function metadataFetch(restrictedStatus=200) {
  vi.stubGlobal('document',{cookie:'xn_api_token=fixture'});
  const fetcher=vi.fn(async(input:string)=>{
    const path=new URL(String(input)).pathname;
    const data=path.endsWith('/profile')?{id:42,login_id:'fixture'}:
      path.endsWith('/terms')?{enrollment_terms:[{id:10,name:'Term'},{id:20,name:'Other'}]}:
      path.endsWith('/learn_activities/courses')?[{id:1,term_id:new URL(String(input)).searchParams.get('term_ids[]'),name:'Course',ended:false}]:
      path.endsWith('/to_dos')?{to_dos:[]}:[];
    return Object.defineProperty(new Response(JSON.stringify(data),{status:path==='/api/v1/courses'?restrictedStatus:200}),'url',{value:String(input)});
  });
  vi.stubGlobal('fetch',fetcher);return fetcher;
}
it('uses exactly four real profile GETs in the cold learning pipeline and no extra metadata GET on warm startup',async()=>{
  const fetcher=metadataFetch();
  const actual=await vi.importActual<typeof import('../src/lms/current-user')>('../src/lms/current-user');
  vi.mocked(getCurrentUser).mockImplementation(actual.getCurrentUser);
  const signal=new AbortController().signal;
  await getCurrentUser(signal); // Initial session identity.
  setAcademicReader(createAcademicReader(user));
  const metadata=(await readMetadata(user,['10'],signal,true,true))!;
  expect(metadata.valid).toBe(true);
  await Promise.all([reportPendingVideos(['10'],metadata.courses!,user,signal),reportAssignments(metadata.courses!,user,signal,undefined,metadata.access)]);
  expect(fetcher.mock.calls.filter(([url])=>new URL(url).pathname.endsWith('/profile'))).toHaveLength(4);
  await getCurrentUser(signal);
  setAcademicReader(createAcademicReader(user,{kind:'ttl'},undefined,true));
  const before=fetcher.mock.calls.length;
  await readMetadata(user,['10'],signal,true,true);
  expect(fetcher).toHaveBeenCalledTimes(before);
  await readMetadata(user,['10'],signal); // An old startup proof is not reused on later scope changes.
  expect(fetcher).toHaveBeenCalledTimes(before+1);
});
it('passes a failed access inventory to assignments without retrying it or hiding the course',async()=>{
  const fetcher=metadataFetch(503),signal=new AbortController().signal;
  setAcademicReader(createAcademicReader(user));
  const metadata=(await readMetadata(user,['10'],signal))!;
  expect(metadata.access.error).toBe('REQUEST_FAILED');
  await reportAssignments(metadata.courses!,user,signal,undefined,metadata.access);
  expect(fetcher.mock.calls.filter(([url])=>new URL(url).pathname==='/api/v1/courses')).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([url])=>new URL(url).pathname.endsWith('/assignments'))).toHaveLength(1);
});
it('does not request courses for an ID outside the verified term list',async()=>{
  const fetcher=metadataFetch(),signal=new AbortController().signal;
  setAcademicReader(createAcademicReader(user));
  expect((await readMetadata(user,['999'],signal))!.valid).toBe(false);
  expect(fetcher.mock.calls.filter(([url])=>new URL(url).pathname.endsWith('/learn_activities/courses'))).toHaveLength(0);
});
it('uses a verified foreign term future for a partially overlapping metadata batch',async()=>{
  const fetcher=metadataFetch(),signal=new AbortController().signal;
  const first=createAcademicReader(user),second=createAcademicReader(user);
  const descriptors=(term:string)=>[{kind:'terms' as const},{kind:'courses' as const,terms:[term]},{kind:'restricted' as const}];
  const context=(term:string)=>({termsKey:JSON.stringify({kind:'terms'}),selected:[term]});
  const [a,b]=await Promise.all([first.outcomes(descriptors('10'),signal,false,context('10')),second.outcomes(descriptors('20'),signal,false,context('20'))]);
  expect(a.every(value=>!value.error)).toBe(true);expect(b.every(value=>!value.error)).toBe(true);
  expect(fetcher.mock.calls.filter(([url])=>new URL(url).pathname.endsWith('/terms'))).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([url])=>new URL(url).pathname.endsWith('/learn_activities/courses'))).toHaveLength(2);
});
it('withholds fresh metadata from followers until the producer identity check completes',async()=>{
  metadataFetch();
  let verify!:()=>void;
  vi.mocked(getCurrentUser).mockImplementationOnce(()=>new Promise(resolve=>{verify=()=>resolve(user);}));
  const first=createAcademicReader(user),second=createAcademicReader(user),signal=new AbortController().signal;
  const jobs=[{kind:'terms' as const},{kind:'courses' as const,terms:['10']},{kind:'restricted' as const}];
  const context={termsKey:JSON.stringify({kind:'terms'}),selected:['10']};
  let received=false;
  const a=first.outcomes(jobs,signal,false,context);
  const b=second.outcomes(jobs,signal,false,context).then(result=>{received=true;return result;});
  await vi.waitFor(()=>expect(verify).toBeTypeOf('function'));
  expect(received).toBe(false);
  verify();
  await Promise.all([a,b]);expect(received).toBe(true);
});
it('rebinds a foreign term gate when its producer cancels and exits',async()=>{
  const normal=metadataFetch();
  const original=normal.getMockImplementation()!;
  let terms=0;
  normal.mockImplementation((input:string,init?:RequestInit)=>{
    if(new URL(input).pathname.endsWith('/terms') && ++terms===1)return new Promise((_resolve,reject)=>{init?.signal?.addEventListener('abort',()=>reject(init.signal!.reason),{once:true});});
    return original(input);
  });
  const a=createAcademicReader(user),b=createAcademicReader(user),controller=new AbortController();
  const jobs=(term:string)=>[{kind:'terms' as const},{kind:'courses' as const,terms:[term]},{kind:'restricted' as const}];
  const context=(term:string)=>({termsKey:JSON.stringify({kind:'terms'}),selected:[term]});
  const abandoned=a.outcomes(jobs('10'),controller.signal,false,context('10')).catch(()=>[]);
  const surviving=b.outcomes(jobs('20'),new AbortController().signal,false,context('20'));
  await vi.waitFor(()=>expect(terms).toBe(1));
  controller.abort();a.close();
  const result=await surviving;await abandoned;
  expect(result.every(outcome=>!outcome.error)).toBe(true);
  expect(normal.mock.calls.filter(([url])=>new URL(url).pathname.endsWith('/learn_activities/courses')).map(([url])=>new URL(url).searchParams.get('term_ids[]'))).toEqual(['20']);
});
it('runs the real term observer and collectors through the grouped entry path',async()=>{
  const doc=document,fetcher=metadataFetch();
  vi.stubGlobal('document',doc);vi.spyOn(doc,'cookie','get').mockReturnValue('xn_api_token=fixture');
  const actual=await vi.importActual<typeof import('../src/lms/current-user')>('../src/lms/current-user');
  vi.mocked(getCurrentUser).mockImplementation(actual.getCurrentUser);
  const controller=new AbortController();
  doc.body.innerHTML='<header class="xndb-header"><div class="xndb-header-selected_term-wrap"><button class="xndb-header-selected_term-button" value="10"></button></div></header>';
  await getCurrentUser(controller.signal);
  setAcademicReader(createAcademicReader(user,{kind:'ttl'},undefined,true));
  const statuses:string[]=[];
  await new Promise<void>((resolve,reject)=>{
    void reportTermScope(user,doc,controller.signal,(scope,metadata)=>{
      statuses.push(scope.status);
      if(scope.status==='CONFIRMED')void Promise.all([
        reportPendingVideos(scope.ids,metadata!.courses!,user,controller.signal),
        reportAssignments(metadata!.courses!,user,controller.signal,undefined,metadata!.access),
      ]).then(()=>resolve(),reject);
    }).catch(reject);
  });
  controller.abort();
  expect(statuses).toEqual(['LOADING','CONFIRMED']);
  expect(fetcher.mock.calls.filter(([url])=>new URL(url).pathname.endsWith('/profile'))).toHaveLength(4);
  expect(fetcher.mock.calls.filter(([url])=>new URL(url).pathname.endsWith('/learn_activities/courses'))).toHaveLength(1);
});
it('rebinds a gate to another request on the same document when the original request cancels',async()=>{
  metadataFetch();
  const client=createAcademicReader(user),blocker=createAcademicReader(user);
  let release!:()=>void;
  vi.mocked(getCurrentUser).mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve(user);}));
  const terms=blocker.read([{kind:'terms'}],new AbortController().signal);
  await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
  const jobs=[{kind:'terms' as const},{kind:'courses' as const,terms:['10']},{kind:'restricted' as const}];
  const context={termsKey:JSON.stringify({kind:'terms'}),selected:['10']},controller=new AbortController();
  const first=client.outcomes(jobs,controller.signal,false,context).catch(()=>[]);
  const second=client.outcomes(jobs,new AbortController().signal,false,context);
  controller.abort();release();
  const result=await second;await first;await terms;
  expect(result.every(item=>!item.error)).toBe(true);
});
