import {RoadPair} from './road-pair.js'
import {playerName} from './player-identity.js'

// Each unordered pair has one solver (the lower seat) and independent
// acknowledgements. A collision with P2 must never acknowledge one with P3.
export class RoadGroup{
  constructor(seat,players){
    this.seat=seat;this.host=true;this.channels=new Map()
    this.local=new RoadPair(0,2)
    this.roster(players)
  }
  roster(players){
    const keep=new Set()
    for(const p of players){
      if(p.seat===this.seat){this.name=playerName(p.name,p.seat);continue}
      keep.add(p.seat)
      let channel=this.channels.get(p.seat)
      if(!channel||channel.member!==p.id){
        channel=new RoadPair(this.seat<p.seat?0:1,2)
        channel.member=p.id;channel.life=this.local.life
        this.channels.set(p.seat,channel)
      }
      channel.online=p.online
      channel.seat=p.seat;channel.name=playerName(p.name,p.seat)
      Object.assign(channel.peer,{seat:p.seat,driverName:channel.name})
      if(!p.online)channel.peer.active=false
    }
    for(const [seat,c] of this.channels)if(!keep.has(seat)){c.peer.active=false;this.channels.delete(seat)}
  }
  get peers(){return [...this.channels.values()].map(c=>c.peer)}
  get peer(){return this.peers.find(p=>p.active)||this.peers[0]||{active:false,d:0,l:0}}
  get target(){return [...this.channels.values()].find(c=>c.target)?.target}
  get life(){return this.local.life}
  get safe(){return this.local.safe}
  set safe(value){this.local.safe=value;for(const c of this.channels.values())c.safe=value}
  get suspended(){return this.local.suspended}
  set suspended(value){this.local.suspended=value;for(const c of this.channels.values())c.suspended=value}
  resetCar(){this.local.resetCar();for(const c of this.channels.values()){c.resetCar();c.life=this.local.life}}
  resume(row){this.local.resume(row);for(const c of this.channels.values()){c.life=this.local.life;c.safe=1.05}}
  rail(hit,time){this.local.rail(hit,time);for(const c of this.channels.values())c.rail(hit,time)}
  frame(s,p,clock,paused){
    return {frame:this.local.frame(s,p,clock,paused),peers:[...this.channels].map(([seat,c])=>({seat,frame:c.frame(s,p,clock,paused)}))}
  }
  receive({seat,frame},clock){
    const c=this.channels.get(seat)
    if(!c)return false
    const received=c.receive(frame,clock)
    Object.assign(c.peer,{seat,driverName:c.name})
    return received
  }
  solidFor(peer){return [...this.channels.values()].some(c=>c.peer===peer&&c.online&&c.solid)}
  strike(peer,...args){for(const c of this.channels.values())if(c.peer===peer)c.strike(peer,...args)}
  step(s,dt){
    this.local.safe=Math.max(0,this.local.safe-dt)
    for(const c of this.channels.values()){
      c.step(s,dt)
      if(!c.online)c.peer.active=false
    }
  }
}
