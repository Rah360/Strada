import test from 'node:test'
import assert from 'node:assert/strict'
import {WebSocket} from 'ws'
import {previewDrive,randomKey} from '../tools/drive-preview.mjs'
import {newRoom} from '../src/private-link.js'
import {Drive} from '../src/drive.js'
import {RoadGroup} from '../src/road-group.js'

const prefs={paints:[1,2,3],designs:[[0,0,0],[0,0,0],[0,0,0]]}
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
const setup={sector:1,sky:0,weather:0,car:0}
test('An explicit preview host pass survives a server restart without retaining rooms',async t=>{
  const hostKey=randomKey()
  const first=await previewDrive({hostKey})
  assert.equal(first.host,hostKey);first.close()
  const second=await previewDrive({hostKey});t.after(()=>second.close())
  assert.equal(second.host,hostKey);assert.equal(second.groups.rooms.size,0)
  await assert.rejects(previewDrive({hostKey:'invalid'}))
})
test('Server broadcasts canonical names and preserves identity on resume and race results',async t=>{
  const r=await previewDrive();t.after(()=>r.close())
  const host=await socket(t,r.origin),guest=await socket(t,r.origin),code=newRoom(),key=randomKey(),guestKey=randomKey()
  const created=await host.call('create',{code,key,host:r.host,name:'  José  ',setup:{...setup,mode:'race'}})
  assert.equal(created.players[0].name,'José')
  const joined=await guest.call('join',{code,key:guestKey,car:0,name:'<b>Alex</b>\u202e'})
  assert.equal(joined.players[1].name,'<b>Alex</b>')
  guest.ws.terminate()
  await host.next(m=>m.type==='state'&&m.players.some(p=>p.seat===1&&!p.online))
  const restored=await socket(t,r.origin)
  const resumed=await restored.call('resume',{code,key:guestKey,seat:1,name:'Changed'})
  assert.equal(resumed.players[1].name,'<b>Alex</b>')
  await host.call('ready',{ready:true});await restored.call('ready',{ready:true});await host.call('start')
  const race=await host.next(m=>m.type==='state'&&m.start>0)
  assert.equal(race.race.rows.find(p=>p.seat===1).name,'<b>Alex</b>')
  await restored.call('leave')
  const departed=await host.next(m=>m.type==='state'&&m.race?.rows.some(p=>p.status==='dnf'))
  assert.equal(departed.race.rows.find(p=>p.seat===1).name,'<b>Alex</b>')
})
async function room(t){
  const server=await previewDrive();t.after(()=>server.close())
  const code=newRoom(),players=[]
  for(let seat=0;seat<5;seat++){
    const client=await socket(t,server.origin),key=randomKey()
    const response=await client.call(seat?'join':'create',{code,key,car:0,...(!seat?{host:server.host,setup}:{})})
    assert.equal(response.seat,seat)
    players.push({...client,key,seat})
  }
  return {...server,code,players}
}
test('Five seats, ready gate, isolated relay, guest leave, resume and host shutdown',async t=>{
  const r=await room(t),[host,...guests]=r.players
  assert.equal((await host.call('start')).error,'away')
  const extra=await socket(t,r.origin)
  assert.equal((await extra.call('join',{code:r.code,key:randomKey(),car:0})).error,'full')
  for(const p of r.players)assert.equal((await p.call('ready',{ready:true})).type,'ok')
  assert.equal((await guests[0].call('start')).error,'closed')
  assert.equal((await host.call('start')).type,'ok')
  const started=await host.next(m=>m.type==='state'&&m.start>0)
  assert.equal(started.players.length,5)
  const s=new Drive();s.pair=new RoadGroup(0,started.players);s.reset(4000,'pair')
  host.send({op:'frame',...s.pair.frame(s,prefs,Date.now(),false)})
  for(const g of guests){const m=await g.next(m=>m.type==='frame');assert.equal(m.seat,0);assert.equal(JSON.parse(m.frame)[7],4000)}
  guests[0].ws.terminate()
  await host.next(m=>m.type==='state'&&m.players.some(p=>p.seat===1&&!p.online))
  const resumed=await socket(t,r.origin)
  const response=await resumed.call('resume',{code:r.code,key:guests[0].key,seat:1})
  assert.equal(response.seat,1);assert.equal(response.start,started.start)
  assert.equal(response.players.length,5)
  assert.equal((await guests[1].call('leave')).type,'ok')
  await host.next(m=>m.type==='state'&&m.players.length===4)
  const late=await socket(t,r.origin)
  assert.equal((await late.call('join',{code:r.code,key:randomKey(),car:0})).error,'closed')
  assert.equal((await host.call('leave')).type,'ok')
  await resumed.next(m=>m.type==='ended')
  assert.equal(r.groups.rooms.size,0)
})
test('Rooms stay separate and expired seats release without ending other rooms',async t=>{
  let time=Date.now()
  const r=await previewDrive({now:()=>time});t.after(()=>r.close())
  const first=await socket(t,r.origin),second=await socket(t,r.origin)
  const a=newRoom(),b=newRoom()
  await first.call('create',{code:a,key:randomKey(),host:r.host,setup})
  await second.call('create',{code:b,key:randomKey(),host:r.host,setup})
  const guest=await socket(t,r.origin),key=randomKey()
  await guest.call('join',{code:a,key,car:2})
  assert.equal(r.groups.rooms.get(a).players.size,2)
  assert.equal(r.groups.rooms.get(b).players.size,1)
  time+=121000
  for(const c of [first,second]){c.send({op:'ping',time:0});await c.next(m=>m.type==='pong')}
  r.groups.sweep()
  assert.equal(r.groups.rooms.size,2)
  assert.equal(r.groups.rooms.get(a).players.size,1)
  assert.equal(r.groups.rooms.get(b).players.size,1)
  time+=121000;r.groups.sweep()
  assert.equal(r.groups.rooms.size,0)
})

test('Room admission checks host access, browser origin, seat identity and frame shape',async t=>{
  const r=await room(t)
  await new Promise(resolve=>{
    const ws=new WebSocket(r.origin.replace('http','ws')+'/api/rooms',{origin:'https://other.example'})
    ws.on('unexpected-response',(_,res)=>{assert.equal(res.statusCode,403);res.resume();ws.terminate();resolve()})
    ws.on('error',()=>{})
  })
  const badHost=await socket(t,r.origin)
  assert.equal((await badHost.call('create',{code:newRoom(),key:randomKey(),host:randomKey(),setup})).error,'closed')
  const wrongSeat=await socket(t,r.origin)
  assert.equal((await wrongSeat.call('resume',{code:r.code,key:r.players[1].key,seat:0})).error,'closed')
  for(const p of r.players)await p.call('ready',{ready:true})
  await r.players[0].call('start')
  assert.equal((await r.players[1].call('frame',{frame:'garbage',peers:[]})).error,'request')
  assert.equal(r.groups.rooms.get(r.code).players.size,5)
})

test('Race results survive reconnect and departure, and a rematch resets readiness',async t=>{
  let time=1800000000000
  const server=await previewDrive({now:()=>time});t.after(()=>server.close())
  const host=await socket(t,server.origin),guest=await socket(t,server.origin)
  const code=newRoom(),key=randomKey(),guestKey=randomKey()
  const created=await host.call('create',{code,key,host:server.host,setup:{...setup,mode:'race'}})
  assert.equal(created.setup.sector,0)
  await guest.call('join',{code,key:guestKey,car:0})
  await host.call('ready',{ready:true});await guest.call('ready',{ready:true})
  await host.call('start')
  const started=await host.next(m=>m.type==='state'&&m.start>0)
  assert.equal(started.race.rows.length,2)
  const state=new Drive();state.pair=new RoadGroup(0,started.players);state.reset(24,'pair')
  for(let i=1;i<=24;i++){
    time=started.start+i*10000;state.d=i*1000
    host.send({op:'frame',...state.pair.frame(state,prefs,time,false)})
    await host.next(m=>m.type==='race'&&m.race.rows.find(r=>r.seat===0).d===state.d)
    guest.send({op:'ping',time:0});await guest.next(m=>m.type==='pong')
  }
  assert.equal(server.groups.rooms.get(code).race.entries.get(0).finishTime,240)
  guest.ws.terminate()
  await host.next(m=>m.type==='state'&&m.players.some(p=>p.seat===1&&!p.online))
  const resumed=await socket(t,server.origin)
  const response=await resumed.call('resume',{code,key:guestKey,seat:1})
  assert.equal(response.race.rows[0].finishTime,240)
  assert.equal((await host.call('rematch')).error,'away')
  assert.equal((await resumed.call('retire')).type,'ok')
  const complete=await host.next(m=>m.type==='race'&&m.race.complete)
  assert.equal(complete.race.rows[1].status,'dnf')
  assert.equal((await resumed.call('rematch')).error,'away')
  assert.equal((await host.call('rematch')).type,'ok')
  const lobby=await host.next(m=>m.type==='state'&&!m.start&&m.race===null&&m.players.length===2&&m.players.every(p=>!p.ready))
  assert.equal(lobby.mine,null)
  assert.equal((await host.call('start')).error,'away')
  await host.call('ready',{ready:true});await resumed.call('ready',{ready:true});await host.call('start')
  const restart=await host.next(m=>m.type==='state'&&m.start>started.start)
  assert.ok(restart.race.rows.every(r=>r.status==='racing'&&r.checkpoint===0&&r.finishTime===null))
})
