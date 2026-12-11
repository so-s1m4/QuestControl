import {tableItems} from "./krampus-table.js";
import {sensorValue} from "./krampus-sensor-hints.js";

// Store only observations with lasting significance. Table occupancy, plate position
// and lid switches still describe the current physical state.
const actions=[
  ["pulledRope","rope",1],["activatedMask","mask",1],
  ["triggeredTooth","bearItem",1],["reachedTileThreshold","puzzle15","triggered"]
];

export async function observeKrampus(db,roomId,sessionId,sample){
  const events=[];
  const now=Date.now();
  const measured=Date.parse(sample?.result?.updatedAt);
  if(sensorValue(sample,"game")===1 && Number.isFinite(measured) && measured<=now+1000 && now-measured<=4000){
    const readings={};
    for(const key of Object.keys(sample.result.values??{})){
      const value=/^table[0-4]$/.test(key)&&Number(key.slice(5))<tableItems.length?sample.result.values[key]:sensorValue(sample,key);
      if(value!=null)readings[key]=value;
    }
    await db.query(`INSERT INTO krampus_sensor_state(session_id,measured_at,readings)
      SELECT id,$3,$4::jsonb FROM sessions WHERE id=$1 AND room_id=$2 AND status='RUNNING' AND started_at<=$3
      ON CONFLICT(session_id) DO UPDATE SET measured_at=excluded.measured_at,readings=krampus_sensor_state.readings||excluded.readings
      WHERE excluded.measured_at>krampus_sensor_state.measured_at`,[sessionId,roomId,new Date(measured),JSON.stringify(readings)]);
    for(const [action,key,value] of actions){
      if(sensorValue(sample,key)===value)events.push([action,measured]);
    }
    const age=sample.result.values?.ropePullAgeMs;
    if(Number.isInteger(age)&&age>=0&&age<86400000)events.push(["pulledRope",measured-age]);
  }
  if(events.length){
    await db.query(`INSERT INTO krampus_radio_action(session_id,action,observed_at)
      SELECT s.id,e.action,min(e.observed_at) FROM sessions s
      JOIN rooms r ON r.id=s.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
      CROSS JOIN unnest($3::text[],$4::timestamptz[]) AS e(action,observed_at)
      WHERE s.id=$1 AND s.room_id=$2 AND s.status='RUNNING' AND e.observed_at>=s.started_at
      GROUP BY s.id,e.action ON CONFLICT(session_id,action) DO NOTHING`,
      [sessionId,roomId,events.map(e=>e[0]),events.map(e=>new Date(e[1]))]);
  }
}

export function startKrampusObserver(db,request){
  let polling=false;
  let rooms=[];
  let refreshAt=0;
  async function poll(){
    if(polling)return;
    polling=true;
    try{
      if(Date.now()>=refreshAt){
        const {rows}=await db.query(`SELECT s.id,s.room_id FROM sessions s JOIN rooms r ON r.id=s.room_id
        JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
        JOIN krampus_radio_book b ON b.game_id=s.game_id WHERE s.status='RUNNING'
        AND EXISTS(SELECT 1 FROM devices d WHERE d.room_id=s.room_id AND d.agent_id IS NOT NULL AND d.last_seen>now()-interval '90 seconds')`);
        rooms=rows;refreshAt=Date.now()+3000;
      }
      await Promise.all(rooms.map(async s=>observeKrampus(db,s.room_id,s.id,await request(s.room_id,"krampus",{operation:"sensors"}))));
    }catch(error){console.error("Krampus sensor observation:",error.message);}
    finally{polling=false;}
  }
  const timer=setInterval(poll,750);
  timer.unref();
  return timer;
}
