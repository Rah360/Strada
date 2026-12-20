import test from 'node:test'
import assert from 'node:assert/strict'
import {WebSocket} from 'ws'
import {previewDrive,randomKey} from '../tools/drive-preview.mjs'
import {newRoom} from '../src/private-link.js'
async function socket(t,origin){
  const ws=new WebSocket(origin.replace('http','ws')+'/api/rooms',{origin})
  t.after(()=>ws.terminate())
  const inbox=[],waiters=[]
  ws.on('message',raw=>{
    const m=JSON.parse(raw),i=waiters.findIndex(w=>w.match(m))
    if(i>=0){const [w]=waiters.splice(i,1);clearTimeout(w.timer);w.resolve(m)}else inbox.push(m)
  })
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject)})
  function next(match){
    const i=inbox.findIndex(match)
    if(i>=0)return Promise.resolve(inbox.splice(i,1)[0])
    return new Promise((resolve,reject)=>{
      const w={match,resolve,timer:setTimeout(()=>{waiters.splice(waiters.indexOf(w),1);reject(Error('Missing message'))},3000)}
      waiters.push(w)
    })
  }
  let serial=0
  return {ws,next,send(data){ws.send(JSON.stringify(data))},async call(op,data={}){
    const id=++serial,result=next(m=>m.reply===id)
    ws.send(JSON.stringify({op,id,...data}));return result
  }}
}

test('Authoritative countdown, input authority, finish, disconnect and rematch',async t=>{
  let time=1800000000000
  const r=await previewDrive({now:()=>time});t.after(()=>r.close())
  const host=await socket(t,r.origin),guest=await socket(t,r.origin),code=newRoom()
  await host.call('create',{code,key:randomKey(),host:r.host,setup:{sector:0,weather:3,sky:0,car:1,mode:'race',authority:'server'}})
  await guest.call('join',{code,key:randomKey(),car:2})
  await host.call('ready',{ready:true});await guest.call('ready',{ready:true});await host.call('start')
  const room=r.groups.rooms.get(code),car=room.world.cars[0]
  assert.equal(car.carId,1);assert.equal(room.world.cars[1].carId,2)
  assert.equal((await host.call('frame',{frame:{d:24000},peers:[]})).error,'request')
  let seq=0
  async function input(){host.send({op:'input',seq:seq++,targetTick:0,throttle:1,brake:0,turn:0,hand:0,d:24000});host.send({op:'ping'});await host.next(m=>m.type==='pong')}
  await input();time+=50;r.groups.advance();assert.equal(car.d,24)
  time=room.start
  for(let i=0;i<40;i++){await input();time+=50;r.groups.advance()}
  assert.ok(car.d>24&&car.d<100)
  assert.ok(room.raceTicks>0)
  // Place server-owned cars just before each gate, then cross using physics.
  for(let seat=0;seat<2;seat++)for(let gate=4000;gate<=24000;gate+=4000){
    const c=room.world.cars[seat]
    c.d=gate-.01;c.vel=30;c.yaw=0;c.l=0
    time+=50;r.groups.advance()
  }
  assert.equal(room.race.snapshot([]).rows[0].seat,0)
  assert.ok(room.race.snapshot([]).complete)
  await host.call('rematch')
  assert.equal(room.world,null);assert.equal(room.loop,null);assert.equal(room.raceTicks,0);assert.equal(room.race,null)
  assert.ok([...room.players.values()].every(p=>!p.ready))
  await host.call('ready',{ready:true});await guest.call('ready',{ready:true});await host.call('start')
  time=room.start+50;r.groups.advance()
  guest.ws.terminate();await host.next(m=>m.type==='state'&&m.start&&m.players.some(p=>p.seat===1&&!p.online))
  const ticks=room.raceTicks
  time+=50;r.groups.advance()
  assert.ok(room.raceTicks>ticks);assert.equal(room.world.cars[1].throttle,0)
  time+=120001;host.send({op:'ping'});await host.next(m=>m.type==='pong');r.groups.sweep()
  assert.equal(room.race.entries.get(1).status,'dnf')
})

test('resume reports the input sequence and authoritative peers carry driver names',async t=>{
  const r=await previewDrive();t.after(()=>r.close())
  const host=await socket(t,r.origin),guest=await socket(t,r.origin),code=newRoom(),key=randomKey()
  const created=await host.call('create',{code,key,host:r.host,name:'Host',setup:{sector:4,weather:3,sky:0,car:0,authority:'server'}})
  assert.equal(created.setup.sector,0);assert.equal(created.setup.mode,'race')
  await guest.call('join',{code,key:randomKey(),car:1,name:'Guest'})
  await host.call('ready',{ready:true});await guest.call('ready',{ready:true});await host.call('start')
  host.send({op:'input',seq:1200,throttle:1,brake:0,turn:0,hand:0})
  host.send({op:'ping'});await host.next(m=>m.type==='pong')
  host.ws.terminate()
  await guest.next(m=>m.type==='state'&&m.players.some(p=>p.seat===0&&!p.online))
  const resumed=await socket(t,r.origin)
  const row=await resumed.call('resume',{code,key,seat:0})
  assert.equal(row.receivedSeq,1200)
  resumed.send({op:'input',seq:row.receivedSeq+1,throttle:1,brake:0,turn:0,hand:0})
  resumed.send({op:'ping'});await resumed.next(m=>m.type==='pong')
  assert.equal(r.groups.rooms.get(code).players.get(0).receivedSeq,1201)
  r.groups.snapshots()
  const snapshot=await resumed.next(m=>m.type==='snapshot'&&m.receivedSeq===1201)
  assert.equal(snapshot.peers[0].driverName,'Guest')
})

import {startServer} from '../server/start.js'
async function populate(t,r,count=5){
  const code=newRoom(),players=[]
  for(let seat=0;seat<count;seat++){
    const p=await socket(t,r.origin)
    const response=await p.call(seat?'join':'create',{code,key:randomKey(),car:seat%3,name:'Driver '+seat,
      ...(!seat?{host:r.host,setup:{sector:3,weather:3,sky:0,car:0,authority:'server'}}:{})})
    assert.equal(response.seat,seat);players.push(p)
  }
  return {code,players,room:r.groups.rooms.get(code)}
}
async function start(players){
  for(const p of players)await p.call('ready',{ready:true})
  assert.equal((await players[0].call('start')).type,'ok')
}

test('five authoritative drivers, full admission, independent controls, results and rematch',async t=>{
  let time=1800000000000
  const r=await startServer({port:0,now:()=>time});t.after(()=>r.close())
  const {code,players,room}=await populate(t,r)
  const extra=await socket(t,r.origin)
  assert.equal((await extra.call('join',{code,key:randomKey(),car:0})).error,'full')
  await start(players)
  assert.equal(room.world.cars.length,5)
  assert.deepEqual(room.world.cars.map(c=>[c.seat,c.tint,c.carId]),[[0,0,0],[1,1,1],[2,2,2],[3,3,0],[4,4,1]])
  const grid=room.world.cars.map(c=>c.d)
  async function inputs(seq){
    for(let i=0;i<5;i++){
      players[i].send({op:'input',seq,throttle:(i+1)/5,brake:0,turn:0,hand:0})
      players[i].send({op:'ping'});await players[i].next(m=>m.type==='pong')
    }
  }
  await inputs(0);time+=50;r.groups.advance()
  assert.deepEqual(room.world.cars.map(c=>c.d),grid)
  time=room.start
  for(let seq=1;seq<=20;seq++){await inputs(seq);time+=50;r.groups.advance()}
  assert.ok(room.world.cars.every((c,i)=>c.d>grid[i]))
  assert.deepEqual([...room.players.values()].map(p=>p.held.throttle),[.2,.4,.6,.8,1])
  const order=[4,2,0,3,1]
  for(const seat of order)for(let gate=4000;gate<=24000;gate+=4000){
    const c=room.world.cars.find(c=>c.seat===seat)
    c.d=gate-.01;c.vel=30;c.yaw=0;c.l=0
    time+=50;r.groups.advance()
  }
  assert.deepEqual(room.race.snapshot([]).rows.map(row=>row.seat),order)
  assert.equal(room.race.snapshot([]).complete,true)
  await players[0].call('rematch')
  assert.equal(room.world,null);assert.equal(room.loop,null);assert.equal(room.race,null)
  assert.deepEqual(room.events,[]);assert.equal(room.raceTicks,0)
  assert.ok([...room.players.values()].every(p=>!p.ready&&p.pending.length===0))
})

test('sparse three-seat worlds, room isolation, health and complete teardown',async t=>{
  let time=1800000000000
  const r=await startServer({port:0,now:()=>time});t.after(()=>r.close())
  const health=async()=>{
    const response=await fetch(r.origin+'/api/health')
    assert.equal(response.status,200);return response.json()
  }
  assert.deepEqual(await health(),{ok:true,rooms:0,clients:0,uptimeSeconds:0})
  const a=await populate(t,r,4),b=await populate(t,r,3)
  await a.players[1].call('leave')
  await start([a.players[0],a.players[2],a.players[3]]);await start(b.players)
  assert.deepEqual(a.room.world.cars.map(c=>c.seat),[0,2,3])
  assert.equal(b.room.world.cars.length,3)
  const status=await health();assert.equal(status.rooms,2);assert.equal(status.clients,6)
  assert.ok(status.uptimeSeconds>=0)
  a.players[2].send({op:'input',seq:0,throttle:1,brake:0,turn:0,hand:0})
  a.players[2].send({op:'ping'});await a.players[2].next(m=>m.type==='pong')
  assert.equal(b.room.players.get(2).receivedSeq,-1)
  r.groups.snapshots()
  const snapshot=await a.players[3].next(m=>m.type==='snapshot')
  assert.equal(snapshot.mine.seat,3)
  assert.deepEqual(snapshot.peers.map(c=>c.seat),[0,2])
  const oldWorld=a.room.world
  await a.players[0].call('leave')
  await a.players[2].next(m=>m.type==='ended')
  assert.equal(r.groups.rooms.size,1);assert.equal(a.room.world,null);assert.equal(a.room.race,null)
  assert.equal(a.room.players.size,0);assert.deepEqual(a.room.events,[])
  oldWorld.cars[0].event('impact',{})
  assert.deepEqual(a.room.events,[])
  const tick=b.room.loop.tick
  time=b.room.start+50;r.groups.advance()
  assert.ok(b.room.loop.tick>tick)
  time+=7200001;r.groups.sweep();r.groups.advance();r.groups.snapshots()
  assert.equal(r.groups.rooms.size,0);assert.equal(b.room.world,null);assert.equal(b.room.players.size,0)
  assert.deepEqual(b.room.events,[])
  const final=await health();assert.equal(final.rooms,0);assert.equal(final.clients,0)
})
