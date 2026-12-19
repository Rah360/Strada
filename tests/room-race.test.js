import test from 'node:test'
import assert from 'node:assert/strict'
import {RoomRace,raceGridPosition} from '../src/room-race.js'
import {Drive} from '../src/drive.js'
import {RoadGroup} from '../src/road-group.js'

const players=Array.from({length:5},(_,seat)=>({seat,car:seat%3,ws:{}}))
const frame=(d,life=0)=>({d,life})
test('Shared countdown, ordered checkpoints, finish order and immutable times',()=>{
  const race=new RoomRace(players,10000)
  race.update(0,frame(4000),9999)
  assert.equal(race.entries.get(0).checkpoint,0)
  for(let i=1;i<=24;i++){
    race.update(1,frame(i*1000),10000+i*10000)
    race.update(0,frame(i*1000),10000+i*11000)
  }
  const result=race.snapshot(players)
  assert.equal(result.rows[0].seat,1);assert.equal(result.rows[0].finishTime,240)
  assert.equal(result.rows[1].seat,0);assert.equal(result.rows[1].finishTime,264)
  assert.equal(result.rows[0].checkpoint,6)
  race.update(1,frame(24000),999999)
  race.retire(1,'Left')
  assert.equal(race.entries.get(1).status,'finished')
  assert.equal(race.entries.get(1).finishTime,240)
  assert.equal(result.complete,false)
})
test('Backing over a checkpoint does not count twice; recovery and pauses keep the clock running',()=>{
  const race=new RoomRace(players,10000)
  race.update(0,frame(4010),60000)
  race.update(0,frame(3950,1),60050)
  race.update(0,frame(4010,1),61050)
  assert.equal(race.entries.get(0).checkpoint,1)
  race.update(0,frame(4010,1),121050)
  for(let d=5000;d<=24000;d+=1000)race.update(0,frame(d,1),121050+(d-4000)*10)
  assert.equal(race.entries.get(0).finishTime,311.05)
})
test('Route jumps cannot skip the course, and departing drivers remain in the result',()=>{
  const race=new RoomRace(players,10000)
  race.update(0,frame(24000),11000)
  assert.equal(race.entries.get(0).status,'dnf')
  assert.equal(race.entries.get(0).checkpoint,0)
  assert.equal(race.entries.get(0).finishTime,null)
  for(let seat=1;seat<5;seat++)race.retire(seat,'Disconnected')
  const snapshot=race.snapshot([])
  assert.equal(snapshot.complete,true)
  assert.equal(snapshot.rows.length,5)
  assert.ok(snapshot.rows.every(r=>r.status==='dnf'&&!r.online))
})
test('Race grid is staggered, inside the road and cruise stays disabled',()=>{
  const points=players.map(p=>raceGridPosition(p.seat))
  assert.equal(new Set(points.map(p=>p.d+'/'+p.l)).size,5)
  assert.ok(points.every(p=>p.d>=0&&p.d<40&&Math.abs(p.l)<2))
  const s=new Drive();s.pair=new RoadGroup(0,players);s.pair.racing=true;s.reset(24,'pair')
  assert.equal(s.toggleCruise(),false);assert.equal(s.autopilot,false)
})
