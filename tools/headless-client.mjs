import {WebSocket} from 'ws'

const socket=new WebSocket(process.argv[2]||'ws://127.0.0.1:8080')
let timer,seq=0
socket.on('open',()=>{
  const start=performance.now()
  timer=setInterval(()=>{
    const t=(performance.now()-start)/1000
    socket.send(JSON.stringify({op:'input',seq:seq++,throttle:t<4?1:0,
      brake:t>=4?0.8:0,turn:t>=2&&t<4?0.15:0,hand:0}))
    if(t>=6)socket.close()
  },1000/60)
})
socket.on('message',data=>console.log(data.toString()))
socket.on('close',()=>clearInterval(timer))
socket.on('error',error=>{console.error(error.message);clearInterval(timer);process.exitCode=1})
