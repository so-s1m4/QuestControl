import {Directive,ElementRef,Injectable,inject,signal,Input} from "@angular/core";
import {HttpClient} from "@angular/common/http";
import {firstValueFrom} from "rxjs";

export const vrBase="/api/vr/sankt-poelten";
export function teamColor(id:string){
  let h=0;
  for(const ch of id)h=(h*31+ch.charCodeAt(0))>>>0;
  return "hsl("+((h*137.508)%360)+" 78% 68%)";
}
@Injectable({providedIn:"root"})
export class VrOperator {
  private http=inject(HttpClient);
  hover=signal("");
  sound=signal(localStorage.getItem("vr.sound")!=="off");
  intervals=signal(localStorage.getItem("vr.intervals")??"10, 5, 1");
  private images=new Map<string,Promise<string>>();
  cover(id:string){
    let image=this.images.get(id);
    if(!image){
      image=firstValueFrom(this.http.get(vrBase+"/cover/"+encodeURIComponent(id),{responseType:"blob"}))
        .then(blob=>blob.type.startsWith("image/")?URL.createObjectURL(blob):"").catch(()=>"");
      this.images.set(id,image);
    }
    return image;
  }
  save(text:string,sound:boolean){
    const times=[...new Set(text.split(/[, ]+/).map(Number).filter(n=>Number.isInteger(n)&&n>0&&n<=180))].sort((a,b)=>a-b);
    this.intervals.set(times.join(", "));this.sound.set(sound);
    localStorage.setItem("vr.sound",sound?"on":"off");localStorage.setItem("vr.intervals",this.intervals());
    if(sound)this.beep();
  }
  alerts=signal<{id:string,name:string,label:string,done:boolean,site:string}[]>([]);
  private previous=new Map<string,number>();
  private missing=new Map<string,number>();
  private games=new Map<string,{name:string,locationId:string}>();
  private audio?:AudioContext;
  beep(){
    try{
      const ctx=this.audio??=new AudioContext();
      if(ctx.state==="suspended")void ctx.resume();
      const tone=ctx.createOscillator(),gain=ctx.createGain();
      tone.connect(gain);gain.connect(ctx.destination);
      gain.gain.setValueAtTime(.08,ctx.currentTime);gain.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.32);
      tone.frequency.value=740;tone.start();tone.stop(ctx.currentTime+.35);
    }catch{}
  }
  dismiss(id:string){this.alerts.update(rows=>rows.filter(r=>r.id!==id));}
  observe(rows:{kind:string,id:string,name:string,locationId:string,remaining:number|null}[]){
    const limits=this.intervals().split(",").map(Number).filter(n=>n>0).sort((a,b)=>a-b);
    const add=(id:string,label:string,done=false)=>{
      const game=this.games.get(id)!;
      this.dismiss(id);
      this.alerts.update(rows=>[...rows,{id,name:game.name,label,done,site:game.locationId}]);
    };
    for(const g of rows.filter(g=>g.kind==="vr")){
      this.games.set(g.id,g);this.missing.delete(g.id);
      if(g.remaining==null)continue;
      const prev=this.previous.get(g.id);
      this.previous.set(g.id,g.remaining);
      if(prev==null)continue;
      if(g.remaining>prev+3)this.dismiss(g.id);
      if(prev>0&&g.remaining===0)add(g.id,"Время вышло · проверьте игру");
      else{
        const n=limits.find(m=>prev>m*60&&g.remaining!<=m*60);
        if(n){add(g.id,"Осталось до "+n+" мин");if(n===limits[0]&&this.sound())this.beep();}
      }
    }
    for(const id of this.games.keys()){
      if(rows.some(g=>g.kind==="vr"&&g.id===id))continue;
      const misses=(this.missing.get(id)??0)+1;
      this.missing.set(id,misses);
      if(misses<2)continue;
      add(id,"Проверить завершение и запись",true);
      this.games.delete(id);this.previous.delete(id);this.missing.delete(id);
    }
  }
}

@Directive({selector:"[vrCover]",standalone:true})
export class VrCover {
  private host=inject(ElementRef<HTMLElement>);
  private ops=inject(VrOperator);
  private current="";
  @Input() set vrCover(id:string|undefined){
    this.current=id??"";
    const style=this.host.nativeElement.style;
    style.removeProperty("background-image");
    if(id)void this.ops.cover(id).then(url=>{
      if(url&&id===this.current){style.backgroundImage='url("'+url+'")';style.backgroundSize="cover";style.backgroundPosition="center";}
    });
  }
}
