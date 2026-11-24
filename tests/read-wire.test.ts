import {expect,it,vi} from 'vitest';
import {readWire} from '../src/lms/read-wire';
it('delivers a result larger than the cache budget intact through bounded message frames',()=>{
  const frames:unknown[]=[],deliver=vi.fn(),failed=vi.fn();
  const sender=readWire(frame=>frames.push(frame),()=>{},failed);
  const receiver=readWire(()=>{},deliver,failed);
  const result={type:'result',value:'한글'.repeat(2_200_000)};
  sender.send(result);
  expect(frames.length).toBeGreaterThan(1);
  for(const frame of frames.reverse())receiver.receive(frame);
  expect(deliver).toHaveBeenCalledExactlyOnceWith(result);expect(failed).not.toHaveBeenCalled();
  sender.clear();receiver.clear();
});
it('rejects duplicate or inconsistent fragments instead of delivering truncated data',()=>{
  const frames:any[]=[],deliver=vi.fn(),failed=vi.fn();
  const sender=readWire(frame=>frames.push(frame),()=>{},failed);
  const receiver=readWire(()=>{},deliver,failed);
  sender.send({value:'x'.repeat(200_000)});
  receiver.receive(frames[0]);receiver.receive(frames[0]);
  expect(failed).toHaveBeenCalledOnce();expect(deliver).not.toHaveBeenCalled();receiver.clear();
});
