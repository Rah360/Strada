import {WebSocketServer,WebSocket} from 'ws'
import {createHash,randomBytes} from 'node:crypto'
import {readFrame} from '../src/road-pair.js'
import {RoomWorld} from '../src/headless-world.js'
import {createAccumulator} from '../src/headless-car.js'
import {serializeCarState} from '../src/headless-state.js'
import {snapshotFields} from '../src/headless-client.js'
import {validate} from '../src/headless-input.js'
import {RoomRace,raceGridPosition} from '../src/room-race.js'
import {playerName} from '../src/player-identity.js'

const token=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s)
const code=s=>typeof s==='string'&&/^[A-HJ-NP-Z2-9]{12}$/.test(s)
const hash=s=>createHash('sha256').update(s).digest('hex')
const index=(n,max)=>Number.isInteger(n)&&n>=0&&n<max
const grace=120000,waiting=900000,lifetime=7200000

// Ephemeral private rooms. The server owns membership, readiness and time;
// Relay drivers own physics; opt-in authoritative rooms use one server world.
export function attachRooms(server,{origin,host,now=Date.now}){
  const rooms=new Map(),wss=new WebSocketServer({noServer:true,maxPayload:12288,perMessageDeflate:false})
  function beginWorld(room){
    room.world=new RoomWorld({seats:[...room.players.keys()]})
    room.loop=createAccumulator({now});room.raceTicks=0;room.eventId=0;room.events=[]
    for(const p of room.players.values()){
      const car=room.world.cars.find(c=>c.seat===p.seat)
      car.carId=p.car;car.reset(raceGridPosition(p.seat).d,'drive')
      Object.assign(car,raceGridPosition(p.seat),{tint:p.seat,weather:room.setup.weather,autopilot:false})
      car.event=(type,data)=>{
        if(!['impact','blowout','recover','shift'].includes(type))return
        const payload=data&&typeof data==='object'?Object.fromEntries(Object.entries(data).filter(([k])=>k!=='other')):data
        room.events.push({eventId:++room.eventId,seat:p.seat,type,data:payload})
        if(room.events.length>256)room.events.shift()
      }
      Object.assign(p,{pending:[],receivedSeq:-1,lastAckSeq:-1,appliedTick:null,receivedAt:-Infinity,eventCursor:0,held:{},paused:false})
    }
  }
  function advance(){
    for(const room of rooms.values())if(room.world)room.loop.advance((tick,step)=>{
      if(now()<room.start)return
      room.raceTicks++
      const inputs=room.world.cars.map(car=>{
        const p=room.players.get(car.seat)
        if(!p)return {throttle:0,brake:.2,turn:0,hand:0}
        const next=p.pending.shift()
        if(next){
          p.held=next.input;p.receivedAt=next.at;p.lastAckSeq=next.input.seq;p.appliedTick=tick
          if(p.ws&&!p.paused&&now()-next.at<250){
            if(next.input.recover){car.recover();car.l=raceGridPosition(p.seat).l}
            if(next.input.gearShift){car.manual=true;car.started=true;car.paddle(next.input.gearShift)}
          }
        }
        return !p.ws||p.paused||now()-p.receivedAt>=250||room.race?.entries.get(p.seat)?.status!=='racing'
          ?{throttle:0,brake:.2,turn:0,hand:0}:p.held
      })
      room.world.tick(inputs,step)
      // Finish timing uses simulated elapsed seconds, excluding countdown.
      for(const car of room.world.cars)room.race.update(car.seat,car,room.start+room.raceTicks*step*1000)
    })
  }
  function snapshots(){
    for(const room of rooms.values())if(room.world){
      const visual=car=>({...Object.fromEntries(['seat',...snapshotFields].map(k=>[k,car[k]])),driverName:room.players.get(car.seat)?.name})
      for(const p of room.players.values())if(p.ws){
        send(p.ws,{type:'snapshot',tick:room.loop.tick,seat:p.seat,receivedSeq:p.receivedSeq,lastAckSeq:p.lastAckSeq,appliedTick:p.appliedTick,
          mine:serializeCarState(room.world.cars.find(c=>c.seat===p.seat)),latestEventId:room.eventId,
          peers:room.world.cars.filter(c=>c.seat!==p.seat).map(visual),
          events:room.events.filter(e=>e.seat===p.seat&&e.eventId>p.eventCursor),race:room.race.snapshot([...room.players.values()])})
        p.eventCursor=room.eventId
      }
    }
  }
  const physics=setInterval(advance,4),snapshotsTimer=setInterval(snapshots,50)
  physics.unref();snapshotsTimer.unref()
  function send(ws,data){
    if(ws?.readyState!==WebSocket.OPEN)return
    if(ws.bufferedAmount>262144){ws.terminate();return}
    ws.send(JSON.stringify(data))
  }
  function state(room,seat){
    return {type:'state',seat,code:room.code,now:now(),start:room.start,setup:room.setup,
      ...(room.world?{receivedSeq:room.players.get(seat)?.receivedSeq??-1}:{}),
      expires:room.opened+(room.start?lifetime:waiting),mine:room.players.get(seat)?.frame??null,
      players:[...room.players.values()].map(p=>({seat:p.seat,id:p.id,name:p.name,car:p.car,ready:p.ready,online:!!p.ws})),
      race:room.race?.snapshot([...room.players.values()])||null}
  }
  function broadcast(room){for(const p of room.players.values())send(p.ws,state(room,p.seat))}
  function raceUpdate(room,force=false){
    if(!room.race||!force&&now()-(room.lastRaceBroadcast||0)<250)return
    room.lastRaceBroadcast=now()
    const race=room.race.snapshot([...room.players.values()])
    for(const p of room.players.values())send(p.ws,{type:'race',race})
  }
  function resetWorld(room){
    if(room.world)for(const car of room.world.cars)car.event=()=>{}
    room.world=null;room.loop=null;room.raceTicks=0;room.events=[];room.eventId=0
  }
  function closeRoom(room){
    rooms.delete(room.code)
    resetWorld(room);room.race=null
    for(const p of room.players.values()){
      if(p.ws){send(p.ws,{type:'ended'});p.ws.close(1000);p.ws=null}
      p.pending=[];p.held={}
    }
    room.players.clear()
  }
  function sweep(){
    const time=now()
    for(const room of rooms.values()){
      const owner=room.players.get(0)
      if(time-room.opened>(room.start?lifetime:waiting)||!owner||!room.world&&time-owner.seen>grace){closeRoom(room);continue}
      let changed=false
      for(const p of room.players.values()){
        if(p.ws&&time-p.seen>30000){p.ws.terminate();p.ws=null;changed=true}
        if(room.world&&time-p.seen>grace){room.race.retire(p.seat,'Disconnected');changed=true}
        else if(p.seat&&time-p.seen>grace){room.race?.retire(p.seat,'Disconnected');room.players.delete(p.seat);changed=true}
      }
      if(changed)broadcast(room)
    }
  }
  const timer=setInterval(sweep,5000);timer.unref()
  server.on('upgrade',(req,socket,head)=>{
    if(req.url!=='/api/rooms'||req.headers.origin!==origin()||wss.clients.size>=100){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return
    }
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws))
  })
  wss.on('connection',ws=>{
    let room,player,windowAt=now(),messages=0
    const admission=setTimeout(()=>{if(!player)ws.terminate()},10000);admission.unref()
    ws.on('error',()=>{})
    ws.on('close',()=>{
      clearTimeout(admission)
      if(player?.ws===ws){player.ws=null;player.ready=room.start?player.ready:false;broadcast(room)}
    })
    ws.on('message',(raw,binary)=>{
      let msg
      try{
        if(binary)throw Error('request')
        msg=JSON.parse(raw.toString())
        if(!msg||typeof msg!=='object')throw Error('request')
        if(now()-windowAt>=1000){windowAt=now();messages=0}
        if(++messages>65){ws.close(1008);return}
        if(!player){
          if(!['create','join','resume'].includes(msg.op)||!code(msg.code)||!token(msg.key))throw Error('request')
          if(msg.name!==undefined&&(typeof msg.name!=='string'||msg.name.length>256))throw Error('request')
          sweep()
          room=rooms.get(msg.code)
          const key=hash(msg.key)
          if(msg.op==='create'){
            if(!token(msg.host)||hash(msg.host)!==hash(host))throw Error('closed')
            const s=msg.setup
            if(!s||!index(s.sector,6)||!index(s.weather,4)||!index(s.sky,3)||!index(s.car,3)||
              s.mode!==undefined&&!['drive','race'].includes(s.mode))throw Error('request')
            if(!room){
              if(rooms.size>=32)throw Error('busy')
              room={code:msg.code,opened:now(),start:0,setup:{sector:s.authority==='server'||s.mode==='race'?0:s.sector,weather:s.weather,sky:s.sky,motion:2,mode:s.authority==='server'?'race':s.mode||'drive',...(s.authority==='server'?{authority:'server'}:{})},players:new Map()}
              rooms.set(msg.code,room)
              room.players.set(0,{seat:0,id:randomBytes(8).toString('hex'),key,name:playerName(msg.name,0),car:s.car,ready:false,seen:now()})
            }else if(room.players.get(0)?.key!==key)throw Error('busy')
          }
          if(!room)throw Error('closed')
          player=[...room.players.values()].find(p=>p.key===key)
          if(!player){
            if(msg.op!=='join'||room.start)throw Error('closed')
            if(!index(msg.car,3))throw Error('request')
            if(room.players.size>=5)throw Error('full')
            let seat=1;while(room.players.has(seat))seat++
            player={seat,id:randomBytes(8).toString('hex'),key,name:playerName(msg.name,seat),car:msg.car,ready:false,seen:now()}
            room.players.set(seat,player)
          }
          if(msg.op==='resume'&&msg.seat!==player.seat){player=null;throw Error('closed')}
          const old=player.ws
          player.ws=ws;player.seen=now()
          if(old&&old!==ws){send(old,{type:'ended'});old.close(1000)}
          clearTimeout(admission)
          send(ws,{...state(room,player.seat),reply:msg.id})
          broadcast(room)
          return
        }
        if(player.ws!==ws||!rooms.has(room.code))throw Error('closed')
        player.seen=now()
        if(msg.op==='ping'){send(ws,{type:'pong',now:now(),echo:msg.time});return}
        if(msg.op==='ready'){
          if(room.start||typeof msg.ready!=='boolean')throw Error('request')
          player.ready=msg.ready;broadcast(room)
        }else if(msg.op==='start'){
          if(player.seat!==0)throw Error('closed')
          if(!room.start){
            if(room.players.size<2||[...room.players.values()].some(p=>!p.ready||!p.ws))throw Error('away')
            room.start=now()+4700
            if(room.setup.mode==='race')room.race=new RoomRace([...room.players.values()],room.start,{authoritative:room.setup.authority==='server'})
            if(room.setup.authority==='server')beginWorld(room)
            broadcast(room)
          }
        }else if(msg.op==='retire'){
          if(!room.race)throw Error('request')
          room.race.retire(player.seat);raceUpdate(room,true)
        }else if(msg.op==='rematch'){
          if(player.seat!==0||!room.race?.snapshot([...room.players.values()]).complete)throw Error('away')
          resetWorld(room);
          room.start=0;room.race=null;room.opened=now()
          for(const p of room.players.values()){p.ready=false;p.frame=null;p.stamp=0;p.pending=[];p.receivedSeq=-1;p.lastAckSeq=-1;p.appliedTick=null;p.eventCursor=0;p.held={};p.paused=false}
          broadcast(room)
        }else if(msg.op==='leave'){
          send(ws,{type:'ok',reply:msg.id})
          if(player.seat===0)closeRoom(room)
          else{room.race?.retire(player.seat,'Left the race');room.players.delete(player.seat);player.ws=null;ws.close(1000);broadcast(room)}
          return
        }else if(msg.op==='input'){
          if(!room.world||msg.paused!==undefined&&typeof msg.paused!=='boolean')throw Error('request')
          const input=validate(msg)
          if(!input||input.seq<=player.receivedSeq||player.pending.length>=256)throw Error('request')
          player.receivedSeq=input.seq;player.paused=!!msg.paused
          player.pending.push({input,at:now()})
          return
        }else if(msg.op==='frame'){
          if(room.setup.authority==='server')throw Error('request')
          if(!room.start||!Array.isArray(msg.peers)||msg.peers.length>4)throw Error('request')
          const frame=readFrame(msg.frame)
          if(!frame||frame.id!==player.car||Math.abs(now()-frame.stamp)>8000)throw Error('request')
          const targets=new Set()
          for(const item of msg.peers){
            const f=readFrame(item?.frame)
            if(!item||!index(item.seat,5)||item.seat===player.seat||targets.has(item.seat)||!f||
              f.id!==player.car||Math.abs(now()-f.stamp)>8000||
              (player.seat>item.seat&&f.hits.some(h=>h[0]>0)))throw Error('request')
            targets.add(item.seat)
          }
          if(frame.stamp<=(player.stamp||0))return
          player.frame=msg.frame;player.stamp=frame.stamp
          for(const item of msg.peers)send(room.players.get(item.seat)?.ws,{type:'frame',seat:player.seat,frame:item.frame})
          if(room.race){const changed=room.race.update(player.seat,frame,now());raceUpdate(room,changed)}
          return
        }else throw Error('request')
        send(ws,{type:'ok',reply:msg.id})
      }catch(e){
        send(ws,{type:'error',reply:msg?.id,error:['request','closed','busy','full','away'].includes(e.message)?e.message:'request'})
        if(!player)ws.close(1008)
      }
    })
  })
  return {rooms,sweep,advance,snapshots,get clients(){return [...wss.clients].filter(ws=>ws.readyState===WebSocket.OPEN).length},close(){clearInterval(physics);clearInterval(snapshotsTimer);clearInterval(timer);for(const room of rooms.values())closeRoom(room);for(const ws of wss.clients)ws.terminate();wss.close()}}
}
