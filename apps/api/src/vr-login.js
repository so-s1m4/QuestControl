import {createHash,randomUUID} from "node:crypto";
import {z} from "zod";

const input=z.object({email:z.string().trim().email().max(254),password:z.string().min(1).max(512)}).strict();
const setting="vr:sankt-poelten:login";
const hash=(algorithm,s)=>createHash(algorithm).update(s,"utf8").digest("hex");

// ARVI VRP 4.7 multipart login with crypt=true. Treat the derived value as a password.
function credential({email,password}){
  const digest=hash("sha256","JjJJ9zYCC575tek4iNIq"+password);
  return {email,token:hash("md5","jgI17k23TXdtzXX43IkD"+digest),revision:randomUUID()};
}

export function vrLogin({db,redis,encrypt,decrypt,deviceUrl,request=fetch}){
  const read=async()=>{
    const row=(await db.query("SELECT encrypted_value FROM app_settings WHERE key=$1",[setting])).rows[0];
    return row?decrypt(row.encrypted_value):null;
  };
  const key=c=>"vr-login:"+c.revision;
  let flight;
  async function connect(c){
    const body=new FormData();
    body.set("username",c.email);
    body.set("password",c.token);
    body.set("crypt","true");
    const send=(path,options)=>request(new URL("/webadmin/v1/"+path,deviceUrl),{
      ...options,redirect:"error",signal:AbortSignal.timeout(5500)
    });
    const res=await send("login",{method:"POST",body});
    if([401,403].includes(res.status))throw Error("LOGIN");
    if(!res.ok)throw Error("OFFLINE");
    const result=await res.json();
    const {id,session}=result?.response??{};
    if(!result?.success||!id||!session)throw Error("LOGIN");
    const headers={accept:"application/json",vrp_user:String(id),vrp_session:String(session),vrp_authorization:c.token};
    const check=await send("instances",{headers});
    if([401,403].includes(check.status))throw Error("LOGIN");
    if(!check.ok||!Array.isArray((await check.json())?.response))throw Error("OFFLINE");
    return headers;
  }
  async function save(body,user){
    const parsed=input.safeParse(body);
    if(!parsed.success)throw Error("INVALID");
    const c=credential(parsed.data);
    const headers=await connect(c);
    await redis.setex(key(c),28800,encrypt(headers).toString("base64"));
    await db.query(`INSERT INTO app_settings(key,encrypted_value,updated_by,updated_at) VALUES($1,$2,$3,now())
      ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value,updated_by=excluded.updated_by,updated_at=now()`,
      [setting,encrypt(c),user]);
    return {configured:true,email:c.email,connected:true};
  }
  async function current(){
    const c=await read();
    if(!c)return null;
    const k=key(c);
    const cached=await redis.get(k);
    if(cached)return {headers:decrypt(Buffer.from(cached,"base64")),sessionId:k};
    if(flight?.key===k)return flight.promise;
    const promise=(async()=>{
      if(!await redis.set(k+":cooldown","1","EX",60,"NX"))throw Error("LOGIN");
      const headers=await connect(c).catch(async error=>{
        // Pause automatic retries after rejection until the owner replaces the credential.
        if(error.message==="LOGIN")await redis.set(k+":cooldown","rejected");
        throw error;
      });
      await redis.setex(k,28800,encrypt(headers).toString("base64"));
      return {headers,sessionId:k};
    })();
    flight={key:k,promise};
    try{return await promise;}finally{if(flight?.promise===promise)flight=null;}
  }
  async function status(){
    const c=await read();
    return {configured:!!c,email:c?.email??"",connected:!!c&&!!await redis.exists(key(c))};
  }
  async function remove(){
    const c=await read();
    await db.query("DELETE FROM app_settings WHERE key=$1",[setting]);
    if(c)await redis.del(key(c),key(c)+":cooldown");
    return {configured:false,email:"",connected:false};
  }
  return {save,current,status,remove,expire:async id=>{
    if(id?.startsWith("vr-login:"))await redis.del(id);
  }};
}

export function registerVrLogin(app,{auth,isOwner,audit,login}){
  for(const method of ["get","put","delete"]){
    app[method]("/settings/arvi",auth,async(req,res)=>{
      res.set("cache-control","private, no-store");
      if(!isOwner(req))return res.sendStatus(403);
      try{
        const result=method==="get"?await login.status():method==="delete"?await login.remove():await login.save(req.body,req.user.sub);
        if(method!=="get")await audit(req,"arvi."+method,"settings",null,null,{configured:result.configured});
        res.json(result);
      }catch(e){
        const code=["LOGIN","INVALID"].includes(e.message)?e.message:"OFFLINE";
        res.status(code==="INVALID"?400:code==="LOGIN"?422:503).json({error:code});
      }
    });
  }
}
