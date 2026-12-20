import test from 'node:test'
import assert from 'node:assert/strict'
import {RoomWorld} from '../src/headless-world.js'

test('five-car solver resolves every possible pair with bilateral wear',()=>{
  for(let i=0;i<5;i++)for(let j=i+1;j<5;j++){
    const world=new RoomWorld({count:5,distance:1000})
    world.cars.forEach((c,k)=>{c.d=1500+k*100;c.l=0})
    const a=world.cars[i],b=world.cars[j]
    a.d=1000;b.d=1004;a.vel=30;b.vel=10
    world.tick()
    assert.ok(a.bodyWear>0&&b.bodyWear>0,`pair ${i},${j}`)
    assert.equal(a.hitHistory.size,1);assert.equal(b.hitHistory.size,1)
    for(const c of world.cars.filter(c=>c!==a&&c!==b))assert.equal(c.bodyWear,0)
  }
})

test('five cars remain finite through a high-speed pileup and seat validation rejects ghosts',()=>{
  const world=new RoomWorld({count:5,distance:1000})
  world.cars.forEach((c,i)=>{c.d=1000+i*3;c.l=0;c.vel=150-i*30})
  for(let tick=0;tick<120;tick++)world.tick()
  for(const c of world.cars)for(const key of ['d','l','vel','yaw','bodyWear'])assert.ok(Number.isFinite(c[key]),key)
  assert.deepEqual(new RoomWorld({seats:[0,2,4]}).cars.map(c=>[c.seat,c.tint]),[[0,0],[2,2],[4,4]])
  for(const options of [{count:6},{count:0},{seats:[]},{seats:[0,0]},{seats:[0,5]}])assert.throws(()=>new RoomWorld(options),RangeError)
})

import {Prediction} from '../src/headless-prediction.js'
test('recovery prediction uses the grid lane for all five seats',()=>{
  for(let seat=0;seat<5;seat++){
    const prediction=new Prediction()
    prediction.car.seat=seat;prediction.car.d=1000
    prediction.step({throttle:0,brake:0,turn:0,hand:0,recover:true})
    assert.ok(Math.abs(prediction.car.l-(seat%2?1.68:-1.68))<.01)
  }
})
