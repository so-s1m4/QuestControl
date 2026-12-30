import { Component, OnDestroy, computed, inject, input, signal } from "@angular/core";
import { DatePipe } from "@angular/common";
import { HttpBackend, HttpClient } from "@angular/common/http";
import { Subscription } from "rxjs";
import { GuestVideo, clock } from "./models";

@Component({
  selector:"app-guest-videos",standalone:true,imports:[DatePipe],
  template:`
    @if(available().length){
      <section>
        <h3>{{de()?'Eure Highlights':'Your highlights'}}</h3>
        <p>{{de()?'Ohne Ton · Verfügbar bis':'No audio · Available until'}} {{available()[0].expires | date:'dd.MM.yyyy, HH:mm'}}</p>
        @for(item of available(); track item.id; let i=$index){
          <button type="button" (click)="toggle(item)" [attr.aria-expanded]="active()===item">
            <svg viewBox="0 0 32 32" aria-hidden="true">
              @if(active()===item){<path d="M8 15h16v2H8z"/>}
              @else{<path d="M11 7l14 9-14 9Z"/>}
            </svg>
            <span>Moment {{i+1}}<small>{{de()?'Kamera':'Camera'}} {{item.angle}} · {{clock(item.at)}}</small></span>
            <time>{{clock(item.duration)}}</time>
          </button>
          @if(active()===item){
            @if(error()){
              <p role="alert">{{de()?'Video nicht verfügbar. Bitte ladet die Seite neu.':'Video unavailable. Please reload the page.'}}</p>
            }@else if(url()){
              <video [src]="url()" controls playsinline muted autoplay (error)="error.set(true)" [attr.aria-label]="'Moment '+(i+1)"></video>
              <a [href]="url()" [download]="'Krampus-'+(i+1)+'.mp4'">↓ {{de()?'Video speichern':'Save video'}} · MP4</a>
            }@else{
              <p role="status">{{de()?'Video wird geladen…':'Loading video…'}}</p>
            }
          }
        }
      </section>
    }
  `,
  styles:[`
    :host{display:block}
    section{margin-top:24px;padding:26px var(--pad);background:linear-gradient(120deg,#24272a,#191b1e 74%);border:1px solid var(--line)}
    h3{margin:0;color:white;font:800 32px/1 var(--display);text-transform:uppercase}
    p{margin:10px 0 18px;font-size:14px;color:var(--soft)}
    button{display:flex;align-items:center;width:100%;text-align:left;background:none;border:0;border-top:1px solid #47494c;color:white;border-radius:0;padding:16px 0;gap:15px}
    button:hover:not(:disabled),button[aria-expanded=true]{color:var(--yellow);background:none;transform:none}
    svg{width:37px;fill:var(--yellow);border:1px solid #666a70;border-radius:50%}
    button[aria-expanded=true] svg{background:var(--yellow);fill:#171819}
    small,time{font:var(--label);display:block;text-transform:uppercase;color:var(--soft);letter-spacing:1px}
    small{margin-top:4px}time{margin-left:auto;color:var(--yellow);font-size:14px}
    video{display:block;width:100%;max-height:65svh;background:#080808}
    a{display:inline-block;color:var(--yellow);text-decoration:none;font-weight:bold;font-size:14px;padding:16px 0}
    @media print{:host{display:none}}
  `]
})
export class GuestVideosComponent implements OnDestroy {
  videos=input.required<GuestVideo[]>();
  token=input.required<string>();
  de=input.required<boolean>();
  clock=clock;
  url=signal("");
  active=signal<GuestVideo|null>(null);
  error=signal(false);
  private now=signal(Date.now());
  available=computed(()=>this.videos().filter(v=>Date.parse(v.expires)>this.now()));
  private http=new HttpClient(inject(HttpBackend));
  private request?:Subscription;
  private timer=setInterval(()=>{
    this.now.set(Date.now());
    if(this.active()&&!this.available().includes(this.active()!))this.close();
  },10000);
  toggle(item:GuestVideo){
    const wasOpen=this.active()===item;
    this.close();
    if(wasOpen)return;
    this.active.set(item);
    this.request=this.http.post("/api/guest/krampus/video",{token:this.token(),id:item.id},
      {responseType:"blob",timeout:45000}).subscribe({
      next:file=>this.url.set(URL.createObjectURL(file)),error:()=>this.error.set(true)
    });
  }
  close(){
    this.request?.unsubscribe();
    if(this.url())URL.revokeObjectURL(this.url());
    this.active.set(null);this.error.set(false);this.url.set("");
  }
  ngOnDestroy(){clearInterval(this.timer);this.close();}
}
