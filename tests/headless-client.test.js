import test from 'node:test'
import assert from 'node:assert/strict'
import {HeadlessClient,snapshotFields} from '../src/headless-client.js'
import {makeHeadlessCar} from '../tools/headless-car.mjs'

test('adapter applies authoritative visual fields only to its own state and queues actions once',t=>{
  const solo=makeHeadlessCar(),state=makeHeadlessCar(),authority=makeHeadlessCar()
  const before=JSON.stringify(solo)
  class Socket {
    readyState=1
    bufferedAmount=0
    sent=[]
    send(data){this.sent.push(JSON.parse(data))}
    close(){}
  }
  const app={state,ready:true,menu:{page:null},input:{read:()=>({throttle:1,brake:0,turn:0,hand:0})},invalidate(){}}
  const prior=globalThis.document
  globalThis.document={hidden:false}
  const client=new HeadlessClient(app,undefined,Socket)
  t.after(()=>{client.close();globalThis.document=prior})
  authority.tick({throttle:1,brake:0,turn:.2,hand:0})
  const snapshot={type:'snapshot',seat:0,weather:3,...Object.fromEntries(snapshotFields.map(k=>[k,authority[k]])),
    peers:[{seat:1,...Object.fromEntries(snapshotFields.map(k=>[k,authority[k]]))}],tick:'not a method'}
  client.socket.onmessage({data:JSON.stringify(snapshot)})
  for(const key of snapshotFields)assert.equal(state[key],authority[key])
  assert.equal(state.weather,3)
  assert.equal(state.wetness,0)
  assert.equal(state.rain,0)
  assert.equal(state.cover,0)
  assert.equal(state.nearby[0].remote,true)
  assert.equal(state.nearby[0].seat,1)
  assert.equal(state.nearby[0].id,authority.carId)
  assert.equal(typeof state.tick,'function')
  assert.equal(JSON.stringify(solo),before)
  client.action('upshift');client.action('recover')
  client.send();client.send();client.send()
  assert.deepEqual(client.socket.sent.map(v=>[v.seq,v.gearShift,v.recover]),[[0,1,false],[1,0,true],[2,0,false]])
  assert.ok(client.socket.sent.every(v=>v.throttle===1))
})

test('remote peers retain identity and snapshots refresh dry visual climate',t=>{
  class Socket {close(){}}
  const state=makeHeadlessCar()
  const client=new HeadlessClient({state,invalidate(){}},undefined,Socket)
  t.after(()=>client.close())
  state.wetness=1;state.rain=1;state.cover=1
  const snapshot={type:'snapshot',weather:3,seat:0,mine:{d:500},peers:[{seat:1,carId:0,d:510,l:1.68,vel:12}]}
  const receive=()=>client.socket.onmessage({data:JSON.stringify(snapshot)})
  receive()
  const peer=state.nearby[0]
  assert.equal(peer.remote,true)
  assert.deepEqual(peer.design,[0,0,0]) // poseTraffic requires a design for remote bodies.
  assert.equal(peer.id,0);assert.equal(peer.speed,12)
  assert.equal(state.traffic[0],peer)
  assert.deepEqual([state.weather,state.wetness,state.rain,state.cover],[3,0,0,0])
  snapshot.peers[0].d=520
  receive()
  assert.equal(state.nearby[0],peer)
  assert.equal(peer.d,520)
})

test('full snapshots preserve peers, smooth only corrections, and seed events',async t=>{
  const {serializeCarState}=await import('../src/headless-state.js')
  class Socket {close(){}}
  const events=[],state=makeHeadlessCar({event:type=>events.push(type)})
  const client=new HeadlessClient({state,invalidate(){}},undefined,Socket)
  t.after(()=>client.close())
  clearInterval(client.physics);clearInterval(client.timer)
  const authority=makeHeadlessCar()
  authority.d=100;authority.yaw=Math.PI-.01
  const snapshot={type:'snapshot',tick:0,seat:0,lastAckSeq:-1,latestEventId:5,
    mine:serializeCarState(authority),events:[{eventId:5,seat:0,type:'impact'}],
    peers:[{seat:1,carId:0,d:110,l:1,vel:12}]}
  const receive=()=>client.socket.onmessage({data:JSON.stringify(snapshot)})
  receive()
  assert.deepEqual(events,[])
  const peer=state.nearby[0],ride=state.ride,wheel=state.ride.wheels[0]
  client.prediction.car.d+=1
  client.present()
  assert.equal(state.d,101) // ordinary movement has no smoothing lag
  assert.equal(state.nearby[0],peer)
  assert.equal(state.ride,ride);assert.equal(state.ride.wheels[0],wheel)
  client.prediction.step({throttle:0,brake:0,turn:0,hand:0})
  client.prediction.car.yaw=Math.PI-.01
  snapshot.tick=1;snapshot.mine=serializeCarState(client.prediction.car)
  snapshot.mine.d-=.4;snapshot.mine.yaw=-Math.PI+.01
  snapshot.events=[{eventId:6,seat:0,type:'recover'}];snapshot.latestEventId=6
  receive()
  assert.ok(Math.abs(client.offset.d-.4)<.01)
  assert.ok(Math.abs(client.offset.yaw+.02)<.001)
  assert.deepEqual(events,['recover'])
  const offset=client.offset.d
  client.decayOffset(client.presentedAt+75)
  assert.ok(Math.abs(client.offset.d-offset/Math.E)<1e-9)
  receive()
  assert.deepEqual(events,['recover'])
})

test('multiple sends retain discrete prediction actions until stepping',t=>{
  class Socket {readyState=1;bufferedAmount=0;send(){}close(){}}
  const previous=globalThis.document;globalThis.document={hidden:false}
  const client=new HeadlessClient({state:makeHeadlessCar(),ready:true,menu:{},input:{read:()=>({throttle:1,brake:0,turn:0,hand:0})},invalidate(){}},undefined,Socket)
  t.after(()=>{client.close();globalThis.document=previous})
  clearInterval(client.physics);clearInterval(client.timer)
  client.action('upshift');client.send()
  client.action('recover');client.send();client.send()
  const applied=[]
  client.prediction.step=(input,seq)=>applied.push({input,seq})
  client.predictStep();client.predictStep();client.predictStep()
  assert.equal(applied[0].input.gearShift,1)
  assert.equal(applied[1].input.recover,true)
  assert.equal(applied[2].input.recover,undefined)
  assert.deepEqual(applied.slice(0,2).map(a=>a.seq),[0,1])
})

test('authoritative tint reaches local meshes and stable peers; rejected connection explains why',async t=>{
  const {serializeCarState}=await import('../src/headless-state.js')
  class Socket {close(){}}
  const paints=[],reflections=[],toasts=[]
  const state=makeHeadlessCar()
  const client=new HeadlessClient({state,invalidate(){},
    game:{car:{setPaint:v=>paints.push(v)},reflector:{setPaint:v=>reflections.push(v)}},
    hud:{toast:message=>toasts.push(message)}},undefined,Socket)
  t.after(()=>client.close())
  clearInterval(client.physics);clearInterval(client.timer)
  const authority=makeHeadlessCar();authority.tint=1;authority.seat=1
  client.socket.onmessage({data:JSON.stringify({type:'snapshot',tick:0,seat:1,
    mine:serializeCarState(authority),peers:[{seat:0,tint:0,carId:0,d:10,l:0,vel:0}]})})
  const peer=state.nearby[0]
  client.present()
  assert.equal(state.tint,1);assert.equal(paints.at(-1),1);assert.equal(reflections.at(-1),1)
  assert.deepEqual(paints,[1]);assert.deepEqual(reflections,[1])
  assert.equal(peer.tint,0);assert.equal(state.nearby[0],peer)
  client.localActions.push({seq:1,input:{recover:true}})
  client.socket.onclose({code:1008,reason:'Room full'})
  assert.match(toasts[0],/Room full.*1008/)
  assert.equal(client.localActions.length,0)
})

test('room countdown freezes prediction and sends paused neutral controls until start',t=>{
  class Socket {readyState=1;bufferedAmount=0;sent=[];send(data){this.sent.push(JSON.parse(data))}close(){}}
  const previous=globalThis.document;globalThis.document={hidden:false}
  const app={state:makeHeadlessCar(),ready:true,menu:{page:null},input:{read:()=>({throttle:1,brake:0,turn:0,hand:0})},invalidate(){}}
  const client=new HeadlessClient(app,undefined,Socket)
  t.after(()=>{client.close();globalThis.document=previous})
  clearInterval(client.physics);clearInterval(client.timer)
  client.roomLink={clock:100,start:4700}
  const before=client.prediction.car.d
  client.control.throttle=1
  for(let i=0;i<120;i++)client.predictStep()
  assert.equal(client.prediction.tick,0);assert.equal(client.prediction.car.d,before)
  client.send()
  assert.equal(client.socket.sent.at(-1).paused,true);assert.equal(client.socket.sent.at(-1).throttle,0)
  client.roomLink.clock=4700;client.send();client.predictStep()
  assert.equal(client.prediction.tick,1);assert.equal(client.socket.sent.at(-1).paused,false)
  assert.equal(client.socket.sent.at(-1).throttle,1)
  app.menu.page='roomStandings';client.action('upshift');client.send()
  assert.equal(client.socket.sent.at(-1).paused,true);assert.equal(client.socket.sent.at(-1).gearShift,0)
  app.menu.page=null;document.hidden=true;client.send()
  assert.equal(client.socket.sent.at(-1).paused,true)
})
