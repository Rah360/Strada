import test from 'node:test'
import assert from 'node:assert/strict'
import {Drive,TICK} from '../src/drive.js'
import {RoadGroup} from '../src/road-group.js'

const prefs={paints:[1,2,3],designs:[[0,0,0],[0,0,0],[0,0,0]]}
const roster=Array.from({length:5},(_,seat)=>({seat,id:'driver'+seat,online:true}))
function drivers(){
  return roster.map(p=>{
    const events=[],s=new Drive((type,data)=>events.push({type,data}))
    s.pair=new RoadGroup(p.seat,roster);s.reset(4000+p.seat*12,'pair');s.events=events
    return s
  })
}
function exchange(all,time){
  const packets=all.map(s=>s.pair.frame(s,prefs,time,false))
  for(let seat=0;seat<all.length;seat++)for(const packet of packets[seat].peers){
    assert.ok(all[packet.seat].pair.receive({seat,frame:packet.frame},time))
  }
}
test('Five same-model drivers have independent remote state, sorted proximity and removal',()=>{
  const all=drivers();exchange(all,10000)
  for(const s of all){
    s.tick({})
    assert.equal(s.traffic.length,4);assert.equal(new Set(s.traffic).size,4)
    assert.equal(s.nearby.length,4)
    const distances=s.nearby.map(t=>Math.abs(t.d-s.d))
    assert.deepEqual(distances,[...distances].sort((a,b)=>a-b))
  }
  const s=all[0]
  s.pair.roster(roster.filter(p=>p.seat!==2));s.tick({})
  assert.equal(s.traffic.length,3)
  s.pair.roster(roster.map(p=>({...p,online:p.seat!==1})));s.tick({})
  assert.equal(s.pair.channels.get(1).peer.active,false)
})
test('Guest-to-guest collisions solve once and acknowledgement is separate for every pair',()=>{
  const all=drivers(),a=all[1],b=all[3]
  a.d=4100;b.d=4104.68;a.l=b.l=1.5;a.vel=31;b.vel=13
  exchange(all,50000)
  for(let i=0;i<12&&!a.pair.channels.get(3).pending.length;i++){a.tick({});b.tick({})}
  assert.ok(a.pair.channels.get(3).pending.length)
  assert.equal(b.events.filter(e=>e.type==='impact').length,0)
  exchange(all,50155);b.tick({})
  assert.ok(b.vel>17&&a.vel<27)
  assert.equal(b.events.filter(e=>e.type==='impact').length,1)
  exchange(all,50200);b.tick({})
  assert.equal(b.events.filter(e=>e.type==='impact').length,1)
  assert.equal(a.pair.channels.get(3).pending.length,0)
  assert.equal(b.pair.channels.get(0).ack,0)
  assert.ok(b.pair.channels.get(1).ack>0)
})
test('Pause, recovery and stale peers suppress group collisions',()=>{
  const all=drivers(),s=all[0];exchange(all,10000)
  assert.ok(s.pair.solidFor(s.pair.channels.get(1).peer))
  s.pair.suspended=true
  assert.equal(s.pair.solidFor(s.pair.channels.get(1).peer),false)
  s.pair.suspended=false;s.pair.resetCar()
  assert.ok([...s.pair.channels.values()].every(c=>c.safe>0&&c.life===s.pair.life))
  for(let i=0;i<200;i++)s.pair.step(s,TICK)
  assert.equal(s.pair.solidFor(s.pair.channels.get(1).peer),false)
})
