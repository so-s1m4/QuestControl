export type Moment = {
  at:number;videoSecond:number;
  kind:"game"|"manual"|"manualHint"|"hintCorrection"|"stage"|"command"|"question"|"reply"|"hint"|"repeat"|"interrupted"|"sensor";
  label:string;
  interval?:number;average?:number;samples?:number;
  readings?:Record<string,string|number>;
};
export type TeamResult = {
  team:string; players:number; day:string; escaped:boolean; duration:number; limit:number|null;
  hints:number; milestones:number[]; badges:("survivor"|"brave"|"independent"|"fast")[];
};
export type Clip = {view:"door"|"table";second:number;from:number;to:number};
export type GuestVideo = {id:string;angle:1|2;at:number;duration:number;expires:string};
export type GuestResult = TeamResult & {
  videos?:GuestVideo[];
  photo:string|null; expires:string; comparison:{total:number;percent:number}|null;
};
export type Share = {token:string;expires:string;result:TeamResult;clips:Clip[];version:string|null};
export type Replay = {
  videoWindow?:[number,number];
  day:string;duration:number;players:number;limit:number|null;hints:number;events:Moment[];share:Share|null;
};
export function clock(seconds:number) {
  return [Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,"0")).join(":");
}
