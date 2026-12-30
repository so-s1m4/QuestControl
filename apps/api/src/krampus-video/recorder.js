import fs from "node:fs/promises";
import path from "node:path";
import {krampusRoomId} from "../krampus-power.js";
import {CameraFeed,markTime,radius,relayUrl} from "./media.js";

export const views=["door","table"];
// Keep the existing archive and camera ACL IDs. These are not stream URLs.
const names={door:"Krampus Door",table:"Krampus Table"};
export const entities=Object.freeze({door:"camera.gitter",table:"camera.bear"});

export async function cameraAuthorization(db,decryptSetting){
  const {rows:[row]}=await db.query(`SELECT a.encrypted_value,r.location_id FROM app_settings a
    JOIN rooms r ON r.id=$1 WHERE a.key='ha_camera_streams'`,[krampusRoomId]);
  const config=row && decryptSetting(row.encrypted_value);
  if(!config?.secret || !row.location_id || config.locationId!==row.location_id)
    throw Error("Home Assistant is not configured for Krampus");
  return "Bearer "+config.secret;
}
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const now=()=>Math.floor(Date.now()/1000);
export const retentionSeconds=7*86400;
export const cutoff=()=>now()-retentionSeconds;

export async function cameras(db){
  const {rows}=await db.query(`SELECT id,name,stream_key FROM cameras
    WHERE room_id=$1 AND archived_at IS NULL AND provider='RTSP'
      AND name IN ('Krampus Door','Krampus Table')`,[krampusRoomId]);
  const result={};
  for(const view of views){
    const hits=rows.filter(c=>c.name===names[view]);
    if(hits.length===1)result[view]=hits[0];
  }
  return result;
}

// Read committed events instead of recording in the command/agent handlers.
// Re-reading recent events is intentional: retries and concurrent workers must
// never cause an extra physical room command or duplicate a video segment.
export async function recentMarks(db,game){
  const {rows}=await db.query(`
    SELECT DISTINCT at FROM (
      SELECT observed_at AS at FROM krampus_radio_action WHERE session_id=$1
      UNION ALL SELECT measured_at FROM krampus_sensor_event WHERE session_id=$1 AND before_value IS NOT NULL
      UNION ALL SELECT received_at FROM krampus_radio_utterance WHERE session_id=$1
      UNION ALL SELECT started_at FROM krampus_radio_draft WHERE session_id=$1 AND started_at IS NOT NULL
      UNION ALL SELECT created_at FROM audit_logs WHERE created_at>=now()-interval '90 seconds' AND (
        (entity_type='room' AND entity_id=$2 AND action IN ('krampus.command','krampus.sound'))
        OR (entity_type='session' AND entity_id=$3 AND action IN ('krampus.moment','krampus.hint.add','session.pause','session.resume')))
    ) events WHERE at BETWEEN greatest($4::timestamptz,now()-interval '90 seconds') AND coalesce($5::timestamptz,now())`,
    [game.id,krampusRoomId,game.id,game.started_at,game.ended_at]);
  return [...new Set(rows.map(r=>markTime(r.at)))];
}

export class MomentRecorder {
  constructor({db,root,relay,enabled,decryptSetting}){
    this.db=db;
    this.root=path.resolve(root);
    this.relay=relay;
    if(!relay)this.authorize=()=>cameraAuthorization(db,decryptSetting);
    this.enabled=enabled;
    this.feeds=new Map();
    this.nextCleanup=0;
    this.problem=null;
  }

  status(id){
    const result={enabled:this.enabled,problem:this.problem};
    for(const view of views){
      const feed=this.game===id && this.feeds.get(view);
      result[view]=feed?feed.status():{online:false,buffer:0};
    }
    return result;
  }

  async disconnect(){
    const feeds=[...this.feeds.values()];
    this.feeds.clear();
    this.game=null;
    await Promise.all(feeds.map(feed=>feed.close()));
  }

  async tick(){
    if(now()>=this.nextCleanup){
      this.nextCleanup=now()+600;
      await this.cleanup();
    }
    if(!this.enabled)return;
    const {rows:[game]}=await this.db.query(`
      SELECT id,started_at,ended_at,status FROM sessions
      WHERE room_id=$1 AND started_at BETWEEN now()-interval '6 hours' AND now()
        AND ((status IN ('RUNNING','PAUSED') AND ended_at IS NULL) OR
          (status='FINISHED' AND ended_at>=now()-interval '50 seconds'))
      ORDER BY started_at DESC LIMIT 1`,[krampusRoomId]);
    if(this.game!==game?.id && this.feeds.size){
      const {rows:[previous]}=await this.db.query(`SELECT id,started_at,ended_at FROM sessions
        WHERE id=$1 AND room_id=$2 AND status='FINISHED' AND ended_at>=now()-interval '50 seconds'`,
        [this.game,krampusRoomId]);
      if(previous){
        const marks=await recentMarks(this.db,previous);
        await Promise.all([...this.feeds.values()].map(feed=>feed.refresh(marks,false)));
      }
      await this.disconnect();
    }
    if(!game){this.problem=null;return;}
    const markers=await recentMarks(this.db,game);
    // Let pending post-roll finish, but never start a new capture for an
    // edited historical record. A new live session supersedes any tail.
    if(game.status==="FINISHED" && (this.game!==game.id || !markers.some(at=>at+radius+2>=now()))){
      if(this.feeds.size)await this.disconnect();
      return;
    }
    const disk=await fs.statfs(this.root);
    if(disk.bavail*disk.bsize<2*1024**3){
      this.problem="space";
      await this.disconnect();
      return;
    }
    this.game=game.id;
    this.problem=null;
    const sources=await cameras(this.db);
    for(const view of views){
      const camera=sources[view];
      let feed=this.feeds.get(view);
      let url;
      try{if(camera)url=this.relay?relayUrl(this.relay,camera.stream_key):entities[view];}catch{this.problem="source";}
      if(feed && (!url || feed.url!==url || feed.cameraId!==camera.id)){
        await feed.close();
        this.feeds.delete(view);
        feed=null;
      }
      if(!url)continue;
      if(!feed){
        feed=new CameraFeed(path.join(this.root,game.id,camera.id),url,this.authorize);
        feed.cameraId=camera.id;
        this.feeds.set(view,feed);
      }
      await feed.refresh(markers,true);
    }
  }

  async cleanup(){
    if(this.enabled)await fs.mkdir(this.root,{recursive:true,mode:0o700});
    const games=await fs.readdir(this.root,{withFileTypes:true}).catch(e=>{if(e.code==="ENOENT")return [];throw e;});
    for(const entry of games){
      if(!entry.isDirectory()||!uuid.test(entry.name))continue;
      const base=path.join(this.root,entry.name);
      const {rows:[game]}=await this.db.query(`SELECT id FROM sessions WHERE id=$1 AND room_id=$2
        AND status IN ('RUNNING','PAUSED','FINISHED')`,[entry.name,krampusRoomId]);
      const purge=!game && entry.name!==this.game;
      for(const folder of await fs.readdir(base,{withFileTypes:true})){
        if(!folder.isDirectory() || !uuid.test(folder.name))continue;
        const dir=path.join(base,folder.name);
        for(const file of await fs.readdir(dir)){
          const full=path.join(dir,file);
          if(/^\d{10}\.ts$/.test(file) && (purge||Number(file.slice(0,-3))<cutoff()))await fs.rm(full,{force:true});
          if(/^live-/.test(file) && ![...this.feeds.values()].some(f=>f.scratch===full))
            await fs.rm(full,{recursive:true,force:true});
          if(/^clip-.*\.mp4(\.txt)?$/.test(file) && (await fs.stat(full).catch(()=>null))?.mtimeMs<Date.now()-300000)
            await fs.rm(full,{force:true});
        }
        if(entry.name!==this.game)await fs.rmdir(dir).catch(()=>{});
      }
      if(entry.name!==this.game)await fs.rmdir(base).catch(()=>{});
    }
  }

  start(){
    // Fail closed on a prolonged database outage, even while a query is pending.
    let lastPoll=Date.now();
    const watchdog=setInterval(()=>{
      if(Date.now()-lastPoll>20000){
        for(const feed of this.feeds.values())feed.child?.kill("SIGKILL");
      }
    },5000);
    watchdog.unref();
    const poll=async()=>{
      try{await this.tick();}
      catch(error){
        this.problem="recorder";
        await this.disconnect().catch(()=>{});
        console.error("Krampus recorder",error.code||error.name);
      }
      lastPoll=Date.now();
      setTimeout(poll,this.enabled?1000:600000).unref();
    };
    void poll();
  }
}
