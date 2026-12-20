import {LENGTH,STAGE} from './route.js'
import {playerName} from './player-identity.js'

export const raceCheckpoints=Array.from({length:LENGTH/STAGE},(_,i)=>(i+1)*STAGE)
export const raceGridPosition=seat=>({d:24-Math.floor(seat/2)*8,l:seat%2?1.68:-1.68})

// Server clock and accepted route progress determine results. Vehicle physics
// still run on clients; these plausibility checks are not an anti-cheat system.
export class RoomRace{
  constructor(players,start,{authoritative=false}={}){
    this.authoritative=authoritative
    this.start=start
    this.entries=new Map(players.map(p=>[p.seat,{seat:p.seat,name:playerName(p.name,p.seat),car:p.car,d:raceGridPosition(p.seat).d,
      checkpoint:0,status:'racing',finishTime:null,reason:'',lastAt:start,life:0}]))
  }
  retire(seat,reason='Retired'){
    const row=this.entries.get(seat)
    if(!row||row.status!=='racing')return false
    row.status='dnf';row.reason=reason
    return true
  }
  update(seat,frame,now){
    const row=this.entries.get(seat)
    if(!row||row.status!=='racing'||now<this.start)return false
    const elapsed=Math.max(0,(now-row.lastAt)/1000)
    const delta=frame.d-row.d
    // Allow short packet bursts and backward recovery, but never a route jump.
    const backwards=frame.life>row.life?90:35
    if(!this.authoritative&&(delta>140*elapsed+35||-delta>140*elapsed+backwards)){
      return this.retire(seat,'Invalid route progress')
    }
    const previous=row.d,previousAt=row.lastAt
    row.d=frame.d;row.lastAt=now;row.life=frame.life
    let changed=false
    while(row.checkpoint<raceCheckpoints.length&&previous<raceCheckpoints[row.checkpoint]&&frame.d>=raceCheckpoints[row.checkpoint]){
      row.checkpoint++;changed=true
    }
    if(row.checkpoint===raceCheckpoints.length){
      const fraction=delta>0?Math.max(0,Math.min(1,(LENGTH-previous)/delta)):1
      row.finishTime=Math.max(0,(previousAt+(now-previousAt)*fraction-this.start)/1000)
      row.status='finished';changed=true
    }
    return changed
  }
  snapshot(players){
    const online=new Map(players.map(p=>[p.seat,!!p.ws]))
    const rows=[...this.entries.values()].sort((a,b)=>{
      const tier=r=>r.status==='finished'?0:r.status==='racing'?1:2
      return tier(a)-tier(b)||(a.status==='finished'?a.finishTime-b.finishTime:b.checkpoint-a.checkpoint||b.d-a.d)||a.seat-b.seat
    }).map(({lastAt,life,...r},i)=>({...r,place:i+1,online:online.get(r.seat)||false}))
    return {start:this.start,complete:rows.every(r=>r.status!=='racing'),checkpoints:raceCheckpoints,rows}
  }
}
