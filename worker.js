const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const json = (data, status=200) => new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
const ASSET_BASE = "https://raw.githubusercontent.com/Brianzito00/Elkarioz/main/public";
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") return json({ ok: true, service: "elkarioz-cloudflare", database: !!env.DB, realtime: !!env.ROOMS });
    if (url.pathname === "/socket.io" || url.pathname.startsWith("/socket.io/")) {
      if (request.headers.get("Upgrade") !== "websocket") return json({ ok: true, transport: "websocket", hint: "Use WebSocket upgrade." });
      return env.ROOMS.get(env.ROOMS.idFromName("elkarioz-global-room")).fetch(request);
    }
    const assetPath = url.pathname === "/" ? "/ficha.html" : url.pathname;
    if (assetPath.includes("..") || assetPath.startsWith("//")) return new Response("Not found", {status:404});
    const cacheKey = new Request("https://elkarioz-static-cache.invalid" + assetPath + "?v=palette-contrast-20261228-6");
    const cache = caches.default;
    let response = await cache.match(cacheKey);
    if (!response) {
      const upstream = await fetch(ASSET_BASE + assetPath);
      if (!upstream.ok) return new Response("Arquivo não encontrado.", {status:upstream.status===404?404:502});
      const headers = new Headers(upstream.headers);
      const extension = assetPath.split(".").pop().toLowerCase();
      const mime = { html:"text/html; charset=utf-8", css:"text/css; charset=utf-8", js:"text/javascript; charset=utf-8", json:"application/json; charset=utf-8", svg:"image/svg+xml", png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg", webp:"image/webp", gif:"image/gif", pdf:"application/pdf", woff2:"font/woff2" }[extension];
      if (mime) headers.set("Content-Type", mime);
      headers.set("Cache-Control", assetPath.endsWith(".html") ? "public, max-age=60, s-maxage=300" : "public, max-age=3600, s-maxage=86400");
      headers.set("Access-Control-Allow-Origin","*");
      response = new Response(upstream.body,{status:upstream.status,headers});
      ctx.waitUntil(cache.put(cacheKey,response.clone()));
    }
    return response;
  }
};

export class ElkariozRoom {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ sala: "", overlaySala: "" });
    server.send(JSON.stringify({ event: "connect", data: { connected: true } }));
    return new Response(null, { status: 101, webSocket: client });
  }
  async readState(key, fallback) { return (await this.ctx.storage.get(key)) ?? fallback; }
  send(ws, event, data) { try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event, data })); } catch {} }
  broadcast(event, data, except=null, predicate=()=>true) {
    for (const ws of this.ctx.getWebSockets()) if (ws !== except && predicate(ws)) this.send(ws,event,data);
  }
  async ack(ws, id, data) { if (id) this.send(ws,"__ack",{ id, data }); }
  async webSocketMessage(ws, message) {
    let packet; try { packet = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)); } catch { return; }
    const event = packet.event, data = packet.data, ackId = packet.ackId;
    let attachment = ws.deserializeAttachment() || { sala:"", overlaySala:"" };
    const sala = String(data?.uid || data?.uidSala || data?.sala || attachment.sala || "").trim().toUpperCase();
    if (sala && /^[A-Z0-9_-]{1,64}$/.test(sala)) { attachment.sala = sala; ws.serializeAttachment(attachment); }
    const persistFicha = async ficha => {
      const id = String(ficha.idUnico || "").trim(); if (!id) return;
      const uid = String(ficha.uidSala || sala || "").trim().toUpperCase();
      await this.env.DB.prepare("INSERT INTO fichas (id_unico, uid_sala, dados, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id_unico) DO UPDATE SET uid_sala=excluded.uid_sala, dados=excluded.dados, updated_at=excluded.updated_at")
        .bind(id, uid, JSON.stringify({ ...ficha, uidSala: uid }), Date.now()).run();
    };
    const getFicha = async id => {
      if (!id) return null;
      const row = await this.env.DB.prepare("SELECT dados FROM fichas WHERE id_unico = ?").bind(id).first();
      if (!row) return null; try { return JSON.parse(row.dados); } catch { return null; }
    };
    try {
      switch(event) {
        case "solicitarEstadoSala": {
          const room = String(data || "").trim().toUpperCase();
          attachment.sala = room; ws.serializeAttachment(attachment);
          const state=await this.readState("room:"+room,{});
          const saved=await this.env.DB.prepare("SELECT id_unico,dados FROM fichas WHERE uid_sala = ?").bind(room).all();
          for(const row of (saved.results||[])){try{const ficha=JSON.parse(row.dados);state[row.id_unico]={...ficha,...(state[row.id_unico]||{})};}catch{}}
          await this.ctx.storage.put("room:"+room,state);
          this.send(ws,"estadoSalaCompleto",state); break;
        }
        case "atualizarDados": {
          if (!data?.uid || !data?.dados?.idUnico) break;
          const room=String(data.uid).trim().toUpperCase(),id=String(data.dados.idUnico);
          attachment.sala=room;ws.serializeAttachment(attachment);
          const state=await this.readState("room:"+room,{}),merged={...(state[id]||{}),...data.dados};
          state[id]=merged;await this.ctx.storage.put("room:"+room,state);await persistFicha(merged);
          this.broadcast("atualizarDados",{uid:room,dados:merged});
          this.broadcast("recursos_ficha_atualizados",{idUnico:id,uid:room,hpAtual:merged.hpAtual,hpMax:merged.hpMax,hpTemporario:merged.hpTemporario,mpAtual:merged.mpAtual,mpMax:merged.mpMax,mpTemporario:merged.mpTemporario},ws);
          break;
        }
        case "salvar_ficha_db": {
          if(!data?.idUnico)break;
          const previous=await getFicha(String(data.idUnico)),ficha={...(previous||{}),...data};
          await persistFicha(ficha);
          const room=String(ficha.uidSala||"").trim().toUpperCase();
          if(room){const state=await this.readState("room:"+room,{});state[String(ficha.idUnico)]={...(state[String(ficha.idUnico)]||{}),...ficha};await this.ctx.storage.put("room:"+room,state);this.broadcast("atualizarDados",{uid:room,dados:state[String(ficha.idUnico)]});}
          this.broadcast("recursos_ficha_atualizados",{idUnico:String(ficha.idUnico),uid:room,hpAtual:ficha.hpAtual,hpMax:ficha.hpMax,hpTemporario:ficha.hpTemporario,mpAtual:ficha.mpAtual,mpMax:ficha.mpMax,mpTemporario:ficha.mpTemporario},ws);
          this.broadcast("ficha_atualizada",{idUnico:String(ficha.idUnico),uidSala:room,dados:ficha},ws);break;
        }
        case "pedir_ficha_db": { const id=String(data?.idUnico||data||"").trim();await this.ack(ws,ackId,await getFicha(id));break; }
        case "definir_condicoes_jogador": {
          const uid=String(data?.uid||"").trim().toUpperCase(),id=String(data?.idUnico||"").trim();
          if(!uid||!id||!Array.isArray(data.condicoes)){await this.ack(ws,ackId,{ok:false,error:"Dados da condição inválidos."});break;}
          const ficha=await getFicha(id);if(!ficha){await this.ack(ws,ackId,{ok:false,error:"Ficha do jogador não encontrada no banco."});break;}
          ficha.condicoesAtivas=data.condicoes.slice(0,30);ficha.uidSala=uid;await persistFicha(ficha);
          const state=await this.readState("room:"+uid,{});state[id]={...(state[id]||{}),...ficha};await this.ctx.storage.put("room:"+uid,state);
          this.broadcast("atualizarDados",{uid,dados:state[id]});this.broadcast("ficha_atualizada",{idUnico:id,uidSala:uid,dados:ficha});
          await this.ack(ws,ackId,{ok:true,condicoes:ficha.condicoesAtivas});break;
        }
        case "kick_player": {
          const room=String(data?.uidSala||"").trim().toUpperCase(),id=String(data?.idUnico||"");
          const state=await this.readState("room:"+room,{});delete state[id];await this.ctx.storage.put("room:"+room,state);this.broadcast("player_kicked",data);break;
        }
        case "portrait_overlay_join": {
          const room=String(data?.sala||"").trim().toUpperCase();
          if(!/^[A-Z0-9_-]{1,64}$/.test(room)){await this.ack(ws,ackId,{ok:false,error:"Sala inválida."});break;}
          attachment.overlaySala=room;ws.serializeAttachment(attachment);
          this.send(ws,"portrait_overlay_state",await this.readState("portrait:"+room,{sala:room,visible:false}));await this.ack(ws,ackId,{ok:true});break;
        }
        case "portrait_overlay_toggle": {
          const room=String(data?.sala||"").trim().toUpperCase(),id=String(data?.playerId||"").trim().slice(0,40),url=String(data?.url||"").trim();
          if(!room||!id||!url||url.length>250000||!(url.startsWith("http://")||url.startsWith("https://")||(url.startsWith("/")&&!url.startsWith("//"))||url.startsWith("data:image/"))){await this.ack(ws,ackId,{ok:false,error:"Configure a mesa e uma foto válida."});break;}
          const old=await this.readState("portrait:"+room,{sala:room,visible:false}),kind=["local","monstro","npc"].includes(data.kind)?data.kind:"personagem",portrait={sala:room,visible:true,playerId:id,nome:String(data.nome||"Aventureiro").slice(0,90),raca:String(data.raca||"").slice(0,65),kind,url,updatedAt:Date.now()},local=old?.kind==="local"?old:(old?.localRetorno||null);
          let next,visible;if(old?.visible&&old.playerId===id){visible=false;next=kind!=="local"&&local?{...local,visible:true,updatedAt:Date.now()}:{sala:room,visible:false,updatedAt:Date.now()};}else{visible=true;next=kind==="local"?portrait:(local?{...portrait,localRetorno:local}:portrait);}
          await this.ctx.storage.put("portrait:"+room,next);this.broadcast("portrait_overlay_state",next,null,peer=>(peer.deserializeAttachment()||{}).overlaySala===room);await this.ack(ws,ackId,{ok:true,visible});break;
        }
        case "portrait_overlay_clear": {
          const room=String(data?.sala||"").trim().toUpperCase();if(!room){await this.ack(ws,ackId,{ok:false,error:"Sala inválida."});break;}
          const empty={sala:room,visible:false,updatedAt:Date.now()};await this.ctx.storage.put("portrait:"+room,empty);this.broadcast("portrait_overlay_state",empty,null,peer=>(peer.deserializeAttachment()||{}).overlaySala===room);await this.ack(ws,ackId,{ok:true});break;
        }
        case "gm_send_item": case "gm_send_entity": case "player_dice_roll": this.broadcast(event,data);break;
        default: break;
      }
    } catch(error) { await this.ack(ws,ackId,{ok:false,error:"Falha interna ao processar evento."}); console.error("Elkarioz event error",event,error); }
  }
  async webSocketClose(ws) { try { ws.close(); } catch {} }
  async webSocketError(ws) { try { ws.close(); } catch {} }
}