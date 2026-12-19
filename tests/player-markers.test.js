import test from 'node:test'
import assert from 'node:assert/strict'
import {cleanPlayerName,playerName,playerLabel,escapeText} from '../src/player-identity.js'
import {driverEntries,PlayerMarkers} from '../src/player-markers.js'
import {RoadGroup} from '../src/road-group.js'
import {Drive} from '../src/drive.js'
import {RoomRace} from '../src/room-race.js'
import {parseHTML} from 'linkedom'
import {PerspectiveCamera,Vector3} from 'three'

test('Names are bounded, normalized and escaped without losing international text',()=>{
  assert.equal(cleanPlayerName('  José   山田  '),'José 山田')
  assert.equal(cleanPlayerName('e\u0301'),'é')
  assert.equal(cleanPlayerName('A\u202eB\u0000'),'AB')
  assert.equal([...cleanPlayerName('🙂'.repeat(30))].length,20)
  assert.equal(playerName('',3),'P4')
  assert.equal(playerLabel('Alex',2),'Alex · P3')
  assert.equal(escapeText('<b>"&\''),'&lt;b&gt;&quot;&amp;&#39;')
})
function scene(){
  const roster=[{seat:0,id:'a',name:'Host',online:true},{seat:1,id:'b',name:'Alex',online:true},{seat:2,id:'c',name:'Alex',online:true}]
  const s=new Drive();s.pair=new RoadGroup(0,roster);s.reset(4000,'pair')
  Object.assign(s.pair.channels.get(1).peer,{active:true,d:4020,l:1.5})
  Object.assign(s.pair.channels.get(2).peer,{active:true,d:3900,l:1.5})
  return {s,roster}
}
test('Driver list distinguishes direction, units, duplicate names and stale positions',()=>{
  const {s}=scene()
  let list=driverEntries(s)
  assert.equal(list[0].label,'Alex · P2');assert.match(list[0].detail,/Nearby · 20 m ahead/)
  assert.equal(list[1].label,'Alex · P3');assert.equal(list[1].detail,'100 m behind')
  assert.match(driverEntries(s,true)[1].detail,/328 ft behind/)
  s.pair.channels.get(1).peer.d=4002
  assert.equal(driverEntries(s)[0].detail,'Alongside')
  s.pair.channels.get(1).peer.active=false
  list=driverEntries(s)
  assert.equal(list[1].detail,'Reconnecting');assert.equal(list[1].direction,'·')
  s.pair.race={rows:[{seat:2,status:'finished'}]}
  assert.match(driverEntries(s)[0].detail,/Finished/)
})
test('Identity survives the first motion frame, car replacement and finished-driver departure',()=>{
  const {s,roster}=scene(),other=new Drive()
  other.pair=new RoadGroup(1,roster);other.reset(4010,'pair')
  const prefs={paints:[0,0,0],designs:[[0,0,0],[0,0,0],[0,0,0]]}
  for(const [id,clock] of [[0,10000],[1,10100]]){
    other.select(id)
    const frame=other.pair.frame(other,prefs,clock,false).peers.find(p=>p.seat===0).frame
    assert.ok(s.pair.receive({seat:1,frame},clock))
    assert.equal(s.pair.channels.get(1).peer.driverName,'Alex')
    assert.equal(s.pair.channels.get(1).peer.seat,1)
  }
  const race=new RoomRace(roster.map(p=>({...p,car:0})),10000)
  race.retire(1)
  assert.equal(race.snapshot([]).rows.find(r=>r.seat===1).name,'Alex')
})
test('Car tags use text, avoid overlap, hide behind the camera and clear after leaving',()=>{
  const {document}=parseHTML('<div id="hud"><ul id="radar"></ul></div>')
  const previous=globalThis.document;globalThis.document=document
  try{
    const {s}=scene();s.pair.channels.get(1).name='<img src=x>'
    const markers=new PlayerMarkers(document.getElementById('hud'),document.getElementById('radar'))
    markers.update(s,false)
    assert.equal(document.querySelector('img'),null)
    assert.match(markers.items.get(1).name.textContent,/<img/)
    const camera=new PerspectiveCamera(60,1200/800,.1,1000);camera.updateMatrixWorld()
    const car={position:new Vector3(0,0,-20),parent:{}}
    const game={camera,canvas:{clientWidth:1200,clientHeight:800},trafficLookup:()=>car}
    markers.project(s,game)
    assert.equal(markers.items.get(1).tag.hidden,false)
    assert.notEqual(markers.items.get(1).tag.style.top,markers.items.get(2).tag.style.top)
    car.position.z=20;markers.project(s,game)
    assert.ok([...markers.items.values()].every(i=>i.tag.hidden))
    s.pair=null;markers.update(s,false)
    assert.equal(markers.items.size,0);assert.equal(markers.radar.hidden,true)
  }finally{globalThis.document=previous}
})
