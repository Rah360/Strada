import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import {createHeadlessServer} from '../tools/headless-server.mjs'

async function setup(t,timeout=250){
  let ms=0
  const server=createHeadlessServer({port:0,now:()=>ms,inputTimeoutMs:timeout,autoStart:false})
  await server.ready
  t.after(()=>server.close())
  const socket=new WebSocket(`ws://127.0.0.1:${server.wss.address().port}`)
  await once(socket,'open')
  const peer=[...server.wss.clients][0]
  const send=async value=>{
    const delivered=once(peer,'message')
    socket.send(typeof value==='string'?value:JSON.stringify(value))
    await delivered
  }
  const step=(count=1)=>{for(let i=0;i<count;i++){ms+=1000/120;server.advance()}}
  const input=(seq,extra={})=>({op:'input',seq,throttle:1,brake:0,turn:0,hand:0,...extra})
  return {server,socket,send,step,input}
}

test('network inputs drive the car and snapshots acknowledge simulated ticks',async t=>{
  const {server,socket,send,step,input}=await setup(t,5000)
  await send(input(1))
  assert.equal(server.snapshot().lastAckSeq,-1)
  const distance=server.car.d
  step(240)
  const snap=server.snapshot()
  assert.equal(snap.tick,240);assert.equal(snap.lastAckSeq,1);assert.equal(snap.appliedTick,1)
  assert.ok(snap.d>distance+20)
  const received=once(socket,'message');server.broadcast()
  assert.deepEqual(JSON.parse((await received)[0]),snap)
})

test('validation, clamping, duplicate and stale sequence handling',async t=>{
  const {server,send,step,input}=await setup(t)
  const controls=[]
  const tick=server.world.tick.bind(server.world)
  server.world.tick=(inputs,dt)=>{controls.push({...inputs[0]});tick(inputs,dt)}
  for(const bad of ['{','null',input(1,{throttle:'1'}),input(1,{gearShift:2}),input(1,{seq:1.5})])await send(bad)
  step();assert.equal(server.snapshot().lastAckSeq,-1)
  await send(input(2,{throttle:99,brake:-3,turn:-99,hand:8}));step()
  assert.deepEqual(controls.at(-1),{throttle:1,brake:0,turn:-1,hand:1})
  await send(input(2));await send(input(1));step()
  assert.equal(server.snapshot().lastAckSeq,2);assert.equal(server.snapshot().appliedTick,2)
  assert.equal(controls.at(-1).turn,-1)
})

test('timeout neutralizes every continuous control',async t=>{
  const {server,send,step,input}=await setup(t,50)
  const controls=[]
  const tick=server.world.tick.bind(server.world)
  server.world.tick=(inputs,dt)=>{controls.push({...inputs[0]});tick(inputs,dt)}
  await send(input(1,{gearShift:0,brake:0.3,turn:0.2,hand:0.1}))
  step(12)
  assert.deepEqual(controls[3],{throttle:1,brake:0.3,turn:0.2,hand:0.1})
  assert.deepEqual(controls.at(-1),{throttle:0,brake:0,turn:0,hand:0})
  assert.equal(server.snapshot().lastAckSeq,1)
})

test('discrete actions change real car state exactly once',async t=>{
  const {server,send,step,input}=await setup(t,5000)
  const car=server.car
  let recoveries=0,shifts=0
  car.event=type=>{if(type==='recover')recoveries++}
  const paddle=car.paddle.bind(car)
  car.paddle=dir=>{shifts++;return paddle(dir)}
  car.l=-5;car.vel=25
  await send(input(1,{throttle:0,recover:true}))
  step()
  assert.ok(Math.abs(car.l+1.68)<0.1)
  assert.ok(car.vel<=9)
  const gear=car.gear
  await send(input(2,{throttle:0,gearShift:1}))
  step(120)
  assert.equal(car.manual,true)
  assert.equal(car.gear,gear+1)
  assert.equal(recoveries,1)
  assert.equal(shifts,1)
  assert.equal(server.snapshot().lastAckSeq,2)
  assert.equal(server.snapshot().appliedTick,2)
})

test('a replacement controller can restart sequence numbering',async t=>{
  const {server,socket,send,step,input}=await setup(t)
  await send(input(100));step()
  const disconnected=once([...server.wss.clients][0],'close')
  socket.close();await disconnected
  assert.equal(server.snapshot().lastAckSeq,-1)
  const replacement=new WebSocket(`ws://127.0.0.1:${server.wss.address().port}`)
  await once(replacement,'open')
  const delivered=once([...server.wss.clients][0],'message')
  replacement.send(JSON.stringify(input(0)))
  await delivered
  assert.equal(server.snapshot().lastAckSeq,-1)
  step()
  assert.equal(server.snapshot().lastAckSeq,0)
  assert.equal(server.snapshot().appliedTick,2)
})

test('two seats have independent streams, peers, capacity and disconnect',async t=>{
  const {server,socket,send,step,input}=await setup(t,5000)
  const url=socket.url
  const second=new WebSocket(url);await once(second,'open')
  const third=new WebSocket(url)
  const rejected=once(third,'close')
  await once(third,'open')
  assert.equal((await rejected)[0],1008)
  await send(input(7))
  const delivered=once(server.seats[1].controller,'message')
  second.send(JSON.stringify(input(2,{throttle:0})));await delivered
  step(120)
  assert.equal(server.snapshot(0).seat,0);assert.equal(server.snapshot(1).seat,1)
  assert.equal(server.snapshot(0).lastAckSeq,7);assert.equal(server.snapshot(1).lastAckSeq,2)
  assert.ok(server.world.cars[0].d>server.world.cars[1].d+1)
  assert.deepEqual(server.snapshot(0).peers[0].d,server.snapshot(1).mine.d)
  const disconnected=once(server.seats[1].controller,'close')
  second.close();await disconnected
  const before=server.car.d
  step(60)
  assert.ok(server.car.d>before)
  assert.equal(server.snapshot(0).lastAckSeq,7)
  assert.equal(server.snapshot(1).lastAckSeq,-1)
})

test('events are seat-filtered, incremental and exclude pre-connection history; paints agree',async t=>{
  const {server,socket}=await setup(t)
  server.world.cars[1].event('recover',{penalty:0})
  const second=new WebSocket(socket.url);await once(second,'open')
  assert.deepEqual(server.snapshot(1).events,[])
  for(let i=0;i<2;i++){
    const own=server.snapshot(i),other=server.snapshot(1-i)
    assert.equal(own.mine.tint,i)
    assert.equal(other.peers[0].tint,own.mine.tint)
  }
  server.car.event('impact',{force:.3})
  server.world.cars[1].event('shift',2)
  assert.deepEqual(server.snapshot(0).events.map(e=>e.type),['impact'])
  assert.deepEqual(server.snapshot(1).events.map(e=>e.type),['shift'])
  const firstMessage=once(socket,'message'),secondMessage=once(second,'message')
  server.broadcast()
  const a=JSON.parse((await firstMessage)[0]),b=JSON.parse((await secondMessage)[0])
  assert.ok(a.events.every(e=>e.seat===0))
  assert.ok(b.events.every(e=>e.seat===1))
  assert.deepEqual(server.snapshot(0).events,[])
  assert.deepEqual(server.snapshot(1).events,[])
  // Unsent history remains bounded during a stalled connection.
  for(let i=0;i<300;i++)server.car.event('recover',{penalty:0})
  assert.equal(server.snapshot(0).events.length,256)
})
