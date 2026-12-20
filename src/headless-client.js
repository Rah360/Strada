import {Prediction,PeerBuffer} from './headless-prediction.js'
import {createAccumulator,staticRails} from './headless-car.js'
import {copyCarState} from './headless-state.js'
import {climate} from './climate.js'
// Only explicitly enabled headless sessions construct this adapter.
export const snapshotFields=['tint','time','d','l','vel','sideVel','yaw','rot','steer','gear','rpm','bodyWear','wrecked','pitch','roll','heave','brakeLight','reverseLight','frontWheel','rearWheel','throttle','brake','hand','started','finished','carId','manual']
export class HeadlessClient {
  constructor(app,url='ws://127.0.0.1:8080',Socket=WebSocket){
    this.app=app
    this.seq=0
    this.pending=[]
    this.localActions=[]
    this.offset={d:0,l:0,yaw:0}
    this.presentedAt=performance.now()
    this.peers=new Map()
    this.prediction=new Prediction()
    this.buffer=new PeerBuffer()
    this.lastTick=-1;this.eventId=0;this.serverTime=0;this.arrival=performance.now()
    this.control={throttle:0,brake:0,turn:0,hand:0}
    this.accumulator=createAccumulator()
    app.state.headless=true;app.state.rails=staticRails
    this.socket=new Socket(url)
    this.socket.onmessage=event=>{
      let snapshot
      try{snapshot=JSON.parse(event.data)}catch{return}
      if(snapshot?.type!=='snapshot')return
      if(Number.isSafeInteger(snapshot.receivedSeq))this.seq=Math.max(this.seq,snapshot.receivedSeq+1)
      if(!snapshot.mine?.ride){
        const mine=snapshot.mine??snapshot
        for(const key of snapshotFields)if(Object.hasOwn(mine,key))app.state[key]=mine[key]
        if(snapshot.weather!==undefined){app.state.weather=snapshot.weather;climate(app.state,snapshot.weather,app.state.d)}
        app.state.nearby=(snapshot.peers||[]).map(p=>{
          let peer=this.peers.get(p.seat)
          if(!peer){peer={design:[0,0,0]};this.peers.set(p.seat,peer)}
          return Object.assign(peer,p,{id:p.carId,speed:p.vel,sign:1,active:true,remote:true,tint:p.tint??p.seat??0})
        })
        app.state.traffic=app.state.nearby
        app.invalidate();return
      }
      if(snapshot.tick<=this.lastTick)return
      const first=this.lastTick<0
      const before={d:this.prediction.car.d,l:this.prediction.car.l,yaw:this.prediction.car.yaw}
      this.decayOffset()
      this.lastTick=snapshot.tick
      const result=this.prediction.reconcile(snapshot)
      this.localActions=this.localActions.filter(a=>a.seq>snapshot.lastAckSeq)
      if(first||result.reset)this.offset={d:0,l:0,yaw:0}
      else for(const k of ['d','l','yaw']){
        const jump=before[k]-this.prediction.car[k]
        this.offset[k]+=k==='yaw'?Math.atan2(Math.sin(jump),Math.cos(jump)):jump
      }
      if(first)this.eventId=snapshot.latestEventId??Math.max(0,...(snapshot.events||[]).map(e=>e.eventId))
      this.serverTime=snapshot.tick/120;this.arrival=performance.now()
      this.seat=snapshot.seat
      this.buffer.push(snapshot.tick,snapshot.peers||[])
      for(const e of snapshot.events||[]){
        if(e.eventId>this.eventId&&e.seat===this.seat)app.state.event(e.type,e.data)
        this.eventId=Math.max(this.eventId,e.eventId)
      }
      this.present()
      app.invalidate()
    }
    this.physics=setInterval(()=>{
      if(this.lastTick<0)return
      this.accumulator.advance(()=>this.predictStep())
      this.present()
    },1000/120)
    this.timer=setInterval(()=>this.send(),1000/60)
    this.socket.onclose=event=>{
      clearInterval(this.timer);clearInterval(this.physics)
      this.pending.length=0;this.localActions.length=0
      if(!this.closed){
        const reason=event?.reason||'Connection lost'
        app.hud?.toast('Multiplayer disconnected: '+reason+(event?.code?' ('+event.code+')':''),8)
        app.invalidate()
      }
    }
  }
  predictStep(){
    if(this.roomLink&&this.roomLink.clock<this.roomLink.start)return
    const action=this.localActions.shift()
    this.prediction.step({...this.control,...action?.input},action?.seq??this.seq-1)
  }
  decayOffset(now=performance.now()){
    const decay=Math.exp(-Math.max(0,now-this.presentedAt)/75)
    for(const k of ['d','l','yaw'])this.offset[k]*=decay
    this.presentedAt=now
  }
  present(){
    const state=this.app.state
    this.decayOffset()
    copyCarState(state,this.prediction.car)
    // Seat paint is authoritative for this session; leave saved preferences alone.
    const tint=state.tint??this.seat??0
    if(tint!==this.lastTint){
      this.app.game?.car?.setPaint(tint)
      this.app.game?.reflector?.setPaint(tint)
      this.lastTint=tint
    }
    for(const k of ['d','l','yaw'])state[k]+=this.offset[k]
    state.yaw=Math.atan2(Math.sin(state.yaw),Math.cos(state.yaw))
    state.nearby=this.buffer.sample(this.serverTime+(performance.now()-this.arrival)/1000-.15).map(p=>{
      let peer=this.peers.get(p.seat)
      if(!peer){peer={design:[0,0,0]};this.peers.set(p.seat,peer)}
      return Object.assign(peer,p,{id:p.carId,speed:p.vel,sign:1,active:true,remote:true,tint:p.tint??p.seat??0})
    })
    state.traffic=state.nearby
    if(this.roomLink){
      const row=this.roomLink.race?.rows.find(r=>r.seat===this.seat)
      if(row&&row.status!=='racing'){state.finished=true;state.vel=state.sideVel=state.lat=state.rot=0}
    }
    this.app.invalidate()
  }
  action(name){
    if(!['recover','upshift','downshift','pilot'].includes(name))return false
    if(name!=='pilot'&&this.socket.readyState===1)this.pending.push(name==='recover'?{recover:true}:{gearShift:name==='upshift'?1:-1})
    return true
  }
  send(){
    if(this.socket.readyState!==1||this.socket.bufferedAmount>65536)return
    const app=this.app
    const active=(!this.roomLink||this.roomLink.clock>=this.roomLink.start)&&app.ready&&!app.menu.page&&!document.hidden&&!app.lost&&!app.saving
    const input=active?app.input.read():{throttle:0,brake:0,turn:0,hand:0}
    if(!active)this.pending.length=0
    const {throttle,brake,turn,hand}=input
    this.control={throttle,brake,turn,hand}
    const action=this.pending.shift()
    if(action)this.localActions.push({seq:this.seq,input:action})
    this.socket.send(JSON.stringify({op:'input',paused:!active,seq:this.seq++,targetTick:this.prediction.tick+1,...this.control,gearShift:0,recover:false,...action}))
  }
  close(){this.closed=true;clearInterval(this.timer);clearInterval(this.physics);this.pending.length=0;this.localActions.length=0;this.socket.close()}
}
