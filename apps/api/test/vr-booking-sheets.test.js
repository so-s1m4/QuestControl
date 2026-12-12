import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {sheetRecord,sendSheetRecord,sheetLaunches} from "../src/vr-booking-sheets.js";
import {PGlite} from "@electric-sql/pglite";

const payload={type:"session.recorded",sessionId:"session-id",bookingId:"booking-id",date:"2026-12-12",
  game:"Default",players:4,total:100,onlineAmount:100,price:30,discountAmount:20,promoCode:"X",discountReason:"promo"};
const launches=["Game A","Game B","Game B","Game C"].map((game_name,i)=>({
  game_name,stations:["SP06","SP07","SP08","SP09"],nonce:"nonce-"+i,minutes:20,start_time:"14:"+15*i,duration_seconds:i?900:null
}));

test("the Apps Script writes four games with one payment after partial sync, retry and rollback",async()=>{
  const rows=[],meta=new Map();
  let cash=0;
  const sheet={getLastRow:()=>rows.length,getLastColumn:()=>19,getMaxRows:()=>100,getMaxColumns:()=>19,
    deleteRow:r=>rows.splice(r-1,1),
    getRange:(r,c,h,w)=>({
      copyTo(){},setNumberFormat(){},setValues:([cells])=>rows[r-1]=cells,
      getDisplayValues:()=>rows.slice(r-1,r-1+h).map(row=>row.slice(c-1,c-1+w))
    })};
  const ctx=vm.createContext({SpreadsheetApp:{openById:()=>({getSheetByName:()=>sheet}),CopyPasteType:{}},
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>meta.get(k),setProperty:(k,v)=>meta.set(k,v),deleteProperty:k=>meta.delete(k)})}});
  vm.runInContext(await readFile(new URL("../../../integrations/google-sheets/Code.gs",import.meta.url),"utf8"),ctx);
  Object.assign(ctx,{json_:v=>v,helperColumn_:()=>19,findInsertRow_:()=>rows.length+1,findKasseRow_:()=>1,
    writeRecordId_:(_,r,s,b)=>rows[r-1][18]=ctx.qcId_(s,b),
    addPaymentToKasse_:(_,date,amount)=>{cash+=amount;return {amount}}});
  let fail=true;
  const send=async(_,row)=>{
    if(fail&&rows.length===2)throw Error("offline");
    const result=row.type==="session.recorded"?ctx.recordSession_(row):ctx.rollbackSession_(row);
    if(!result.ok)throw Error("Sheets:"+result.error);
    return {configured:true,...result};
  };
  const stored=JSON.parse(JSON.stringify(sheetRecord("club",payload,launches)));
  await assert.rejects(sendSheetRecord(stored,send),/offline/);
  fail=false;
  await sendSheetRecord(stored,send);
  await sendSheetRecord(stored,send);
  assert.deepEqual(rows.map(row=>row[1]),launches.map(g=>g.game_name));
  for(const col of [5,11])assert.deepEqual(rows.map(row=>row[col]),[100,0,0,0]);
  assert.deepEqual(rows.map(row=>row[6]),[20,0,0,0]);
  assert.deepEqual(rows.map(row=>row[14]),[20,15,15,15]);
  assert.equal(cash,100);
  await sendSheetRecord(stored,send,true);
  assert.equal(rows.length,0);
  assert.equal(cash,0);
  assert.deepEqual(sheetRecord("club",payload,[]),{clubId:"club",payload});
});

test("only accepted games of this booking are included in local time",async()=>{
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE locations(id uuid PRIMARY KEY);CREATE TABLE users(id uuid PRIMARY KEY);
      INSERT INTO locations VALUES ('00000000-0000-4000-8000-000000000001');`);
    for(const name of ["018-vr-session-logs","086-vr-booking-launches"])
      await db.exec(await readFile(new URL("../../../infra/postgres/migrations/"+name+".sql",import.meta.url),"utf8"));
    await db.exec(`INSERT INTO vr_booking_launches(nonce,location_id,booking_key,game_id,game_name,stations,mode,minutes,state,requested_at)
      SELECT gen_random_uuid(),id,'ttg:club:'||b,'g',s,'{}','trial',15,s,'2026-12-12T10:00:00Z' FROM locations
      CROSS JOIN (VALUES ('booking-id'),('other')) bookings(b)
      CROSS JOIN (VALUES ('ACCEPTED'),('UNKNOWN'),('REJECTED'),('PENDING')) states(s)`);
    const rows=await sheetLaunches(db,{id:"00000000-0000-4000-8000-000000000001"},{...payload,clubId:"club"});
    assert.equal(rows.length,1);
    assert.equal(rows[0].start_time,"11:00");
    assert.equal(rows[0].game_name,"ACCEPTED");
  }finally{await db.close()}
});

for(const sizes of [[4,4],[3,3,2],[5,2,1],[1,1,1,1,1,1,1,1]]){
  test("split by players "+sizes.join("/")+" and keep repeat launches free",()=>{
    let station=6;
    const groups=sizes.map((n,i)=>({...launches[0],nonce:String(i),
      stations:Array.from({length:n},()=>"SP"+station++)}));
    const games=groups.concat(groups.map(g=>({...g,nonce:g.nonce+"-again"})));
    for(const cents of [10000,9999,1,0]){
      const stored=sheetRecord("club",{...payload,players:8,total:cents/100,onlineAmount:cents/100},games);
      const rows=[stored.payload,...stored.extraRows];
      assert.deepEqual(rows.map(r=>r.players),sizes.concat(sizes));
      for(const field of ["total","onlineAmount","discountAmount"]){
        const expected=field==="discountAmount"?2000:cents;
        const values=rows.map(r=>Math.round(r[field]*100));
        assert.equal(values.reduce((a,b)=>a+b),expected);
        sizes.forEach((n,i)=>assert.ok(Math.abs(values[i]-expected*n/8)<1));
        assert.ok(values.slice(sizes.length).every(n=>n===0));
      }
    }
  });
}

import {vrBookingPricing} from "../src/vr-booking-pricing.js";

test("booked slot overrides catalog price and late starts, 50% is split only once",()=>{
  const booking={size:8,start:{time:"10:00"},product:{price:35},order:{total_amount:160}};
  assert.equal(vrBookingPricing(booking,"","").pricePerPerson,20);
  booking.order.total_amount=80;
  booking.discount={type:"percentage",value:50};
  const pricing=vrBookingPricing(booking,"HALF","");
  assert.equal(pricing.pricePerPerson,20);
  assert.equal(pricing.discountAmount,80);
  const stored=sheetRecord("club",{...payload,...pricing,players:8,price:pricing.pricePerPerson,onlineAmount:pricing.total},[
    {...launches[0],stations:["1","2","3"]},{...launches[1],stations:["4","5","6"]},
    {...launches[2],stations:["7","8"]},{...launches[3],stations:["7","8"]}
  ]);
  const rows=[stored.payload,...stored.extraRows];
  for(const k of ["total","onlineAmount","discountAmount"])assert.deepEqual(rows.map(r=>r[k]),[30,30,20,0]);
  assert.deepEqual(rows.map(r=>r.promoCode),["HALF","HALF","HALF",""]);
  booking.order.discount_amount=75;
  assert.equal(vrBookingPricing(booking,"HALF","").discountAmount,75);
  booking.order={total_amount:0,discount_percent:100,price_per_person:20};
  assert.equal(vrBookingPricing(booking,"FREE","").discountAmount,160);
});
