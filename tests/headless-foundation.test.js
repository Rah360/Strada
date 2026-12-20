import test from 'node:test'
import assert from 'node:assert/strict'
import {TICK} from '../src/drive.js'
import {vehicleContact} from '../src/contact.js'
import {makeHeadlessCar,createAccumulator} from '../tools/headless-car.mjs'

// Spike helper: deep-clone mutable simulation state while skipping functions,
// static rails, and the event callback.
function captureState(car){
  const clone=value=>{
    if(value===null||typeof value!=='object')return value
    if(value instanceof Map)return {__map:[...value.entries()].map(([k,v])=>[k,clone(v)])}
    if(Array.isArray(value))return value.map(clone)
    const out={}
    for(const [k,v] of Object.entries(value)){
      if(typeof v==='function')continue
      out[k]=clone(v)
    }
    return out
  }
  const snap={}
  for(const [k,v] of Object.entries(car)){
    if(typeof v==='function'||k==='rails'||k==='sampleWater')continue
    if(k==='traffic'||k==='nearby'||k==='pair'||k==='contact')continue
    snap[k]=clone(v)
  }
  return JSON.stringify(snap)
}

function restoreState(target,serialized){
  const revive=value=>{
    if(value===null||typeof value!=='object')return value
    if(Array.isArray(value))return value.map(revive)
    if(Array.isArray(value.__map))return new Map(value.__map.map(([k,v])=>[k,revive(v)]))
    const out={}
    for(const [k,v] of Object.entries(value))out[k]=revive(v)
    return out
  }
  const parsed=JSON.parse(serialized)
  for(const [k,v] of Object.entries(parsed))target[k]=revive(v)
}

// Adapter exposing traffic-shaped aliases (id/speed/sign) for a second Drive car.
function asOtherCar(car){
  return {
    get id(){return car.carId},
    get carId(){return car.carId},
    get d(){return car.d},
    set d(v){car.d=v},
    get l(){return car.l},
    set l(v){car.l=v},
    get speed(){return car.vel},
    set speed(v){car.vel=v},
    get vel(){return car.vel},
    set vel(v){car.vel=v},
    get sideVel(){return car.sideVel},
    set sideVel(v){car.sideVel=v},
    get yaw(){return car.yaw},
    set yaw(v){car.yaw=v},
    get rot(){return car.rot},
    set rot(v){car.rot=v},
    get pitch(){return car.pitch},
    set pitch(v){car.pitch=v},
    get roll(){return car.roll},
    set roll(v){car.roll=v},
    get pitchRate(){return car.pitchRate},
    set pitchRate(v){car.pitchRate=v},
    get rollRate(){return car.rollRate},
    set rollRate(v){car.rollRate=v},
    get heaveRate(){return car.heaveRate},
    set heaveRate(v){car.heaveRate=v},
    get ride(){return car.ride},
    get tyreDamage(){return car.tyreDamage},
    set tyreDamage(v){car.tyreDamage=v},
    get engineDamage(){return car.engineDamage},
    set engineDamage(v){car.engineDamage=v},
    get time(){return car.time},
    get wrecked(){return car.wrecked},
    set wrecked(v){car.wrecked=v},
    get finished(){return car.finished},
    get sign(){return 1},
    get delay(){return car.delay||0},
    set delay(v){car.delay=v},
    get brake(){return car.brake},
    set brake(v){car.brake=v},
    get lastImpact(){return car.lastImpact},
    set lastImpact(v){car.lastImpact=v},
    get grid(){return car.grid??0},
    get active(){return true}
  }
}

test('Foundation 1: headless Drive accelerates, brakes, steers, and respects fixed-timestep accumulator',()=>{
  const car=makeHeadlessCar({distance:500})
  assert.equal(car.trafficEnabled,false)
  assert.equal(car.weather,3)
  assert.equal(car.wetness,0)
  assert.equal(car.sampleWater,null)
  assert.equal(car.ride.wingTravel,1)
  assert.equal(car.rails.offset(500,-1),0)
  // Verify static rails and wingTravel survive car.reset().
  car.reset(600,'drive')
  assert.equal(car.rails.strike(600,-1,10,30),false)
  assert.equal(car.ride.wingTravel,1)
  car.reset(500,'drive')

  let fakeMs=0
  const loop=createAccumulator({step:TICK,maxTicksPerUpdate:6,now:()=>fakeMs})
  const advanceMs=ms=>{
    fakeMs+=ms
    return loop.advance(()=>{
      const t=car.time
      const control=t<2
        ? {throttle:1,brake:0,turn:0,hand:0}
        : {throttle:0,brake:0.9,turn:0.2,hand:0}
      car.tick(control,TICK)
    })
  }

  // Normal 60 Hz frame (~16.667 ms) produces exactly 2 ticks at 120 Hz.
  for(let i=0;i<120;i++)advanceMs(1000/60)
  assert.equal(loop.tick,240)
  const peakSpeed=car.kmh
  const peakDist=car.d
  assert.ok(peakSpeed>60,`expected >60 km/h after 2s throttle, got ${peakSpeed.toFixed(1)}`)
  assert.ok(peakDist>520,`expected distance >520m, got ${peakDist.toFixed(1)}`)
  assert.ok(car.gear>=2,`expected upshift, got gear ${car.gear}`)

  // Brake + steer for 1 second.
  for(let i=0;i<60;i++)advanceMs(1000/60)
  assert.ok(car.kmh<peakSpeed*0.5,`expected strong braking below ${peakSpeed*0.5}, got ${car.kmh.toFixed(1)}`)
  assert.ok(Math.abs(car.l-1.38)>0.2,`expected lateral movement from steering, l=${car.l.toFixed(3)}`)

  // Simulate a 500 ms server stall: accumulator must cap catch-up and drop backlog.
  const ran=advanceMs(500)
  assert.equal(ran,6)
  assert.ok(loop.droppedSeconds>0.4,'expected dropped backlog after long stall')
})

test('Foundation 2: state snapshot round-trip reproduces identical trajectory across 240 ticks',()=>{
  const carA=makeHeadlessCar({distance:1000})
  const carB=makeHeadlessCar({distance:1000})

  const warmup=i=>({
    throttle:i<180?0.9:0.3,
    brake:i>=180&&i<220?0.6:0,
    turn:Math.sin(i*0.03)*0.25,
    hand:0
  })
  for(let i=0;i<240;i++)carA.tick(warmup(i),TICK)

  const snap=captureState(carA)
  restoreState(carB,snap)

  const followup=i=>({
    throttle:i<100?0.75:i<170?0:1,
    brake:i>=100&&i<170?0.8:0,
    turn:Math.cos(i*0.04)*0.3,
    hand:i===120?0.5:0
  })
  for(let i=0;i<240;i++){
    const input=followup(i)
    carA.tick(input,TICK)
    carB.tick(input,TICK)
  }

  for(const key of ['time','d','l','vel','sideVel','yaw','rot','steer','gear','rpm','bodyWear','engineDamage','pitch','roll','heave']){
    assert.equal(carB[key],carA[key],`mismatch on field "${key}"`)
  }
  assert.deepEqual(carB.tyreDamage,carA.tyreDamage)
  assert.equal(carB.ride.burstMask,carA.ride.burstMask)
  assert.equal(carB.ride.wheels[0].rotorC,carA.ride.wheels[0].rotorC)
})

test('Foundation 3: two-car vehicleContact documents raw mismatch and verifies adapter impulses',()=>{
  // 1) Raw Drive passed as second argument fails to resolve id/speed cleanly.
  const rawA=makeHeadlessCar({distance:1000,carId:0})
  const rawB=makeHeadlessCar({distance:1004,carId:1})
  rawA.l=0;rawB.l=0;rawA.vel=30;rawB.vel=10
  assert.throws(()=>vehicleContact(rawA,rawB,true),TypeError)

  // 2) With a traffic-shaped adapter, contact resolves both velocities symmetrically,
  //    but only car A receives notifyContact (car B gets lastImpact only).
  const eventsA=[],eventsB=[]
  const carA=makeHeadlessCar({distance:1000,carId:0,event:(type,data)=>eventsA.push({type,data})})
  const carB=makeHeadlessCar({distance:1004,carId:1,event:(type,data)=>eventsB.push({type,data})})
  carA.l=0;carB.l=0;carA.vel=30;carB.vel=10
  carB.lastImpact=null
  const velABefore=carA.vel,velBBefore=carB.vel

  vehicleContact(carA,asOtherCar(carB),true)

  assert.ok(carA.vel<velABefore,`expected car A to slow down (${velABefore} -> ${carA.vel})`)
  assert.ok(carB.vel>velBBefore,`expected car B to accelerate (${velBBefore} -> ${carB.vel})`)
  assert.ok(eventsA.some(e=>e.type==='impact'),'expected car A to receive impact event')
  assert.equal(eventsB.some(e=>e.type==='impact'),false,'car B does not receive notifyContact via existing vehicleContact()')
  assert.equal(carB.lastImpact,null,'contact.js:182 sets recordB=false whenever a.isPlayer is true')
  assert.ok(carA.bodyWear>0,'car A gets bodyWear via notifyContact')
  assert.equal(carB.bodyWear,0,'car B misses bodyWear because notifyContact only runs on player A')
  assert.ok(carA.tyreDamage.some(Boolean)||carB.tyreDamage.some(Boolean)||carA.engineDamage>0||carB.engineDamage>0,
    'expected mechanical damage on a 20 m/s rear-end contact')
})
