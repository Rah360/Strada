import test from 'node:test'
import assert from 'node:assert/strict'
import {WebSocket as Socket} from 'ws'
import {previewDrive} from '../tools/drive-preview.mjs'
import {RoomLink} from '../src/room-link.js'
import {RoadGroup} from '../src/road-group.js'
import {Drive} from '../src/drive.js'

const prefs={paints:[0,1,2],designs:[[0,0,0],[0,0,0],[0,0,0]]}
const wait=async check=>{
  const deadline=Date.now()+5000
  while(!check()){if(Date.now()>deadline)throw Error('Timed out');await new Promise(r=>setTimeout(r,20))}
}
test('Browser transport joins five drivers, resumes a dropped socket and restores a reloaded seat',async t=>{
  const server=await previewDrive();t.after(()=>server.close())
  const oldSocket=globalThis.WebSocket,oldLocation=globalThis.location
  globalThis.location={href:server.origin}
  globalThis.WebSocket=class extends Socket{constructor(url){super(url,{origin:server.origin})}}
  t.after(()=>{globalThis.WebSocket=oldSocket;globalThis.location=oldLocation})
  const drivers=[]
  function driver(identity){
    const state=new Drive()
    const link=new RoomLink(identity,{
      start:row=>{state.pair=new RoadGroup(row.seat,row.players);state.reset(4000+row.seat*12,'pair')},
      roster:players=>state.pair?.roster(players),
      frame:clock=>state.pair?.frame(state,prefs,clock,false),
      receive:(data,clock)=>state.pair?.receive(data,clock)
    })
    t.after(()=>link.stop());return {state,link}
  }
  const host=driver();drivers.push(host)
  await host.link.begin('create',{host:server.host,setup:{sector:1,weather:0,sky:0,car:0}})
  for(let i=1;i<5;i++){
    const guest=driver({code:host.link.code});drivers.push(guest)
    await guest.link.begin('join',{car:0})
  }
  await wait(()=>drivers.every(d=>d.link.players.length===5))
  for(const d of drivers)await d.link.ready(true)
  await host.link.admit()
  await wait(()=>drivers.every(d=>d.state.pair?.peers.every(p=>p.active)))
  const broken=drivers[3],seat=broken.link.seat
  broken.link.ws.terminate()
  await wait(()=>broken.link.failures>0)
  await wait(()=>broken.link.failures===0&&broken.link.ws.readyState===1)
  assert.equal(broken.link.seat,seat)
  assert.equal(host.link.players.length,5)
  const identity=drivers[2].link.identity
  drivers[2].link.stop()
  const reloaded=driver(identity)
  await reloaded.link.begin('resume')
  assert.equal(reloaded.link.seat,2)
  assert.ok(reloaded.link.start)
  await wait(()=>reloaded.state.pair.peers.every(p=>p.active))
  await drivers[4].link.leave()
  await wait(()=>host.link.players.length===4)
  await host.link.leave()
  await wait(()=>!reloaded.link.running)
})
