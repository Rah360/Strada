import {newRoom,newTicket,normalizeCode} from './private-link.js'

export class RoomLink{
  constructor({code=newRoom(),key=newTicket(),seat=0}={},hooks={}){
    Object.assign(this,{code:normalizeCode(code),key,seat,hooks,players:[],start:0,offset:Date.now()-performance.now(),
      running:true,linked:false,failures:0,serial:0,pending:new Map(),lastFrame:0})
  }
  get host(){return this.seat===0}
  get clock(){return performance.now()+this.offset}
  get identity(){return {code:this.code,key:this.key,seat:this.seat}}
  async begin(op,options={}){
    this.operation=op;this.options=options
    try{await this.open()}
    catch(e){
      if(e.message!=='network'||!this.running)throw e
      await new Promise(resolve=>setTimeout(resolve,500))
      if(!this.running)throw Error('closed')
      await this.open()
    }
    if(!this.running)return
    this.tx=setInterval(()=>this.transmit(),50)
    this.heartbeat=setInterval(()=>{
      if(this.ws?.readyState===1){
        if(performance.now()-this.lastContact>20000)this.ws.close()
        else this.send({op:'ping',time:performance.now()})
      }
    },5000)
  }
  async open(){
    if(!this.running)return
    const url=new URL('/api/rooms',location.href);url.protocol=url.protocol==='https:'?'wss:':'ws:'
    const ws=this.ws=new WebSocket(url)
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{ws.close();reject(Error('network'))},8000)
      const fail=()=>{clearTimeout(timeout);reject(Error('network'))}
      ws.onerror=fail
      ws.onclose=()=>{
        fail()
        if(this.running&&this.linked&&this.ws===ws)this.reconnect()
      }
      ws.onmessage=event=>{
        if(this.ws!==ws||!this.running)return
        let msg
        try{msg=JSON.parse(event.data)}catch{return}
        this.lastContact=performance.now()
        const pending=this.pending.get(msg.reply)
        if(pending){
          clearTimeout(pending.timer);this.pending.delete(msg.reply)
          if(msg.type==='error')pending.reject(Error(msg.error));else pending.resolve(msg)
        }
        if(msg.type==='snapshot'){this.hooks.snapshot?.(msg);this.race=msg.race;this.hooks.race?.(msg.race)}
        if(msg.type==='state')this.process(msg)
        if(msg.type==='race'){this.race=msg.race;this.hooks.race?.(msg.race)}
        if(msg.type==='frame'&&this.hooks.receive?.({seat:msg.seat,frame:msg.frame},this.clock))this.lastFrame=performance.now()
        if(msg.type==='pong'&&Number.isFinite(msg.now)&&Number.isFinite(msg.echo)){
          this.offset=msg.now-(performance.now()+msg.echo)/2
        }
        if(msg.type==='ended'){this.stop();this.hooks.end?.('closed')}
      }
      ws.onopen=async()=>{
        try{
          const sent=performance.now()
          const row=await this.request(this.linked?'resume':this.operation,{...this.options,...this.identity})
          this.offset=row.now-(sent+performance.now())/2
          this.linked=true;this.failures=0;this.lastContact=performance.now()
          clearTimeout(timeout);this.hooks.changed?.();resolve()
        }catch(e){clearTimeout(timeout);ws.close();reject(e)}
      }
    })
  }
  process(row){
    this.seat=row.seat;this.setup=row.setup;this.players=row.players;this.expires=row.expires
    this.race=row.race||null
    if(this.start&&!row.start){this.start=0;this.hooks.reset?.()}
    this.hooks.roster?.(row.players)
    if(!this.start&&row.start){this.start=row.start;this.hooks.start?.(row)}
    this.hooks.race?.(this.race)
    this.hooks.changed?.()
  }
  reconnect(){
    if(this.retry||!this.running)return
    this.failures++;this.hooks.changed?.()
    if(!this.lostAt)this.lostAt=performance.now()
    if(performance.now()-this.lostAt>115000){this.stop();this.hooks.end?.('network');return}
    this.retry=setTimeout(async()=>{
      this.retry=null
      try{await this.open();this.lostAt=0}
      catch(e){
        if(e.message==='closed'){this.stop();this.hooks.end?.('closed')}
        else this.reconnect()
      }
    },Math.min(4000,500*this.failures))
  }
  send(msg){
    if(this.ws?.readyState!==1||this.ws.bufferedAmount>65536)return false
    this.ws.send(JSON.stringify(msg));return true
  }
  request(op,data={}){
    const id=++this.serial
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('network'))},6000)
      this.pending.set(id,{resolve,reject,timer})
      if(!this.send({op,id,...data})){clearTimeout(timer);this.pending.delete(id);reject(Error('network'))}
    })
  }
  transmit(){
    if(!this.start||!this.running||this.setup?.authority==='server')return
    const frame=this.hooks.frame?.(this.clock)
    if(frame)this.send({op:'frame',...frame})
  }
  wake(){this.transmit()}
  admit(){return this.request('start')}
  ready(value){return this.request('ready',{ready:value})}
  async leave(){
    try{if(this.ws?.readyState===1)await this.request('leave')}catch{}
    finally{this.stop()}
  }
  stop(){
    this.running=false
    clearTimeout(this.retry);clearInterval(this.tx);clearInterval(this.heartbeat)
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('closed'))}
    this.pending.clear();this.ws?.close()
  }
}
