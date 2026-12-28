(function(){
  function connect(){
    const proto=location.protocol==="https:"?"wss:":"ws:";
    const ws=new WebSocket(proto+"//"+location.host+"/socket.io/?transport=websocket");
    const handlers={}, pending=new Map(); let seq=0,connected=false;
    const api={
      connected:false,
      on(name,fn){(handlers[name]||(handlers[name]=[])).push(fn);return api;},
      off(name,fn){if(!handlers[name])return api;handlers[name]=fn?handlers[name].filter(x=>x!==fn):[];return api;},
      emit(name,data,ack){
        const packet={event:name,data};
        if(typeof ack==="function"){const id=String(++seq);packet.ackId=id;pending.set(id,ack);setTimeout(()=>{if(pending.has(id)){pending.delete(id);ack(null);}},12000);}
        if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(packet));
        else if(typeof ack==="function"){pending.delete(packet.ackId);ack(null);}
        return api;
      },
      disconnect(){ws.close();return api;}
    };
    ws.addEventListener("open",()=>{connected=true;api.connected=true;(handlers.connect||[]).forEach(fn=>fn());});
    ws.addEventListener("message",ev=>{let p;try{p=JSON.parse(ev.data)}catch{return;}
      if(p.event==="__ack"){const fn=p.data&&pending.get(String(p.data.id));if(fn){pending.delete(String(p.data.id));fn(p.data.data);}return;}
      (handlers[p.event]||[]).forEach(fn=>{try{fn(p.data)}catch(e){console.error(e)}});
    });
    ws.addEventListener("close",()=>{connected=false;api.connected=false;(handlers.disconnect||[]).forEach(fn=>fn("transport close"));});
    ws.addEventListener("error",()=>{if(!connected)(handlers.connect_error||[]).forEach(fn=>fn(new Error("WebSocket connection failed")));});
    return api;
  }
  window.io=function(){return connect();};
})();