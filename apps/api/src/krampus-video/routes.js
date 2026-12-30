import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {krampusRoomId} from "../krampus-power.js";
import {cameras,cutoff,views} from "./recorder.js";
import {markTime,radius,ranges,remux} from "./media.js";

const handle=fn=>(req,res,next)=>{
  res.set("Cache-Control","private, no-store");
  fn(req,res,next).catch(next);
};
const range=z.object({
  from:z.coerce.number().int().positive(),
  to:z.coerce.number().int().positive()
}).strict().refine(({from,to})=>to>from && to-from<=radius*2);

export function registerMomentRoutes({app,db,auth,permit,allowedRoom,cameraAllowed,audit,recorder}){
  const base="/krampus/sessions/:id/moments";
  const staff=[auth,permit("sessions:read"),permit("cameras:read"),handle(async(req,res,next)=>{
    if(!["OWNER","ADMIN","OPERATOR"].includes(req.user.role) || !await allowedRoom(req,krampusRoomId))
      return res.sendStatus(403);
    if(!z.string().uuid().safeParse(req.params.id).success)return res.sendStatus(404);
    const {rows:[game]}=await db.query(`SELECT id,started_at,ended_at,status FROM sessions
      WHERE id=$1 AND room_id=$2 AND started_at IS NOT NULL AND status IN ('RUNNING','PAUSED','FINISHED')`,
      [req.params.id,krampusRoomId]);
    if(!game)return res.sendStatus(404);
    res.locals.game=game;
    next();
  })];

  app.get(base,...staff,handle(async(req,res)=>{
    const game=res.locals.game;
    if(game.status!=="FINISHED")return res.json(recorder.status(game.id));
    if(!game.ended_at)return res.sendStatus(404);
    const sources=await cameras(db);
    const result={pending:recorder.enabled && Date.now()<+game.ended_at+50000};
    for(const view of views){
      const camera=sources[view];
      result[view]=camera && await cameraAllowed(req,camera.id)
        ? await ranges(path.join(recorder.root,game.id,camera.id),cutoff()) : [];
    }
    res.json(result);
  }));

  app.post(base,...staff,permit("sessions:manage"),handle(async(req,res)=>{
    const game=res.locals.game;
    if(game.status!=="RUNNING")return res.status(409).json({error:"SESSION_NOT_RUNNING"});
    const state=recorder.status(game.id);
    if(!state.enabled || !views.some(v=>state[v].online))return res.status(503).json({error:"NO_VIDEO"});
    // Serialize the marker with FINISH. A stale browser cannot mark the next group.
    const {rows:[event]}=await db.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,request_id)
      SELECT $1,'krampus.moment','session',id::text,$2 FROM sessions
      WHERE id=$3 AND room_id=$4 AND status='RUNNING' AND ended_at IS NULL AND started_at<=now()
      FOR UPDATE RETURNING created_at`,[req.user.sub,crypto.randomUUID(),game.id,krampusRoomId]);
    if(!event)return res.status(409).json({error:"SESSION_NOT_RUNNING"});
    res.status(202).json({at:event.created_at});
  }));

  app.get(base+"/:view",...staff,handle(async(req,res)=>{
    const game=res.locals.game,view=req.params.view;
    if(game.status!=="FINISHED"||!game.ended_at||!views.includes(view))return res.sendStatus(404);
    const input=range.safeParse(req.query);
    if(!input.success)return res.sendStatus(400);
    const {from,to}=input.data;
    if(from<cutoff()||from<Math.floor(+game.started_at/1000)||to>markTime(game.ended_at)+radius)
      return res.sendStatus(404);
    const camera=(await cameras(db))[view];
    if(!camera||!await cameraAllowed(req,camera.id))return res.sendStatus(403);
    const dir=path.join(recorder.root,game.id,camera.id);
    const spans=await ranges(dir,cutoff());
    if(!spans.some(([a,b])=>a<=from && to<=b))return res.sendStatus(404);
    await sendClip(res,dir,from,to,async()=>{
      await audit(req,"krampus.video.view","session",game.id,null,{view,from,to});
      return true;
    });
  }));
}


// Reserve capacity for staff. Check guest access again after preparing the MP4.
let inFlight=0;
export async function sendClip(res,dir,from,to,authorize,guest=false){
  if(inFlight>=(guest?3:6))return res.sendStatus(429);
  inFlight++;
  const out=path.join(dir,"clip-"+crypto.randomUUID()+".mp4");
  try{
    await remux(dir,from,to,out);
    if(res.destroyed)return;
    if(!await authorize())return res.sendStatus(404);
    res.type("video/mp4");
    await new Promise(resolve=>res.sendFile(out,{cacheControl:false,lastModified:false},error=>{
      if(error && !res.destroyed){
        if(!res.headersSent)res.sendStatus(500);
        else res.destroy();
      }
      resolve();
    }));
  }finally{
    inFlight--;
    await fs.rm(out,{force:true});
  }
}
