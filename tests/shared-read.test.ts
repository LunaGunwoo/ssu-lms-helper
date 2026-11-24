import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ReadBroker} from '../src/lms/read-broker';
import {createAcademicReader,setAcademicReader} from '../src/lms/shared-read';
import {getCurrentUser} from '../src/lms/current-user';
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
      if(m.type==='read')broker.read(id,m.request,m.jobs,m.policy);
      if(m.type==='finish')broker.finish(id,m.token,m.outcome,m.cacheable);
      if(m.type==='cancel')broker.cancel(id,m.request);
      if(m.type==='permit')send({type:'permit',id:m.id});
    }};
}}}}));
const user={id:'42',loginId:'fixture'};
beforeEach(()=>{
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
it('can reconnect after two separate idle disconnections',async()=>{
  const client=createAcademicReader(user);
  await client.read([{kind:'assignments',course:'1'}],new AbortController().signal);
  disconnects[0]!();
  await client.read([{kind:'assignments',course:'2'}],new AbortController().signal);
  disconnects[1]!();
  await client.read([{kind:'assignments',course:'3'}],new AbortController().signal);
  expect(fetch).toHaveBeenCalledTimes(3);
});
