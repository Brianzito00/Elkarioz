(function(){
  function connect(){
    const handlers={}, pending=new Map(), queue=[];let seq=0,ws=null,closedByUser=false,retryTimer=null;
    const api={
      connected:false,
      on(name,fn){(handlers[name]||(handlers[name]=[])).push(fn);return api;},
      off(name,fn){if(!handlers[name])return api;handlers[name]=fn?handlers[name].filter(x=>x!==fn):[];return api;},
      emit(name,data,ack){
        const packet={event:name,data};
        if(typeof ack==="function"){packet.ackId=String(++seq);pending.set(packet.ackId,ack);}
        if(ws&&ws.readyState===WebSocket.OPEN)send(packet);else if(queue.length<300)queue.push(packet);else if(packet.ackId){pending.delete(packet.ackId);ack({ok:false,error:"Fila de conexão cheia."});}
        return api;
      },
      disconnect(){closedByUser=true;if(retryTimer)clearTimeout(retryTimer);if(ws)ws.close();return api;},
      connect(){closedByUser=false;openSocket();return api;}
    };
    function send(packet){
      try{ws.send(JSON.stringify(packet));if(packet.ackId)setTimeout(()=>{const fn=pending.get(packet.ackId);if(fn){pending.delete(packet.ackId);fn(null);}},15000);}
      catch(e){queue.unshift(packet);}
    }
    function openSocket(){
      if(closedByUser||ws&&[WebSocket.CONNECTING,WebSocket.OPEN].includes(ws.readyState))return;
      const proto=location.protocol==="https:"?"wss:":"ws:";
      ws=new WebSocket(proto+"//"+location.host+"/socket.io/?transport=websocket");
      ws.addEventListener("open",()=>{
        api.connected=true;(handlers.connect||[]).forEach(fn=>{try{fn()}catch(e){console.error(e)}});
        while(queue.length&&ws.readyState===WebSocket.OPEN)send(queue.shift());
      });
      ws.addEventListener("message",ev=>{
        let p;try{p=JSON.parse(ev.data)}catch{return;}
        if(p.event==="__ack"){const id=String(p.data&&p.data.id),fn=pending.get(id);if(fn){pending.delete(id);fn(p.data.data);}return;}
        (handlers[p.event]||[]).forEach(fn=>{try{fn(p.data)}catch(e){console.error(e)}});
      });
      ws.addEventListener("close",()=>{
        api.connected=false;(handlers.disconnect||[]).forEach(fn=>{try{fn("transport close")}catch(e){console.error(e)}});
        if(!closedByUser)retryTimer=setTimeout(openSocket,1500);
      });
      ws.addEventListener("error",()=>{if(!api.connected)(handlers.connect_error||[]).forEach(fn=>{try{fn(new Error("WebSocket connection failed"))}catch(e){console.error(e)}});});
    }
    openSocket();return api;
  }
  window.io=function(){return connect();};
})();