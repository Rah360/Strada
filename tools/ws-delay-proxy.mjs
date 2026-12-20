import {WebSocket,WebSocketServer} from 'ws'
const option=(key,fallback)=>{const i=process.argv.indexOf('--'+key);return i<0?fallback:process.argv[i+1]}
const rtt=Number(option('rtt',100)),jitter=Number(option('jitter',20))
if(!Number.isFinite(rtt)||rtt<0||!Number.isFinite(jitter)||jitter<0)throw Error('Invalid delay')
const server=new WebSocketServer({host:'127.0.0.1',port:Number(option('port',8081))})
server.on('connection',client=>{
  const upstream=new WebSocket(option('target','ws://127.0.0.1:8080')),timers=new Set()
  const pipe=(from,to)=>{
    let due=0
    from.on('message',(data,isBinary)=>{
      due=Math.max(due,Date.now()+Math.max(0,rtt/2+(Math.random()*2-1)*jitter))
      const timer=setTimeout(()=>{timers.delete(timer);if(to.readyState===1)to.send(data,{binary:isBinary})},due-Date.now())
      timers.add(timer)
    })
  }
  pipe(client,upstream);pipe(upstream,client)
  const close=()=>{for(const timer of timers)clearTimeout(timer);client.close();upstream.close()}
  client.on('close',close);upstream.on('close',close)
  client.on('error',close);upstream.on('error',close)
})
server.once('listening',()=>{
  console.log('Delay proxy listening on ws://127.0.0.1:'+server.address().port)
})
