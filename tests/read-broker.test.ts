import {describe,it,expect} from 'vitest';
import {ReadBroker, type ReadPolicy} from '../src/lms/read-broker';
function harness() {
  let now=100_000;
  const broker=new ReadBroker(undefined,()=>now);
  const messages = new Map<string, any[]>();
  for(const id of ['a','b','c','other']) { const list:any[]=[];messages.set(id,list);broker.connect(id,{account:id==='other'?'other':'same',send:m=>list.push(m)}); }
  const read=(peer:string,ids:string[],policy:ReadPolicy={kind:'ttl'})=>broker.read(peer,crypto.randomUUID(),ids.map(key=>({key,descriptor:{kind:'assignments',course:key}})),policy);
  const execute=(peer:string)=>messages.get(peer)!.filter(m=>m.type==='execute').flatMap(m=>m.jobs);
  const finish=(peer:string)=>{for(const job of execute(peer))broker.finish(peer,job.token,{value:{items:[]}},true);};
  return {broker,messages,read,execute,finish,advance:(ms:number)=>{now+=ms;}};
}
describe('shared academic reads',()=>{
  it('collects C courses once across three documents and serves warm reentry without execution',()=>{
    const h=harness(), ids=Array.from({length:13},(_,i)=>String(i+1));
    for(const peer of ['a','b','c'])h.read(peer,ids);
    expect(h.execute('a')).toHaveLength(13);expect(h.execute('b')).toHaveLength(0);expect(h.execute('c')).toHaveLength(0);
    h.finish('a');h.read('b',ids);
    expect(h.execute('b')).toHaveLength(0);
    expect(h.messages.get('b')!.filter(m=>m.type==='result')).toHaveLength(26);
  });
  it('reserves partially overlapping scopes without circular waits',()=>{
    const h=harness();h.read('a',['1','2']);h.read('b',['2','3']);h.read('c',['3','1']);
    expect(h.execute('a')).toHaveLength(2);expect(h.execute('b')).toHaveLength(1);expect(h.execute('c')).toHaveLength(0);
    h.finish('a');h.finish('b');expect(h.messages.get('c')!.filter(m=>m.type==='result')).toHaveLength(2);
  });
  it('isolates accounts and expires from collection start rather than finish',()=>{
    const h=harness();h.read('a',['1']);h.read('other',['1']);expect(h.execute('other')).toHaveLength(1);
    h.advance(599_000);h.finish('a');h.advance(1_001);h.read('b',['1']);expect(h.execute('b')).toHaveLength(1);
  });
  it('coalesces manual requests for five seconds and never substitutes a preceding normal request',()=>{
    const h=harness();h.read('a',['1']);h.read('b',['1'],{kind:'manual',demand:'first'});expect(h.execute('b')).toHaveLength(1);
    h.finish('b');h.advance(4999);h.read('c',['1'],{kind:'manual',demand:'second'});expect(h.execute('c')).toHaveLength(0);
    h.advance(2);h.read('c',['1'],{kind:'manual',demand:'third'});expect(h.execute('c')).toHaveLength(1);
  });
  it('fences an old result after a forced request and does not cache failures',()=>{
    const h=harness();h.read('a',['1']);h.read('b',['1'],{kind:'unlock',demand:'now'});
    h.finish('b');for(const job of h.execute('a'))h.broker.finish('a',job.token,{value:{stale:true}},true);
    h.read('c',['1']);expect(h.messages.get('c')!.at(-1).outcome.value).toEqual({items:[]});
    h.read('a',['2']);h.broker.finish('a',h.execute('a').at(-1).token,{error:'REQUEST_FAILED'},false);h.read('b',['2']);expect(h.execute('b')).toHaveLength(2);
  });
  it('keeps a producer alive when only one subscriber cancels',()=>{
    const h=harness();h.read('a',['1']);h.read('b',['1']);h.broker.cancel('a');h.finish('a');
    expect(h.messages.get('a')!.filter(m=>m.type==='result')).toHaveLength(0);expect(h.messages.get('b')!.filter(m=>m.type==='result')).toHaveLength(1);
  });
  it('reassigns reads to a surviving consumer on producer loss',()=>{
    const h=harness();h.read('a',['1']);h.read('b',['1']);h.broker.disconnect('a');expect(h.execute('b')).toHaveLength(1);h.finish('b');expect(h.messages.get('b')!.at(-1).outcome.value).toEqual({items:[]});
  });
});
