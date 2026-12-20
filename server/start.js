import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import {resolve,sep,extname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {attachRooms} from './rooms.js'

const types={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8',
  '.webp':'image/webp','.png':'image/png','.svg':'image/svg+xml','.mp3':'audio/mpeg','.ico':'image/x-icon'}

// A single process owns ephemeral rooms. No database or external service needed.
export async function startServer({port=5194,host='127.0.0.1',publicOrigin,hostKey=randomBytes(32).toString('base64url'),root='dist',now=Date.now}={}){
  if(!/^[A-Za-z0-9_-]{43}$/.test(hostKey))throw Error('Invalid STRADA_HOST_KEY')
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid PORT')
  if(publicOrigin){
    const url=new URL(publicOrigin)
    if(url.origin!==publicOrigin||!['http:','https:'].includes(url.protocol))throw Error('PUBLIC_ORIGIN must be an HTTP(S) origin without a trailing slash')
  }
  const files=resolve(root),started=performance.now()
  let origin,groups
  const server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,origin)
      if(url.origin!==origin)throw Error('Origin')
      if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405,{Allow:'GET, HEAD'});res.end();return}
      if(url.pathname==='/api/health'){
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
        res.end(JSON.stringify({ok:true,rooms:groups.rooms.size,clients:groups.clients,uptimeSeconds:Math.floor((performance.now()-started)/1000)}));return
      }
      const file=resolve(files,'.'+decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname))
      if(!file.startsWith(files+sep)||!(await stat(file)).isFile())throw Error('Path')
      res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream'})
      if(req.method==='HEAD'){res.end();return}
      const stream=createReadStream(file)
      stream.on('error',()=>res.destroy());stream.pipe(res)
    }catch{res.writeHead(404);res.end()}
  })
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,host,ok)})
  const address=server.address()
  const localHost=host==='0.0.0.0'?'127.0.0.1':host.includes(':')?'['+host+']':host
  origin=`http://${localHost}:${address.port}`
  groups=attachRooms(server,{origin:()=>publicOrigin||origin,host:hostKey,now})
  let closed=false
  return {origin,host:hostKey,groups,close(){
    if(closed)return
    closed=true;groups.close();server.close();server.closeAllConnections()
  }}
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const publicOrigin=process.env.PUBLIC_ORIGIN||undefined
  const app=await startServer({port:Number(process.env.PORT||5194),host:process.env.HOST||'127.0.0.1',publicOrigin,hostKey:process.env.STRADA_HOST_KEY||undefined})
  console.log('Strada five-player server: '+app.origin)
  console.log('Host URL: '+(publicOrigin||app.origin)+'/?players=5&auth=1#host='+app.host)
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close())
}
