import {HeadlessClient} from './headless-client.js'
import {Duo,restorePosition} from './duo.js'
import {RoomLink} from './room-link.js'
import {RoadGroup} from './road-group.js'
import {normalizeCode,roomText,validTicket} from './private-link.js'
import {readFrame} from './road-pair.js'
import {sections,STAGE,LENGTH,clamp,timeStr} from './route.js'
import {raceGridPosition} from './room-race.js'
import {lineup} from './motor.js'
import {icon} from './icons.js'
import {cleanPlayerName,playerLabel,escapeText,playerColors} from './player-identity.js'

const store='strada-room-v1'
const button=(action,label,art='duo',disabled=false)=>'<button data-action="duo-'+action+'" class="row duplex"'+(disabled?' disabled':'')+'>'+icon(art)+'<span>'+label+'</span></button>'
const errors={full:'This room is full.',closed:'This room is closed or has already started.',
  away:'At least two drivers must be connected and everyone must be ready.',busy:'The server is full. Try again later.',
  request:'Check the invitation and try again.',network:'Could not reach the room. Check your connection.'}
function save(value){try{if(value)sessionStorage.setItem(store,JSON.stringify(value));else sessionStorage.removeItem(store)}catch{}}
export class RoomDuo extends Duo{
  constructor(app,staging){
    super(app,staging)
    this.group=true;this.resume=null
    this.mode=new URLSearchParams(location.search).get('race')==='1'?'race':'drive'
    this.authoritative=new URLSearchParams(location.search).get('auth')==='1'
    if(this.authoritative)this.mode='race'
    this.playerName=''
    try{this.playerName=cleanPlayerName(localStorage.getItem('strada-player-name-v1'))}catch{}
    if(!this.online)return
    try{
      const data=JSON.parse(sessionStorage.getItem(store))
      if(data&&validTicket(data.key)&&normalizeCode(data.code)&&Number.isInteger(data.seat)&&data.seat>=0&&data.seat<5)this.resume=data
    }catch{}
  }
  get invitation(){return location.origin+location.pathname+'?players=5'+(this.authoritative?'&auth=1':'')+'#join='+this.link.code}
  refresh(force=false){
    const roster=JSON.stringify(this.link?.players)
    if(roster!==this.lastRoster){force=true;this.lastRoster=roster}
    super.refresh(force)
  }
  async connect(op){
    if(this.busy||this.link||!this.online)return
    if(op!=='resume')this.saveName(document.getElementById('driverName')?.value??this.playerName)
    if(op==='join'){
      this.code=normalizeCode(document.getElementById('driveCode')?.value||this.code)
      if(!this.code){this.notice='Enter the 12 characters from the host.';this.refresh(true);return}
    }
    this.busy=true;this.notice='';this.showUrl=false
    const a=this.app,p=a.prefs
    const identity=op==='resume'?this.resume:op==='join'?{code:this.code}:{}
    const link=this.link=new RoomLink(identity,{
      snapshot:msg=>this.adapter?.socket.onmessage?.({data:JSON.stringify(msg)}),
      frame:clock=>this.link===link?a.state.pair?.frame(a.state,p,clock,!!a.menu.page||document.hidden):null,
      receive:(data,clock)=>this.link===link&&a.state.pair?.receive(data,clock),
      roster:players=>{if(this.link===link)a.state.pair?.roster(players)},
      changed:()=>{if(this.link===link)this.refresh()},
      start:row=>{if(this.link===link)this.enter(row)},end:reason=>{if(this.link===link)this.ended(reason)},
      race:race=>{if(this.link===link)this.raceChanged(race)},
      reset:()=>{if(this.link===link)this.returnToLobby()}
    })
    this.refresh(true)
    try{
      await link.begin(op,{car:p.car,name:this.playerName,...(op==='create'?{host:this.host,setup:{sector:this.sector,weather:p.weather,sky:p.sky,car:p.car,mode:this.mode,...(this.authoritative?{authority:'server'}:{})}}:{})})
      if(this.link!==link)return
      this.resume=link.identity;save(this.resume)
    }catch(e){
      if(this.link!==link)return
      link.stop();this.link=null
      if(op==='resume')this.forgetDrive()
      this.notice=op==='create'&&e.message==='closed'?'Open your private host link to create a room.':errors[e.message]||errors.network
    }finally{if(!this.link||this.link===link){this.busy=false;this.refresh(true)}}
  }
  enter(row){
    const a=this.app,s=a.state,l=this.link
    const prev=restorePosition(row.mine,this.resume,l)
    const racing=row.setup.mode==='race',grid=raceGridPosition(l.seat)
    const station=prev?clamp(prev.d,0,LENGTH-10):racing?grid.d:row.setup.sector*STAGE+Math.floor(l.seat/2)*9
    s.pair=new RoadGroup(l.seat,row.players)
    s.pair.racing=racing
    if(prev)s.pair.resume(prev)
    a.clearInput();a.restart(station,'pair')
    s.l=prev?clamp(prev.l,-2.85,2.85):racing?grid.l:l.seat%2?1.68:-1.68
    this.locked=true;this.notice='';this.code=''
    if(row.setup.authority==='server'){
      this.authoritative=true
      class Transport{
        get readyState(){return l.ws?.readyState}
        get bufferedAmount(){return l.ws?.bufferedAmount||0}
        send(data){l.send(JSON.parse(data))}
        close(){}
      }
      this.adapter?.close()
      this.adapter=a.headless=new HeadlessClient(a,'',Transport)
      this.adapter.roomLink=l
      this.adapter.seq=(row.receivedSeq??-1)+1
    }
    this.tickGate();a.audio.cue('confirm')
  }
  get racing(){return this.link?.setup?.mode==='race'&&!!this.link?.start}
  get result(){return this.link?.race?.rows.find(r=>r.seat===this.link.seat)}
  tickGate(){
    super.tickGate()
    const s=this.app.state,l=this.link
    if(s.pair?.racing&&l)s.pair.raceElapsed=this.result?.finishTime??Math.max(0,(l.clock-l.start)/1000)
  }
  raceChanged(race){
    const a=this.app,s=a.state,l=this.link
    if(!race||!s.pair?.racing)return
    const before=s.pair.race?.rows.find(r=>r.seat===l.seat)
    const me=race.rows.find(r=>r.seat===l.seat)
    s.pair.race=race
    if(me?.checkpoint>0&&me.checkpoint!==before?.checkpoint&&me.status==='racing'){
      a.hud.toast('Checkpoint '+me.checkpoint+' / '+race.checkpoints.length,2)
    }
    if(me&&me.status!=='racing'&&before?.status!==me.status){
      s.finished=true;s.vel=s.sideVel=s.lat=s.rot=0;s.throttle=0;s.brake=s.brakeLight=1;s.autopilot=false
      this.locked=false
      a.menu.show('roomStandings')
      a.audio.cue(me.status==='finished'?'confirm':'back')
    }
    if(a.menu.page==='roomStandings'){
      const phase=String(race.complete)+me?.status
      if(phase!==this.racePhase){this.racePhase=phase;a.menu.build()}
      else{
        const board=document.getElementById('roomRaceBoard')
        if(board)board.innerHTML=this.raceTable()
      }
    }
    a.invalidate()
  }
  finishRace(){
    this.link?.wake()
    this.app.menu.show('roomStandings')
  }
  stopAdapter(){
    this.adapter?.close();this.adapter=null
    if(this.authoritative){this.app.headless=null;this.app.state.headless=false}
  }
  ended(reason){this.stopAdapter();return super.ended(reason)}
  returnToLobby(){
    this.stopAdapter()
    const a=this.app
    this.locked=false;this.racePhase='';this.mode='race';this.notice=''
    this.resume=this.link.identity;save(this.resume)
    a.restart(0,'drive');a.menu.show('lobby')
  }
  raceTable(){
    const race=this.link?.race
    if(!race)return '<p class="driveNote">Waiting for race timing…</p>'
    return '<table class="lapChart places"><thead><tr><th>Pos</th><th>Driver</th><th>Car</th><th>Progress / result</th></tr></thead><tbody>'+
      race.rows.map(r=>'<tr'+(r.seat===this.link.seat?' class="playerRow"':'')+'><td>'+(r.status==='dnf'?'—':r.place)+
        '</td><th scope="row"><span class="driverIdentity" style="--driver-color:'+playerColors[r.seat]+'">'+escapeText(playerLabel(r.name,r.seat))+'</span>'+(r.seat===this.link.seat?' · You':'')+'</th><td>'+lineup[r.car].name+'</td><td>'+
        (r.status==='finished'?timeStr(r.finishTime):r.status==='dnf'?'DNF · '+r.reason:
          (r.online?'':'Reconnecting · ')+r.checkpoint+' / '+race.checkpoints.length+' · '+((LENGTH-r.d)/1000).toFixed(1)+' km left')+'</td></tr>').join('')+
      '</tbody></table>'
  }
  standingsMarkup(){
    const race=this.link?.race,me=this.result,done=me?.status!=='racing'
    const heading=race?.complete?'Race results':me?.status==='finished'?'Finished · '+me.place+' of '+race.rows.length:'Live standings'
    return '<div class="stack"><p class="driveLead">'+heading+'</p><div id="roomRaceBoard">'+this.raceTable()+'</div>'+
      '<p class="driveNote">'+(race?.complete?'Everyone has finished or retired.':done?'Waiting for the remaining drivers.':'The race clock keeps running while this screen is open.')+'</p>'+
      (!done?button('race-resume','Back to race','resume')+button('retire','Retire from race','close'):'')+
      (race?.complete&&this.link.host?button('rematch','Back to lobby','restart',this.busy):'')+
      button('race-exit',this.link?.host?'End session…':'Leave session…','close')+'</div>'
  }
  checkpoint(){
    const {state,prefs}=this.app,l=this.link
    if(!state.pair||!l?.start)return
    const parked=state.pair.frame(state,prefs,l.clock,true).frame
    if(readFrame(parked))save({...l.identity,parked})
  }
  forgetDrive(){save(null);this.resume=null}
  status(){
    const l=this.link
    if(!l)return ''
    if(l.failures)return 'Reconnecting…'
    if(this.racing){
      const me=this.result
      return me?.status==='dnf'?'Retired from race':me?.status==='finished'?'Finished · '+timeStr(me.finishTime):
        'Checkpoint '+(me?.checkpoint||0)+' / 6 · Esc for standings'
    }
    return l.players.filter(p=>p.online).length+' / '+l.players.length+' drivers connected'
  }
  saveName(value){
    this.playerName=cleanPlayerName(value)
    try{localStorage.setItem('strada-player-name-v1',this.playerName)}catch{}
  }
  bind(){
    super.bind()
    const input=document.getElementById('driverName')
    if(!input)return
    input.value=this.playerName
    input.addEventListener('input',()=>this.saveName(input.value))
    input.addEventListener('blur',()=>{input.value=this.playerName})
    input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();input.blur()}})
  }
  async act(name,step){
    if(name==='mode'&&this.authoritative)return
    if(name==='mode'&&!this.link){this.mode=this.mode==='race'?'drive':'race';this.refresh(true);return}
    if(name==='sector'&&this.mode==='race')return
    if(name==='regroup'&&this.racing){this.app.hud.toast('Regroup is off during races');return}
    if(name==='standings'&&this.racing){this.app.menu.go('roomStandings');return}
    if(name==='race-resume'){this.app.menu.close();return}
    if(name==='race-exit'){this.app.menu.go('exitPair');return}
    if(['retire','rematch'].includes(name)){
      if(!this.link||this.busy)return
      this.busy=true
      try{await this.link.request(name)}catch(e){this.app.hud.toast(errors[e.message]||errors.network)}
      this.busy=false
      this.refresh(true)
      if(this.app.menu.page==='roomStandings')this.app.menu.build()
      return
    }
    if(['ready','admit'].includes(name)){
      const l=this.link
      if(!l||this.busy)return
      this.busy=true;this.notice=''
      try{
        if(name==='ready')await l.ready(!l.players.find(p=>p.seat===l.seat)?.ready)
        else await l.admit()
      }catch(e){this.notice=errors[e.message]||errors.network}
      this.busy=false;this.refresh(true);return
    }
    return super.act(name,step)
  }
  markup(adjust){
    const l=this.link
    if(!l?.linked){
      const controls=!l&&!this.joinForm&&this.online&&!this.busy?adjust('duo-mode','Mode',this.mode==='race'?'Race':'Free drive','chequers'):''
      let markup=super.markup(adjust)
        .replace('Two cars on a private road. Both see your weather and lighting.','Two to five drivers on a private road. Everyone shares your weather and lighting.')
        .replace('You’ll see four matching digits before either car joins the road.','Choose your car, join the lobby, then select Ready.')
      if(controls){
        markup=markup.replace('<div class="stack lobbyBody">','<div class="stack lobbyBody">'+controls)
        if(this.mode==='race')markup=markup.replace(adjust('duo-sector','Start',sections[this.sector].name,'pin'),'<p class="driveNote">Lago di Sera → Punta Stella · 24 km · Six checkpoints</p>')
      }
      if(!l&&this.online&&!this.busy)markup=markup.replace('<div class="stack lobbyBody">','<div class="stack lobbyBody"><label for="driverName" class="driveTag">Your name</label><input id="driverName" class="driverNameInput" maxlength="40" placeholder="Choose a name (optional)" autocomplete="nickname" spellcheck="false" aria-describedby="driverNameHint"><small id="driverNameHint" class="driveNote">Up to 20 characters. Your player number stays visible.</small>')
      return markup
    }
    const me=l.players.find(p=>p.seat===l.seat)
    const canStart=l.players.length>=2&&l.players.every(p=>p.ready&&p.online)
    let body='<p class="driveLead">'+l.players.length+' / '+5+' drivers · '+(l.setup.mode==='race'?'Race · 24 km':sections[l.setup.sector].name)+'</p>'+
      (l.setup.mode==='race'?'<p class="driveNote">Lago di Sera → Punta Stella. Pass all six checkpoints. Pauses and repairs do not stop the clock. No regroup or cruise.</p>':'')+
      '<span class="driveTag">Invitation code</span><strong class="roomCode">'+roomText(l.code)+'</strong>'+
      '<p class="driveNote"><span id="expiry"></span> left to start</p>'+button('copy','Copy invite link','duoCopy')+
      (this.showUrl?'<input id="inviteUrl" readonly aria-label="Invitation link">':'')+
      '<ul class="roomRoster" aria-label="Drivers">'+l.players.map(p=>'<li><strong class="driverIdentity" style="--driver-color:'+playerColors[p.seat]+'">'+escapeText(playerLabel(p.name,p.seat))+(p.seat===l.seat?' · You':'')+(p.seat===0?' · Host':'')+'</strong><span>'+lineup[p.car].name+'</span><span>'+(p.online?p.ready?'Ready':'Not ready':'Reconnecting')+'</span></li>').join('')+'</ul>'+
      button('ready',me?.ready?'Not ready':'Ready',me?.ready?'check':'resume',this.busy||!!l.failures)+
      (l.host?button('admit','Start together','resume',!canStart||this.busy||!!l.failures):'<p class="driveNote">The host starts when everyone is ready.</p>')+
      button('cancel',l.host?'Close room':'Leave lobby','close')
    if(this.notice)body='<p class="driveMessage" role="status">'+this.notice+'</p>'+body
    if(l.failures)body='<p class="driveMessage" role="status">Reconnecting…</p>'+body
    return '<div class="stack lobbyBody">'+body+'</div>'
  }
}
