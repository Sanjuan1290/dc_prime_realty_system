import {readApiFailure} from '../../shared/apiFailure.js';
import {AvailabilityError,createApiCircuit} from '../../shared/apiCircuit.js';
const ROOT=(import.meta.env.VITE_FINANCE_API_URL||'').replace(/\/$/,'');
export const financeAvailability=createApiCircuit({service:'Finance',healthUrl:`${ROOT}/api/v1/health`,
  isHealthy:data=>data.service==='finance'&&data.ok===true});
export class FinanceApiError extends Error {
  constructor(message,{status=0,code='',retryAfterSeconds=0}={}){super(message);this.name='FinanceApiError';this.status=status;this.code=code;this.retryAfterSeconds=retryAfterSeconds;}
}
const outstandingGets=new Map();
async function send(path,{method,data,timeoutMs}) {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try {
    const response=await financeAvailability.guardedFetch(`${ROOT}/api/v1${path}`,{method,credentials:'include',headers:{'Accept':'application/json',...(data?{'Content-Type':'application/json'}:{}),...(method!=='GET'?{'X-Requested-With':'dcprime-finance'}:{})},...(data?{body:JSON.stringify(data)}:{}),signal:controller.signal},{key:`${method}:${path.split('?')[0]}`});
    if(!response.ok){const failure=await readApiFailure(response,'Finance');throw new FinanceApiError(failure.message,{status:response.status,code:failure.code,retryAfterSeconds:failure.retryAfterSeconds});}
    return response.json().catch(()=>({}));
  }catch(error){
    if(error instanceof FinanceApiError)throw error;
    if(error instanceof AvailabilityError)throw new FinanceApiError(error.message,error);
    throw new FinanceApiError(error.name==='AbortError'?'Finance request timed out. Please try again shortly.':'Finance is temporarily unavailable. Please try again shortly.',{code:error.name==='AbortError'?'REQUEST_TIMEOUT':'SERVER_UNAVAILABLE',retryAfterSeconds:30});
  }finally{clearTimeout(timer);}
}
export function api(path,{method='GET',data,timeoutMs=60000}={}) {
  const options={method:method.toUpperCase(),data,timeoutMs};
  if(options.method!=='GET'){
    outstandingGets.clear();
    return send(path,options);
  }
  const key=`${timeoutMs}:${path}`;
  if(outstandingGets.has(key))return outstandingGets.get(key);
  const request=send(path,options).finally(()=>{if(outstandingGets.get(key)===request)outstandingGets.delete(key);});
  outstandingGets.set(key,request);
  return request;
}
export const request=(path,method='GET',data)=>api(path,{method,data});
