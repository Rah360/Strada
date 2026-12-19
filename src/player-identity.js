export const playerColors=['#ffca60','#74e4ed','#b9a2ff','#ff9aaf','#a9e58c']
export function cleanPlayerName(value){
  if(typeof value!=='string')return ''
  return [...value.slice(0,256).normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu,'').replace(/\s+/gu,' ').trim()].slice(0,20).join('')
}
export const playerName=(value,seat)=>cleanPlayerName(value)||'P'+(seat+1)
export const escapeText=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const playerLabel=(name,seat)=>name&&name!=='P'+(seat+1)?name+' · P'+(seat+1):'P'+(seat+1)
