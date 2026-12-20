export function validate(value){
  if(!value||value.op!=='input'||!Number.isSafeInteger(value.seq)||value.seq<0)return null
  if(value.targetTick!==undefined&&(!Number.isSafeInteger(value.targetTick)||value.targetTick<0))return null
  if(value.gearShift!==undefined&&value.gearShift!==-1&&value.gearShift!==0&&value.gearShift!==1)return null
  if(value.recover!==undefined&&typeof value.recover!=='boolean')return null
  const controls={}
  for(const key of ['throttle','brake','turn','hand']){
    if(typeof value[key]!=='number'||!Number.isFinite(value[key]))return null
    controls[key]=Math.max(key==='turn'?-1:0,Math.min(1,value[key]))
  }
  return {...controls,seq:value.seq,gearShift:value.gearShift,recover:value.recover}
}

