import { CrewHeaderComponent } from "../../crew/crew-header.component";
import { Component, OnDestroy, inject, signal } from "@angular/core";
import { DatePipe } from "@angular/common";
import { ActivatedRoute } from "@angular/router";
import { HttpClient, HttpBackend, HttpErrorResponse } from "@angular/common/http";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { catchError, of, switchMap } from "rxjs";
import { clock, GuestResult } from "./models";
import { GuestVideosComponent } from "./guest-videos.component";
import { story } from "./story";

const badges={
  survivor:["Krampus bezwungen","Krampus survivor","Ihr seid entkommen.","You escaped the house."],
  brave:["Mutprobe","Brave hearts","Ihr habt euch Krampus gestellt.","You faced Krampus together."],
  independent:["Auf eigene Faust","On your own","Ohne einen einzigen Hinweis.","Not a single hint."],
  fast:["Blitzschnell","Lightning fast","In weniger als 50 Minuten.","Out in under 50 minutes."]
};

@Component({
  selector:"app-krampus-guest", standalone:true,imports:[DatePipe, CrewHeaderComponent, GuestVideosComponent],
  templateUrl:"./guest.component.html",styleUrls:["../../crew/terminal.css","./guest.component.css"]
})
export class GuestComponent implements OnDestroy {
  private route=inject(ActivatedRoute);
  // A guest never needs an employee token, even on a shared device.
  private http=new HttpClient(inject(HttpBackend));
  private check?:ReturnType<typeof setInterval>;
  private viewport=document.querySelector('meta[name="viewport"]');
  private oldViewport=this.viewport?.getAttribute("content");
  de=signal(navigator.language.toLowerCase().startsWith("de"));
  token=signal("");
  data=signal<GuestResult|null>(null);
  loading=signal(true);
  unavailable=signal(false);
  preparing=signal(false);
  message=signal("");
  clock=clock;
  badges=badges;
  constructor(){
    this.viewport?.setAttribute("content","width=device-width,initial-scale=1,viewport-fit=cover");
    this.route.fragment.pipe(
      switchMap(token=>{
        this.token.set(token??"");this.loading.set(true);this.data.set(null);this.message.set("");
        clearInterval(this.check);
        this.unavailable.set(false);
        return this.http.post<GuestResult>("/api/guest/krampus",{token}).pipe(catchError((err:HttpErrorResponse)=>{
          this.unavailable.set(err.status!==404);return of(null);
        }));
      }),takeUntilDestroyed()
    ).subscribe(result=>{
      this.loading.set(false);
      if(result){
        this.data.set(result);
        this.check=setInterval(()=>{
          if(Date.now()>=Date.parse(result.expires)){this.data.set(null);clearInterval(this.check);}
        },30000);
      }
    });
  }
  ngOnDestroy(){
    clearInterval(this.check);
    if(this.oldViewport)this.viewport?.setAttribute("content",this.oldViewport);
  }
  print(){window.print();}
  async save(share:boolean){
    const game=this.data();
    if(!game||this.preparing())return;
    this.preparing.set(true);this.message.set("");
    try{
      const file=await story(game,this.de());
      if(share && navigator.canShare?.({files:[file]})){
        await navigator.share({files:[file],title:"Krampus House · Escapers"});
      }else{
        const a=document.createElement("a");
        a.href=URL.createObjectURL(file);a.download=file.name;a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),60000);
        this.message.set(this.de()?"Bild gespeichert. Ihr könnt es jetzt in eurer Story teilen.":"Image saved. You can now post it to your story.");
      }
    }catch(error){
      if((error as Error).name!=="AbortError")this.message.set(this.de()?"Bitte versucht es mit „Story speichern“.":"Please try Save story.");
    }finally{this.preparing.set(false);}
  }
}
