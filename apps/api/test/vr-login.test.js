import test from "node:test";
import assert from "node:assert/strict";
import {registerVrLogin,vrLogin} from "../src/vr-login.js";

const user={email:"test@example.org",password:"testing-password"};
function setup(){
  let stored,attempts=0,deny=false;
  const cache=new Map();
  const db={async query(sql,args){
    if(sql.startsWith("SELECT"))return {rows:stored?[{encrypted_value:stored}]:[]};
    stored=sql.startsWith("DELETE")?undefined:args[1];
  }};
  const redis={
    get:k=>cache.get(k),exists:k=>cache.has(k),del:(...keys)=>keys.forEach(k=>cache.delete(k)),
    setex:(k,ttl,v)=>cache.set(k,v),set:(k,v,...opts)=>opts.includes("NX")&&cache.has(k)?null:cache.set(k,v)
  };
  const request=async(url,{body,headers,redirect})=>{
    assert.equal(redirect,"error");
    if(url.pathname==="/webadmin/v1/login"){
      attempts++;
      assert.equal(body.get("username"),user.email);
      assert.match(body.get("password"),/^[a-f0-9]{32}$/);
      assert.equal(body.get("crypt"),"true");
      return Response.json({success:!deny,response:{id:"uid",session:"sid"}});
    }
    assert.equal(url.pathname,"/webadmin/v1/instances");
    assert.equal(headers.vrp_session,"sid");
    return Response.json({response:[]});
  };
  const login=vrLogin({db,redis,deviceUrl:"https://stub.invalid",request,
    encrypt:value=>{assert.ok(!JSON.stringify(value).includes(user.password));return Buffer.from(JSON.stringify(value));},
    decrypt:b=>JSON.parse(b.toString())});
  return {login,attempts:()=>attempts,deny:()=>deny=true};
}
test("checks access before saving, shares refresh, removes saved login",async()=>{
  const {login,attempts}=setup();
  assert.equal(await login.current(),null);
  const info={configured:true,email:user.email,connected:true};
  assert.deepEqual(await login.save(user,"owner"),info);
  assert.deepEqual(await login.status(),info);
  await login.expire((await login.current()).sessionId);
  await Promise.all([login.current(),login.current()]);
  assert.equal(attempts(),2);
  await login.remove();
  assert.equal(await login.current(),null);
});
test("failed replacement keeps the old session and rejected refresh stops retries",async()=>{
  const {login,deny,attempts}=setup();
  await assert.rejects(login.save({}),/INVALID/);
  await login.save(user,"owner");
  const original=await login.current();
  deny();
  await assert.rejects(login.save({...user,password:"wrong"}),/LOGIN/);
  assert.deepEqual(await login.current(),original);
  await login.expire(original.sessionId);
  await assert.rejects(login.current(),/LOGIN/);
  await assert.rejects(login.current(),/LOGIN/);
  assert.equal(attempts(),3);
});
test("owner only, no secrets in status or audit metadata",async()=>{
  const routes={},app={},events=[];
  for(const method of ["get","put","delete"])app[method]=(path,auth,handler)=>routes[method]=handler;
  registerVrLogin(app,{login:setup().login,isOwner:r=>r.owner,audit:(_, ...data)=>events.push(data)});
  const res={set(){},sendStatus:s=>s,json:data=>data};
  for(const route of Object.values(routes))assert.equal(await route({},res),403);
  await routes.put({owner:true,user:{sub:"owner"},body:user},res);
  assert.deepEqual(events,[["arvi.put","settings",null,null,{configured:true}]]);
});
