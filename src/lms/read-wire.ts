// Chrome message limits are independent of the cache admission budget.
export function readWire(sendRaw:(message:unknown)=>void, deliver:(message:any)=>void, failed:()=>void) {
  const size=128*1024;
  const incoming=new Map<string,{parts:Map<number,string>;total:number;length:number;timer:ReturnType<typeof setTimeout>}>();
  return {
    send(message:unknown) {
      const text=JSON.stringify(message);
      if(text.length<=size){sendRaw(message);return;}
      const id=crypto.randomUUID(),total=Math.ceil(text.length/size);
      for(let index=0;index<total;index++)sendRaw({type:'academic-chunk',id,index,total,length:text.length,text:text.slice(index*size,(index+1)*size)});
    },
    receive(message:any) {
      if(message?.type!=='academic-chunk'){deliver(message);return;}
      try {
        if(typeof message.id!=='string' || typeof message.text!=='string' || message.text.length>size || !Number.isSafeInteger(message.index) || !Number.isSafeInteger(message.total) || !Number.isSafeInteger(message.length) || message.total<1 || message.length<1 || message.total!==Math.ceil(message.length/size) || message.index<0 || message.index>=message.total)throw new Error();
        let entry=incoming.get(message.id);
        if(!entry){entry={parts:new Map(),total:message.total,length:message.length,timer:setTimeout(failed,60000)};incoming.set(message.id,entry);}
        if(entry.total!==message.total || entry.length!==message.length || entry.parts.has(message.index))throw new Error();
        entry.parts.set(message.index,message.text);
        if(entry.parts.size!==entry.total)return;
        clearTimeout(entry.timer);incoming.delete(message.id);
        const text=Array.from({length:entry.total},(_,index)=>entry.parts.get(index)!).join('');
        if(text.length!==entry.length)throw new Error();
        deliver(JSON.parse(text));
      }catch{failed();}
    },
    clear(){for(const entry of incoming.values())clearTimeout(entry.timer);incoming.clear();},
  };
}
