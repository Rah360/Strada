import test from 'node:test'
import assert from 'node:assert/strict'
import {makeHeadlessCar} from '../tools/headless-car.mjs'
import {vehicleContact} from '../src/contact.js'

test('traffic contact retains one-sided notification',()=>{
  const a=makeHeadlessCar({distance:1000}), b=makeHeadlessCar({distance:1004,carId:1})
  a.l=b.l=0;a.vel=30;b.vel=10
  b.id=1;b.sign=1;b.speed=10;b.delay=0
  vehicleContact(a,b)
  assert.ok(a.vel<30);assert.ok(b.speed>10)
  assert.ok(a.bodyWear>0);assert.equal(b.bodyWear,0)
  assert.equal(b.hitHistory.size,0)
})

import {RoomWorld} from '../tools/headless-world.mjs'
import {playerContact} from '../src/contact.js'
test('one car matches Drive across a scripted run',()=>{
  const world=new RoomWorld({count:1,distance:500}),car=makeHeadlessCar({distance:500})
  for(let i=0;i<720;i++){
    const input={throttle:i<360?1:0,brake:i>=360?.5:0,turn:Math.sin(i*.03)*.2,hand:i>500?.3:0}
    world.tick([input]);car.tick(input)
    for(const k of ['d','l','vel','yaw','bodyWear','time','rpm','pitch'])assert.equal(world.cars[0][k],car[k],k)
  }
})
test('player swap preserves both reactions and wear',()=>{
  function run(swap){
    const a=makeHeadlessCar({distance:1000}),b=makeHeadlessCar({distance:1004,carId:1})
    a.l=b.l=0;a.vel=30;b.vel=10
    playerContact(...(swap?[b,a]:[a,b]))
    return [a,b].map(c=>{
      assert.ok(c.bodyWear>0);assert.equal(c.hitHistory.size,1)
      return [c.d,c.l,c.vel,c.sideVel,c.bodyWear,c.engineDamage,c.tyreDamage,c.contact.deltaV]
    })
  }
  assert.deepEqual(run(false),run(true))
})
test('inputs are independent and collisions can be disabled',()=>{
  for(const collisions of [false,true]){
    const world=new RoomWorld({collisions,distance:1000})
    const [a,b]=world.cars
    a.l=b.l=0;b.d=1004;a.vel=30;b.vel=10
    world.tick([{throttle:1,brake:0,turn:0,hand:0}])
    assert.equal(a.started,true)
    assert.equal(a.bodyWear>0,collisions)
    assert.equal(b.bodyWear>0,collisions)
  }
})

test('a waiting competitor does not block the other seat or enter substeps',()=>{
  const world=new RoomWorld({distance:500})
  const [waiting,moving]=world.cars
  waiting.mode='race'
  waiting.vel=5 // Would move if incorrectly included in chassis substeps.
  const before=[waiting.d,waiting.l,waiting.vel,waiting.rpm]
  for(let i=0;i<120;i++)world.tick([undefined,{throttle:1,brake:0,turn:0,hand:0}])
  assert.deepEqual([waiting.d,waiting.l,waiting.vel,waiting.rpm],before)
  assert.ok(waiting.time>.99);assert.equal(waiting.started,false)
  assert.ok(moving.d>500);assert.equal(moving.started,true)
})
test('resolved cruise controls reach chassis and manual input cancels cruise',()=>{
  const world=new RoomWorld({count:1,distance:500}),reference=makeHeadlessCar({distance:500})
  const paced={throttle:.7,brake:0,turn:.1,hand:0}
  for(const car of [world.cars[0],reference]){
    car.autopilot=true
    car.pace=()=>paced
  }
  for(let i=0;i<120;i++){world.tick();reference.tick()}
  for(const key of ['d','l','vel','yaw','rpm'])assert.equal(world.cars[0][key],reference[key],key)
  world.tick([{throttle:0,brake:1,turn:0,hand:0}])
  assert.equal(world.cars[0].autopilot,false)
})
