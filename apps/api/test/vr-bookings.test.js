import test from "node:test";
import assert from "node:assert/strict";
import {bookingRef,bookingKey,bookedLaunch,verifyBooking,sessionIdOf} from "../src/vr-bookings.js";
import {parseCommand} from "../src/vr-commands.js";
import {randomUUID} from "node:crypto";

const clubId="a".repeat(26);
const ref={source:"ttg",id:"visit1",clubId,date:"2026-12-12"};
test("booking links are scoped to a venue, stable across calendar dates and exclude non-VR reservations",async()=>{
  assert.equal(bookingKey(ref),bookingKey({...ref,date:"2026-12-13"}));
  assert.notEqual(bookingKey(ref),bookingKey({...ref,clubId:"b".repeat(26)}));
  assert.ok(!bookingRef.safeParse({...ref,customer:"not part of launch"}).success);
  const verify=(patch={},site=clubId)=>verifyBooking(null,{external_id:site},ref,async()=>[
    {externalId:ref.id,start:{date:ref.date},productName:"VR",status:{id:"reserved"},...patch}
  ],zoneName=>({zoneName}));
  assert.equal(await verify(),true);
  assert.equal(await verify({},"b".repeat(26)),false);
  for(const patch of [{productName:"Krampus"},{externalId:"other"},{status:{id:"cancelled"}}])assert.equal(await verify(patch),false);
});
test("manual commands cannot carry booking refs, native creation retains them",()=>{
  const cmd={nonce:randomUUID(),action:"create",confirmed:true,game:"6",mode:"trial",minutes:60,stations:["SP08"],
    language:"de",languages:{SP08:"de"},booking:ref,revision:"a".repeat(64)};
  const fields={languages:true,mode:true};
  assert.throws(()=>parseCommand(cmd,{create:{fields}}),/INVALID/);
  assert.deepEqual(parseCommand(cmd,{create:{native:true,fields}}).booking,ref);
});
test("booking launches only write launch history and never resend on timeout or duplicate",async()=>{
  const cmd={nonce:randomUUID(),booking:ref,game:"6",stations:["SP08"],mode:"trial",minutes:60};
  for(const [reason,state] of [["REJECTED","REJECTED"],["timeout","UNKNOWN"]]){
    const writes=[];
    const db={query:async(sql,args)=>{assert.match(sql,/^(INSERT INTO|UPDATE) vr_booking_launches/);writes.push(args);return {rowCount:1};}};
    let calls=0;
    await assert.rejects(bookedLaunch(db,cmd,"loc","user","Game",async()=>{calls++;throw Error(reason);}));
    assert.equal(calls,1);
    assert.deepEqual(writes[1],[cmd.nonce,state]);
  }
  let sent=false;
  await assert.rejects(bookedLaunch({query:async()=>({rowCount:0})},cmd,"loc","user","Game",()=>sent=true),/CHANGED/);
  assert.equal(sent,false);
  assert.equal(sessionIdOf({response:{id:"abc"}}),"abc");
  const arviId="{"+randomUUID().toUpperCase()+"}";
  assert.equal(sessionIdOf({response:{id:arviId}}),arviId);
  assert.equal(sessionIdOf({response:true}),null);
});
