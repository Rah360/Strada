import {Drive,TICK} from './drive.js'
// Multiplayer-only baseline config (leaves single-player untouched).
// Static rails keep roadWidth() fixed without syncing RailHistory deltas.
export const staticRails={
  offset:()=>0,
  shift:()=>0,
  strike:()=>false,
  nodes:new Map(),
  revised:new Map(),
  revision:0
}

export function makeHeadlessCar({distance=0,carId=0,event=()=>{}}={}){
  const car=new Drive(event)
  car.headless=true
  car.trafficEnabled=false
  car.weather=3 // Dry initially
  car.sampleWater=null
  car.carId=carId
  const baseReset=car.reset.bind(car)
  car.reset=(...args)=>{
    baseReset(...args)
    car.rails=staticRails
    if(car.ride)car.ride.wingTravel=1
  }
  car.reset(distance,'drive')
  return car
}

// Fixed-timestep accumulator with a bounded catch-up cap to prevent a
// spiral of death when the server stalls behind real time.
export function createAccumulator({step=TICK,maxTicksPerUpdate=6,now=()=>performance.now()}={}){
  let last=now()
  let accumulator=0
  let tick=0
  let droppedSeconds=0

  return {
    get tick(){return tick},
    get accumulator(){return accumulator},
    get droppedSeconds(){return droppedSeconds},
    advance(onTick,current=now()){
      const elapsed=Math.max(0,(current-last)/1000)
      last=current
      const maxElapsed=step*maxTicksPerUpdate
      if(elapsed>maxElapsed){
        droppedSeconds+=elapsed-maxElapsed
        accumulator+=maxElapsed
      }else{
        accumulator+=elapsed
      }
      let ran=0
      while(accumulator+1e-12>=step&&ran<maxTicksPerUpdate){
        accumulator-=step
        tick++
        ran++
        onTick(tick,step)
      }
      return ran
    }
  }
}

