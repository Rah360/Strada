// Explicit wire schema. Add new simulation fields here deliberately.
export const savedFields=["seat","tint","assist","difficulty","manual","trafficEnabled","wetness","weather","rain","carId","mode","d","l","time","idle","penalty","runTime","peak","started","finished","sector","entry","passes","sectorTimes","sectorPeaks","legPeak","lastGate","autopilot","valid","prevHeading","vel","sideVel","lat","yaw","rot","steer","slide","angle","wheel","gear","rpm","shift","shiftLength","request","downshift","driveLoad","throttle","brake","hand","reverseHold","brakeLight","reverseLight","frontWheel","rearWheel","pitch","roll","heave","shake","slip","camYaw","camRoll","lamps","ax","ay","normalG","abs","tcs","pitchRate","rollRate","heaveRate","scrape","grinding","damage","bodyWear","alignment","hitTimer","wrecked","wreckTime","curb","steerDemand","frontSlip","rearSlip","slipRatio","engineDamage","tyreDamage","nextNorth","nextSouth","nextTrafficPlan","nextPlan","cruiseTarget","cruiseLane","passing","streaming","headless","cover"]
export const skippedFields=["event","reset","rails","sampleWater","pair","race","trafficRandom","traffic","nearby","incident"]
export const rideFields=["burstMask","front","rear","frontSplit","rearSplit","track","water","drag","frontShock","leftShock","rack","frontRate","leftRate","rackRate","pull","shoulder","heave","pitch","roll","vibration","ambientC","fadeBiasR","fadeBiasF","rearFade","frontFade","wingTravel","wingStroke","wingAttack","wingBrake","wingDownN","wingDragN"]
export const wheelFields=["x","z","d","l","load","grip","shoulder","paint","puddle","film","skim","capacity","fx","fy","contactUse","burst","burstAge","runFlat","treadHeat","fatigue","abrasion","shred","hammer","fold","burstAngle","burstCause","pressure","leak","joint","relief","travel","drag","stud","clacks","strength","steel","coreC","rotorC","fade","rotorGlow","brakeJ"]
const coatFields=['water','left','right','runoff','gritLeft','gritRight','speed']
function encode(v){
  if(typeof v==='number'&&!Number.isFinite(v))return {$number:String(v)}
  if(Array.isArray(v))return v.map(encode)
  return v
}
function decode(v){
  if(v&&v.$number)return Number(v.$number)
  if(Array.isArray(v))return v.map(decode)
  return v
}
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(o,k)).map(k=>[k,encode(o[k])]))
export function unclassifiedFields(car){
  return [...Object.keys(car).filter(k=>![...savedFields,...skippedFields,'ride','contact','hitHistory'].includes(k)),
    ...Object.keys(car.ride).filter(k=>![...rideFields,'wheels','coat'].includes(k)).map(k=>'ride.'+k),
    ...car.ride.wheels.flatMap((w,i)=>Object.keys(w).filter(k=>!wheelFields.includes(k)).map(k=>'wheel'+i+'.'+k))]
}
export function serializeCarState(car){
  return {...pick(car,savedFields),ride:{...pick(car.ride,rideFields),wheels:car.ride.wheels.map(w=>pick(w,wheelFields)),...(car.ride.coat?{coat:pick(car.ride.coat,coatFields)}:{})},
    contact:car.contact?{side:car.contact.side,traffic:!!car.contact.traffic,otherSeat:car.contact.other?.seat??car.contact.otherSeat??null}:null,
    hitHistory:[...car.hitHistory].map(([key,v])=>[typeof key==='object'?{seat:key.seat}:key,pick(v,['until','deltaV'])])}
}
export function restoreCarState(car,state,resolveSeat=seat=>({seat})){
  for(const k of savedFields)if(Object.hasOwn(state,k))car[k]=decode(state[k])
  const restore=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,decode(v)]))
  car.ride={...restore(state.ride),wheels:state.ride.wheels.map(restore)}
  if(state.ride.coat)car.ride.coat=restore(state.ride.coat)
  car.contact=state.contact?{...state.contact}:null
  car.hitHistory=new Map(state.hitHistory.map(([k,v])=>[typeof k==='object'?resolveSeat(k.seat):k,restore(v)]))
  return car
}


// Presentation copy reuses containers and never aliases mutable physics state.
// Wire encoding is reserved for snapshots/history, not each presentation update.
export function copyCarState(target,source){
  const copy=(to,from,keys)=>{
    for(const key of keys){
      const value=from[key]
      if(Array.isArray(value)){
        const array=to[key]??=[]
        array.length=value.length
        for(let i=0;i<value.length;i++)array[i]=value[i]
      }else to[key]=value
    }
  }
  copy(target,source,savedFields)
  target.ride??={}
  copy(target.ride,source.ride,rideFields)
  target.ride.wheels??=[]
  for(let i=0;i<4;i++){
    target.ride.wheels[i]??={}
    copy(target.ride.wheels[i],source.ride.wheels[i],wheelFields)
  }
  if(source.ride.coat){target.ride.coat??={};copy(target.ride.coat,source.ride.coat,coatFields)}
  else delete target.ride.coat
  target.contact=source.contact?{...source.contact}:null
  target.hitHistory.clear()
  for(const [key,value] of source.hitHistory)target.hitHistory.set(key,{...value})
}
