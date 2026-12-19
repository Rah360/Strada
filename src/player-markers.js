import {Vector3} from 'three'
import {playerColors,playerLabel} from './player-identity.js'

function distance(m,imperial){
  if(imperial)return m>=304.8?(m/1609.344).toFixed(1)+' mi':Math.round(m*3.28084)+' ft'
  return m>=1000?(m/1000).toFixed(1)+' km':Math.round(m)+' m'
}
export function driverEntries(s,imperial=false){
  if(!s.pair?.channels)return []
  return [...s.pair.channels.values()].map(c=>{
    const t=c.peer,gap=t.d-s.d,m=Math.abs(gap)
    const result=s.pair.race?.rows.find(r=>r.seat===c.seat)
    const fresh=!!(c.online&&t.active)
    const direction=m<4?'↔':gap>0?'↑':'↓'
    const relative=m<4?'Alongside':distance(m,imperial)+(gap>0?' ahead':' behind')
    let status=result?.status==='dnf'?'Retired':result?.status==='finished'||t.finished?'Finished':
      !fresh?'Reconnecting':t.paused?'Paused':t.wrecked?'Recovering':''
    const detail=!fresh||result?.status==='dnf'?status:(status?status+' · ':m<25&&m>=4?'Nearby · ':'')+relative
    return {seat:c.seat,name:c.name,label:playerLabel(c.name,c.seat),peer:t,color:playerColors[c.seat],
      fresh,gap,direction:fresh?direction:'·',detail}
  }).sort((a,b)=>Number(b.fresh)-Number(a.fresh)||Math.abs(a.gap)-Math.abs(b.gap)||a.seat-b.seat)
}

// DOM labels remain separate from car geometry and are absent from photos.
// There are at most four labels; text is never interpreted as HTML.
export class PlayerMarkers{
  constructor(root,radar){
    this.root=root;this.radar=radar;this.items=new Map();this.point=new Vector3()
    this.tags=document.createElement('div');this.tags.className='driverTags';this.tags.setAttribute('aria-hidden','true')
    root.append(this.tags)
  }
  update(s,imperial){
    this.entries=driverEntries(s,imperial)
    this.radar.hidden=!this.entries.length
    const keep=new Set()
    for(const entry of this.entries){
      keep.add(entry.seat)
      let item=this.items.get(entry.seat)
      if(!item){
        const row=document.createElement('li'),name=document.createElement('strong'),detail=document.createElement('span')
        row.append(name,detail)
        const tag=document.createElement('div');tag.className='driverTag';tag.hidden=true
        this.tags.append(tag)
        item={row,name,detail,tag};this.items.set(entry.seat,item)
      }
      item.row.style.setProperty('--driver-color',entry.color)
      item.tag.style.setProperty('--driver-color',entry.color)
      const name=entry.label,detail=entry.direction+' '+entry.detail
      if(item.name.textContent!==name)item.name.textContent=name
      if(item.detail.textContent!==detail)item.detail.textContent=detail
      if(item.tag.textContent!==name)item.tag.textContent=name
      item.row.classList.toggle('stale',!entry.fresh)
      this.radar.append(item.row)
    }
    for(const [seat,item] of this.items)if(!keep.has(seat)){
      item.row.remove();item.tag.remove();this.items.delete(seat)
    }
  }
  project(s,game){
    const width=game.canvas.clientWidth,height=game.canvas.clientHeight,placed=[]
    for(const entry of this.entries||[]){
      const tag=this.items.get(entry.seat)?.tag
      if(!tag)continue
      tag.hidden=true
      const car=game.trafficLookup?.(entry.peer)
      if(!s.pair||!entry.fresh||Math.abs(entry.gap)>220||!car?.parent||!game.camera)continue
      this.point.copy(car.position);this.point.y+=2.5;this.point.project(game.camera)
      if(!Number.isFinite(this.point.x)||this.point.z< -1||this.point.z>1)continue
      let x=(this.point.x+1)*width/2,y=(1-this.point.y)*height/2
      if(x<90||x>width-90||y<96||y>height-110)continue
      for(let attempt=0;attempt<4&&placed.some(p=>Math.abs(p.x-x)<174&&Math.abs(p.y-y)<31);attempt++)y-=33
      if(y<96)continue
      placed.push({x,y})
      tag.style.left=x+'px';tag.style.top=y+'px';tag.hidden=false
    }
  }
}
