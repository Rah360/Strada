import {makeHeadlessCar} from './headless-car.js'
import {TICK} from './drive.js'
import {stepChassis,suspension} from './chassis.js'
import {playerContact,barrierContact} from './contact.js'
import {climate} from './climate.js'
import {stepCoat} from './patina.js'
import {clamp,heading,LENGTH,STAGE} from './route.js'
const {abs,ceil,exp,max,min,sin,cos}=Math
const neutral={throttle:0,brake:0,turn:0,hand:0}

export class RoomWorld {
  constructor({count=2,seats=Array.from({length:count},(_,seat)=>seat),collisions=true,distance=0}={}){
    if(!Number.isInteger(count)||count<1||count>5||!Array.isArray(seats)||seats.length<1||seats.length>5||
      new Set(seats).size!==seats.length||seats.some(seat=>!Number.isInteger(seat)||seat<0||seat>=5))throw new RangeError('RoomWorld supports one to five distinct seats')
    this.collisions=collisions
    this.cars=seats.map(seat=>{
      const car=makeHeadlessCar({distance})
      car.seat=seat
      car.tint=seat
      if(seats.length>1)car.l=seat%2?1.68:-1.68
      return car
    })
  }
  tick(inputs=[],dt=TICK){
    if(!Number.isFinite(dt)||dt<=0)return
    if(dt>TICK+1e-10){
      const n=ceil(dt/TICK-1e-10)
      for(let i=0;i<n;i++)this.tick(inputs,dt/n)
      return
    }
    const active=[]
    const controls=new Map()
    for(const car of this.cars){
      if(car.finished)continue
      let control=inputs[this.cars.indexOf(car)]??neutral
      const inputActive=control.throttle||control.brake||control.hand||abs(control.turn)>.12
      if(car.competing){
        car.autopilot=false
        if(!car.started&&!(control.throttle>.01)){
          car.time+=dt
          car.idle+=dt
          stepCoat(car,dt)
          continue
        }
      }
      if(inputActive&&car.autopilot)car.toggleCruise()
      if(car.autopilot)control=car.pace(dt)
      controls.set(car,control)
      active.push(car)
      if(!car.started&&(control.throttle>.01||car.vel>.21)){
        car.started=true
        car.event('start')
      }
      car.time+=dt
      if(car.started)car.runTime+=dt
      car.idle=inputActive?0:car.idle+dt
      car.hitTimer=max(0,car.hitTimer-dt)
      car.damage*=exp(-dt*5.7)
      car.scrape*=exp(-dt*9.71)
      car.grinding=clamp(car.grinding+(car.scrape>.33?1.31:-2.42)*dt,0,1)
      if(car.wrecked)car.wreckTime+=dt

    }
    let speed=0
    for(const car of active){
      if(abs(car.l)>1.6)speed=max(speed,abs(car.lat)+abs(car.rot)*2.4)
      if(this.collisions)for(const other of active){
        if(car===other||abs(car.d-other.d)>7.1)continue
        speed=max(speed,abs(car.vel)+abs(other.vel)+abs(car.sideVel)+abs(other.sideVel))
      }
    }
    const subdivisions=clamp(ceil(speed*dt/.202),1,8),h=dt/subdivisions
    for(let step=0;step<subdivisions;step++){
      for(const car of active)stepChassis(car,controls.get(car),h)
      if(this.collisions)for(let i=0;i<active.length;i++)for(let j=i+1;j<active.length;j++)playerContact(active[i],active[j])
      for(const car of active)barrierContact(car)
      for(const car of active){
        car.lat=car.vel*sin(car.yaw)+car.sideVel*cos(car.yaw)
        suspension(car,h)
      }
    }
    for(const car of active){
      if(car.weather!=null)climate(car,car.weather,car.d)
      stepCoat(car,dt)
      car.peak=max(car.peak,car.kmh)
      car.legPeak=max(car.legPeak,car.kmh)
      car.prevHeading=heading(car.d)
      if(!car.wrecked&&car.d>=min(LENGTH,(car.sector+1)*STAGE)){
        const split=car.timing-car.lastGate
        car.sectorTimes.push(split)
        car.sectorPeaks.push(car.legPeak)
        car.legPeak=0
        car.lastGate=car.timing
        car.sector++
        if(car.d>=LENGTH){
          car.finished=true
          car.autopilot=false
          car.vel=car.lat=car.sideVel=car.rot=0
          car.throttle=0
          car.brake=car.brakeLight=1
          car.rpm=985
          car.gear=1
          car.event('finish')
        }else car.event('split',split)
      }
    }
  }
}
