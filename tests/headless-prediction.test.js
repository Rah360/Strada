import test from 'node:test'
import assert from 'node:assert/strict'
import {makeHeadlessCar} from '../src/headless-car.js'
import {serializeCarState,restoreCarState,unclassifiedFields} from '../src/headless-state.js'
import {Prediction,PeerBuffer} from '../src/headless-prediction.js'
const input={throttle:1,brake:0,turn:0,hand:0}
test('schema classifies Drive and damaged state round trips through JSON',()=>{
  const a=makeHeadlessCar();a.tick(input)
  assert.deepEqual(unclassifiedFields(a),[])
  a.impact(8,1);a.engineDamage=.4;a.tyreDamage[0]=.9
  a.ride.wheels[0].burst=true;a.ride.wheels[0].rotorC=800
  a.shift=.2;a.request=1;a.downshift=.1;a.reverseHold=.3
  a.hitHistory.set(-1,{until:Infinity,deltaV:2})
  const wire=JSON.parse(JSON.stringify(serializeCarState(a)))
  const b=restoreCarState(makeHeadlessCar(),wire)
  assert.deepEqual(serializeCarState(b),wire)
  a.newPhysicsField=0
  assert.ok(unclassifiedFields(a).includes('newPhysicsField'))
})
test('out of buffer snapshot restarts prediction',()=>{
  const p=new Prediction(2);for(let i=0;i<8;i++)p.step(input)
  p.reconcile({tick:1,mine:serializeCarState(makeHeadlessCar())})
  assert.equal(p.tick,1);assert.equal(p.history.size,0)
})
test('rewind replays exact trajectory silently and applies gameplay changes',()=>{
  const p=new Prediction(),server=new Prediction()
  for(let i=0;i<20;i++){p.step(input);server.step(input)}
  const snap={tick:20,mine:serializeCarState(server.car)}
  for(let i=0;i<20;i++){p.step(input);server.step(input)}
  let events=0;p.car.event=()=>events++
  p.car.d+=1;p.reconcile(snap)
  assert.deepEqual(serializeCarState(p.car),serializeCarState(server.car))
  assert.equal(events,0)
  const changed=serializeCarState(p.car)
  changed.engineDamage=.8;changed.gear=3;changed.ride.wheels[0].burst=true
  p.reconcile({tick:p.tick,mine:changed})
  assert.equal(p.car.engineDamage,.8);assert.equal(p.car.gear,3)
  assert.equal(p.car.ride.wheels[0].burst,true)
})
test('peer snapshots interpolate at 20 Hz',()=>{
  const b=new PeerBuffer()
  b.push(0,[{seat:0,d:0,l:0,vel:20,yaw:0}])
  b.push(6,[{seat:0,d:1,l:1,vel:20,yaw:.1}])
  assert.equal(b.sample(.025)[0].d,.5)
  assert.equal(b.sample(.025)[0].l,.5)
})
