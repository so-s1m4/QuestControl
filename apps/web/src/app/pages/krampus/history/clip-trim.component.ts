import { Component, OnInit, computed, input, output, signal } from "@angular/core";
import { Clip, clock } from "./models";
import type { Piece } from "./moment-player.component";

type View=Clip["view"];
type Range={from:number;to:number};
export const clipKey=(c:Clip)=>[c.view,c.from,c.to].join("/");
const clamp=(v:number,a:number,b:number)=>Math.min(b,Math.max(a,v));

@Component({
  selector:"app-clip-trim",standalone:true,
  templateUrl:"./clip-trim.component.html",styleUrl:"./clip-trim.component.css"
})
export class ClipTrimComponent implements OnInit {
  pieces=input.required<Record<View,Piece[]>>();
  second=input.required<number>();
  start=input.required<number>();
  position=input.required<number>();
  playing=input.required<boolean>();
  clips=input.required<Clip[]>();
  original=input<Clip>();
  move=output<number>();
  play=output<Range>();
  picked=output<Clip[]>();
  views:View[]=["door","table"];
  from=signal(0);
  to=signal(1);
  bounds=computed(()=>{
    const parts=this.views.flatMap(v=>this.pieces()[v]);
    return {from:Math.min(...parts.map(p=>p.from)),to:Math.max(...parts.map(p=>p.to))};
  });
  time=(offset:number)=>clock(Math.max(0,this.second()-this.start()+Math.round(offset)));
  percent=(v:number)=>100*(v-this.bounds().from)/(this.bounds().to-this.bounds().from);
  name=(view:View)=>view==="door"?"Gitter":"Bear";

  ngOnInit(){
    const c=this.original();
    this.from.set(c?c.from-this.second():this.bounds().from);
    this.to.set(c?c.to-this.second():this.bounds().to);
  }
  reset(){
    this.from.set(this.bounds().from);
    this.to.set(this.bounds().to);
    this.move.emit(this.from());
  }
  setEdge(edge:"from"|"to",value:number){
    if(edge==="from"){
      this.from.set(clamp(Math.round(value),this.bounds().from,this.to()-1));
      this.move.emit(this.from());
    }else{
      this.to.set(clamp(Math.round(value),this.from()+1,this.bounds().to));
      // The end is exclusive. Show the final included frame.
      this.move.emit(this.to()-.09);
    }
    return this[edge]();
  }
  scrub(value:number){
    this.move.emit(Math.min(value,this.bounds().to-.09));
  }
  private clip(view:View):Clip{
    const second=this.second();
    return {view,second,from:second+this.from(),to:second+this.to()};
  }
  private source(view:View){
    return this.pieces()[view].find(p=>p.from<=this.from()&&p.to>=this.to()&&!p.failed);
  }
  private duplicate(view:View){
    const key=clipKey(this.clip(view));
    return this.clips().some(c=>c!==this.original()&&clipKey(c)===key);
  }
  canPick(view:View){
    return !!this.source(view)?.ready && !this.duplicate(view);
  }
  status(view:View){
    if(!this.pieces()[view].length)return "Нет записи";
    if(!this.source(view))return "Выберите участок без пропусков";
    if(this.duplicate(view))return "Уже в подборке";
    if(!this.source(view)?.ready)return "Откройте начало фрагмента";
    return "";
  }
  pick(views:View[]){
    const original=this.original();
    const next=this.clips().filter(c=>c!==original);
    if(next.length+views.length>12||!views.every(v=>this.canPick(v)))return;
    if(original){
      next.splice(this.clips().indexOf(original),0,this.clip(original.view));
    }else next.push(...views.map(v=>this.clip(v)));
    this.picked.emit(next);
  }
}
