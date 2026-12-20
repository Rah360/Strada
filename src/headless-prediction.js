import {RoomWorld} from './headless-world.js'
import {serializeCarState,restoreCarState} from './headless-state.js'
export class Prediction {
  constructor(limit=360){
    this.world=new RoomWorld({count:1});this.car=this.world.cars[0]
    this.tick=0;this.limit=limit;this.history=new Map()
  }
  step(input,seq=-1){
    if(input.recover){this.car.recover();this.car.l=this.car.seat%2?1.68:-1.68}
    if(input.gearShift){this.car.manual=true;this.car.started=true;this.car.paddle(input.gearShift)}
    this.world.tick([input])
    this.history.set(++this.tick,{tick:this.tick,seq,input:{...input},state:serializeCarState(this.car)})
    while(this.history.size>this.limit)this.history.delete(this.history.keys().next().value)
  }
  reconcile(snapshot){
    const end=this.tick,known=this.history.has(snapshot.tick)
    const replay=known?[...this.history.values()].filter(x=>x.tick>snapshot.tick):[]
    restoreCarState(this.car,snapshot.mine)
    this.tick=snapshot.tick;this.history.clear()
    // Authoritative events are delivered separately; every replay is silent.
    const event=this.car.event;this.car.event=()=>{}
    try{for(const row of replay)this.step(row.input,row.seq)}finally{this.car.event=event}
    return {reset:!known,replayed:known?end-snapshot.tick:0}
  }
}
export class PeerBuffer {
  constructor(){this.frames=[]}
  push(tick,peers){this.frames.push({time:tick/120,peers});if(this.frames.length>40)this.frames.shift()}
  sample(time){
    if(!this.frames.length)return []
    let a=this.frames[0],b=a
    for(const f of this.frames){if(f.time<=time)a=f;if(f.time>=time){b=f;break}b=f}
    const t=b.time>a.time?Math.max(0,Math.min(1,(time-a.time)/(b.time-a.time))):0
    return a.peers.map(p=>{
      const q=b.peers.find(q=>q.seat===p.seat)||p,out={...p}
      for(const k of ['d','l','yaw','frontWheel','rearWheel','steer','pitch','roll','heave','brakeLight','reverseLight','vel','sideVel']){
        if(typeof p[k]==='number'&&typeof q[k]==='number'){
          let delta=q[k]-p[k]
          if(k==='yaw')delta=Math.atan2(Math.sin(delta),Math.cos(delta))
          out[k]=p[k]+delta*t
        }
      }
      if(time>b.time)out.d+=p.vel*Math.min(.05,time-b.time)
      return out
    })
  }
}
