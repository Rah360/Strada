import {serializeCarState} from '../src/headless-state.js'
import {RoomWorld} from './headless-world.mjs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {WebSocketServer, WebSocket} from 'ws'
import {createAccumulator} from './headless-car.mjs'

const neutral=()=>({throttle:0,brake:0,turn:0,hand:0})
import {validate} from '../src/headless-input.js'

// One ordered input stream for one car. targetTick is advisory: the server
// applies inputs on subsequent ticks, never rewinding or trusting client time.
export function createHeadlessServer({port=8080,host='127.0.0.1',now=()=>performance.now(),inputTimeoutMs=250,autoStart=true,collisions=true}={}){
  if(!Number.isFinite(inputTimeoutMs)||inputTimeoutMs<0)throw new RangeError('Invalid inputTimeoutMs')
  const world=new RoomWorld({collisions})
  let eventId=0
  const events=[]
  for(const car of world.cars)car.event=(type,data)=>{
    if(['impact','blowout','recover','shift'].includes(type)){
      const payload=data&&typeof data==='object'?Object.fromEntries(Object.entries(data).filter(([k])=>k!=='other')):data
      events.push({eventId:++eventId,seat:car.seat,type,data:payload})
      if(events.length>256)events.shift()
    }
  }
  const car=world.cars[0]
  const seats=world.cars.map(car=>({car,eventCursor:0,controller:null,pending:[],receivedSeq:-1,lastAckSeq:-1,appliedTick:null,held:neutral(),receivedAt:-Infinity}))
  const loop=createAccumulator({step:1/120,now})
  const wss=new WebSocketServer({port,host,maxPayload:4096})
  const ready=new Promise((resolve,reject)=>{wss.once('listening',resolve);wss.once('error',reject)})
  wss.on('connection',socket=>{
    const seat=seats.find(s=>!s.controller)
    socket.on('error',()=>{})
    if(!seat){socket.close(1008,'Room full');return}
    seat.controller=socket
    seat.eventCursor=eventId
    socket.on('close',()=>{
      Object.assign(seat,{controller:null,held:neutral(),receivedSeq:-1,lastAckSeq:-1,appliedTick:null,receivedAt:-Infinity})
      seat.pending.length=0
      seat.car.vel=seat.car.sideVel=seat.car.lat=seat.car.rot=0
    })
    socket.on('message',(data,binary)=>{
      if(binary)return
      let input
      try{input=validate(JSON.parse(data.toString()))}catch{return}
      if(!input||input.seq<=seat.receivedSeq||seat.pending.length>=256)return
      seat.receivedSeq=input.seq
      seat.pending.push({input,at:now()})
    })
  })
  function visual(car){
    const out={}
    for(const key of ['tint','time','d','l','vel','sideVel','yaw','rot','steer','gear','rpm','bodyWear','wrecked','pitch','roll','heave','brakeLight','reverseLight','frontWheel','rearWheel','throttle','brake','hand','started','finished','carId','manual'])out[key]=car[key]
    return out
  }
  function snapshot(index=0){
    const seat=seats[index],mine=visual(seat.car)
    return {type:'snapshot',tick:loop.tick,seat:index,weather:3,lastAckSeq:seat.lastAckSeq,appliedTick:seat.appliedTick,
      ...mine,mine:serializeCarState(seat.car),latestEventId:eventId,events:events.filter(e=>e.seat===index&&e.eventId>seat.eventCursor),peers:seats.flatMap((s,i)=>i===index?[]:[{...visual(s.car),seat:i}])}
  }
  function advance(){
    const current=now()
    return loop.advance((tick,step)=>{
      const inputs=seats.map(seat=>{
        const next=seat.pending.shift(),car=seat.car
        if(next){
          seat.held=next.input;seat.receivedAt=next.at
          if(next.input.recover){car.recover();car.l=seats.indexOf(seat)?1.68:-1.68}
          if(next.input.gearShift){car.manual=true;car.started=true;car.paddle(next.input.gearShift)}
          seat.lastAckSeq=next.input.seq;seat.appliedTick=tick
        }
        const held=seat.held
        return current-seat.receivedAt>=inputTimeoutMs?neutral():{throttle:held.throttle,brake:held.brake,turn:held.turn,hand:held.hand}
      })
      world.tick(inputs,step)
    },current)
  }
  function broadcast(){
    seats.forEach((seat,index)=>{
      const socket=seat.controller
      if(socket?.readyState===WebSocket.OPEN&&socket.bufferedAmount<65536){
        socket.send(JSON.stringify(snapshot(index)))
        seat.eventCursor=eventId
      }
    })
  }
  const physicsTimer=autoStart?setInterval(advance,4):null
  const snapshotTimer=autoStart?setInterval(broadcast,50):null
  async function close(){
    clearInterval(physicsTimer);clearInterval(snapshotTimer)
    for(const socket of wss.clients)socket.terminate()
    await new Promise(resolve=>wss.close(resolve))
  }
  return {car,world,seats,wss,ready,advance,broadcast,snapshot,close}
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const server=createHeadlessServer({port:Number(process.env.PORT||8080),collisions:!process.argv.includes('--pass-through')&&process.env.COLLISIONS!=='0'})
  await server.ready
  console.log(`Headless server listening on ws://127.0.0.1:${server.wss.address().port}`)
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close())
}
