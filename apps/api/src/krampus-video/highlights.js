import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { cameras, cutoff, retentionSeconds, views } from "./recorder.js";
import { radius, ranges } from "./media.js";
import { sendClip } from "./routes.js";

const stamp = z.number().int().positive().safe();
const choice = z.object({
  view:z.enum(views), second:stamp, from:stamp, to:stamp
}).strict().refine(c=>c.to>c.from && c.from>=c.second-radius && c.to<=c.second+radius);
const stored = z.object({
  id:z.string().uuid(),cameraId:z.string().uuid(),at:z.number().int().nonnegative(),
  clip:choice
}).strict();
const token = z.string().regex(/^[\w-]{43}$/);
const key = c=>[c.view,c.from,c.to].join("/");
const selection=z.array(choice).max(12).refine(items=>new Set(items.map(key)).size===items.length);
export const videoFields = {
  clips:selection.default([]),
  videoConsent:z.boolean().default(false)
};
export const consentGranted = v=>!v.clips.length || v.videoConsent;
export const editVideos = z.object({token,version:z.string().uuid().nullable(),...videoFields,clips:selection})
  .strict().refine(consentGranted);
export const videoRequest = z.object({token,id:z.string().uuid()}).strict();

function readClips(result){
  const clips=z.array(stored).max(12).safeParse(result._videos?.items);
  return clips.success ? clips.data : [];
}

// Never spread the private recording references into a guest response.
export function splitResult({_videos,...result}){
  return {result,version:_videos?.version??null,clips:readClips({_videos}).map(item=>item.clip)};
}

const withinGame = (game,clip)=>clip.from>=Math.ceil(+game.started_at/1000)
  && clip.to<=Math.floor(+game.ended_at/1000) && clip.from>=cutoff();

async function archive({db,recorder},game,viewsNeeded){
  if(!recorder?.root)return {};
  const sources=await cameras(db);
  const available={};
  for(const view of new Set(viewsNeeded)){
    const camera=sources[view];
    if(!camera)continue;
    const dir=path.join(recorder.root,game.id,camera.id);
    available[view]={cameraId:camera.id,dir,spans:await ranges(dir,cutoff())};
  }
  return available;
}
const contains=(source,clip)=>source?.spans.some(([a,b])=>a<=clip.from && b>=clip.to);

export async function prepareSelection(deps,req,game,events,clips){
  const items=[];
  if(clips.length){
    const files=await archive(deps,game,clips.map(c=>c.view));
    for(const clip of clips){
      const event=events.find(e=>e.videoSecond===clip.second);
      const source=files[clip.view];
      if(!event || !withinGame(game,clip) || !contains(source,clip)
        || !await deps.cameraAllowed(req,source.cameraId))return null;
      items.push({id:crypto.randomUUID(),cameraId:source.cameraId,at:event.at,clip});
    }
  }
  return {version:crypto.randomUUID(),items};
}

export async function guestVideos(deps,game){
  const items=readClips(game.result).filter(item=>withinGame(game,item.clip));
  if(!items.length)return [];
  const files=await archive(deps,game,items.map(item=>item.clip.view));
  return items.filter(({clip,cameraId})=>files[clip.view]?.cameraId===cameraId && contains(files[clip.view],clip))
    .sort((a,b)=>a.clip.from-b.clip.from)
    .map(({id,at,clip})=>({
      id,at,angle:clip.view==="door"?1:2,duration:clip.to-clip.from,
      expires:new Date((clip.from+retentionSeconds)*1000)
    }));
}

// The client can name only one opaque item on this exact, still-active QR.
// No camera, time range, file name or session identifier comes from the guest.
export async function playGuestVideo(deps,res,game,id,stillPublished){
  const item=readClips(game.result).find(v=>v.id===id);
  if(!item||!withinGame(game,item.clip))return res.sendStatus(404);
  const {clip,cameraId}=item;
  const source=(await archive(deps,game,[clip.view]))[clip.view];
  if(source?.cameraId!==cameraId || !contains(source,clip))return res.sendStatus(404);
  return sendClip(res,source.dir,clip.from,clip.to,async()=>
    withinGame(game,clip) && await stillPublished(game.result._videos.version),true);
}
