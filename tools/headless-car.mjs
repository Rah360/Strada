import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {TICK} from '../src/drive.js'

import {makeHeadlessCar,createAccumulator} from '../src/headless-car.js'
export {makeHeadlessCar,createAccumulator,staticRails} from '../src/headless-car.js'

// Minimal terminal demo: run `node tools/headless-car.mjs`
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const car=makeHeadlessCar()
  const loop=createAccumulator({maxTicksPerUpdate:6})
  const started=performance.now()
  let lastPrint=0

  const timer=setInterval(()=>{
    loop.advance(()=>{
      const t=car.time
      const control=t<3
        ? {throttle:1,brake:0,turn:0,hand:0}
        : t<4.5
          ? {throttle:0,brake:0.8,turn:0.15,hand:0}
          : {throttle:0,brake:0,turn:0,hand:0}
      car.tick(control,TICK)
    })

    const elapsed=(performance.now()-started)/1000
    if(elapsed-lastPrint>=0.5){
      lastPrint=elapsed
      console.log(
        `tick=${String(loop.tick).padStart(4)} t=${car.time.toFixed(2)}s ` +
        `d=${car.d.toFixed(1)}m l=${car.l.toFixed(2)}m ` +
        `speed=${car.kmh.toFixed(1)}km/h gear=${car.gear} dropped=${loop.droppedSeconds.toFixed(3)}s`
      )
    }

    if(car.time>=5){
      clearInterval(timer)
      console.log('Done. Final state:',{
        tick:loop.tick,
        time:+car.time.toFixed(4),
        distance:+car.d.toFixed(2),
        speedKmh:+car.kmh.toFixed(2),
        gear:car.gear,
        droppedSeconds:+loop.droppedSeconds.toFixed(4)
      })
    }
  },4)
}
