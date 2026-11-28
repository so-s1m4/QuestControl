import { LocationScopeService } from "./location-scope.service";
import { Component, effect, HostListener, inject, signal, untracked } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { DomSanitizer, SafeResourceUrl } from "@angular/platform-browser";
import { HlsPlayerComponent } from "../pages/cameras/hls-player.component";
import { WebRtcPlayerComponent } from "../pages/cameras/webrtc-player.component";
import { Go2rtcPlayerComponent } from "../pages/cameras/go2rtc-player.component";

type Camera={id:string;room_id?:string|null;location_id?:string|null;name:string;room_name:string|null;provider:string;config?:{source?:string}};
type Player={mode:"hls"|"player"|"webrtc";endpoint?:string;safeEndpoint?:SafeResourceUrl};
type NightMode="auto"|"on"|"off";

@Component({
  selector:"app-camera-overlay",standalone:true,imports:[HlsPlayerComponent,WebRtcPlayerComponent,Go2rtcPlayerComponent],
  template:`
    @if(selected().length){
      <section class="watch" [class.collapsed]="collapsed()" [class.single]="selected().length===1">
        @if(collapsed()){<button class="collapsed-bar" (click)="expand()"><span class="camera-icon">●</span><strong>Камеры · {{selected().length}}</strong><i class="expand-arrow">⌃</i></button>}
        @else{
          <button class="collapse-arrow" title="Свернуть" (click)="collapse()"><span></span></button>
          <div class="grid">
            @for(camera of selected();track camera.id){
              <article [class.active-camera]="activeCameraId()===camera.id" (click)="selectCamera(camera)">
                <div class="video">
                  @if(players()[camera.id];as player){
                    @if(player.mode==="webrtc"){<app-webrtc-player [cameraId]="camera.id" [minimal]="true" [controls]="false" (fallbackRequested)="fallback(camera)"/>}
                    @else if(player.mode==="hls"){<app-hls-player [url]="player.endpoint!" [controls]="false"/>}
                    @else{<app-go2rtc-player [src]="player.safeEndpoint!" [title]="camera.name" [cameraId]="camera.id"/>}
                  }@else{<button (click)="open(camera)">▶ Открыть</button>}
                  @if(camera.provider==="TUYA"){
                    <button class="night-toggle" [class.on]="nightModes()[camera.id]==='on'" [title]="nightModes()[camera.id]==='on'?'Выключить ночное видение':'Включить ночное видение'" (click)="toggleNightVision($event,camera)">☾</button>
                  }
                </div>
              </article>
            }
          </div>
        }
      </section>
    }
  `,
  styles:[`
    .watch{position:fixed;z-index:900;right:14px;bottom:14px;width:min(620px,calc(100vw - 28px));max-width:calc(100vw - 28px);max-height:calc(100vh - 28px);overflow:auto;border:1px solid #d5dae5;border-radius:14px;background:#fff;box-shadow:0 18px 48px #10182845}
    .watch.single:not(.collapsed){width:min(390px,calc(100vw - 28px))}
    .watch button{padding:7px 9px;background:#29344a;color:#fff;box-shadow:none;white-space:nowrap}
    .collapse-arrow{position:absolute;z-index:8;top:6px;right:6px;display:grid;place-items:center;width:26px;height:26px;padding:0!important;border:1px solid #d0d5dd!important;border-radius:7px!important;background:#fffffff0!important;box-shadow:0 2px 8px #10182824!important}
    .collapse-arrow:hover{background:#fff!important}
    .collapse-arrow span{width:7px;height:7px;margin-top:-3px;border-right:2px solid #344054;border-bottom:2px solid #344054;transform:rotate(45deg)}
    .watch.collapsed{width:230px;max-height:none;overflow:hidden;border:1px solid #d9deea;background:#fff}
    .collapsed-bar{display:grid!important;grid-template-columns:28px 1fr auto;align-items:center;gap:8px;width:100%;padding:8px 10px!important;border-radius:14px!important;background:#fff!important;color:#111827!important;text-align:left}
    .collapsed-bar:hover{background:#f8f9fc!important}
    .collapsed-bar .camera-icon{display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:#4058df;color:#fff;font-size:9px}
    .collapsed-bar strong{justify-self:end;font-size:12px;color:#111827}
    .expand-arrow{font-size:18px;font-style:normal;color:#4058df;line-height:1}
    .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%;min-width:0;overflow:hidden;gap:1px;background:#d8dce5}
    .single .grid{grid-template-columns:1fr}
    .grid article{width:100%;min-width:0;max-width:100%;overflow:hidden;background:#fff;box-shadow:inset 0 0 0 2px transparent;cursor:pointer}
    .grid article.active-camera{box-shadow:inset 0 0 0 2px #6172f3}
    .video{position:relative;display:grid;place-items:center;width:100%;min-width:0;max-width:100%;overflow:hidden;aspect-ratio:16/9;background:#101622}
    .video iframe,.video app-hls-player,.video app-webrtc-player,.video app-go2rtc-player{display:block;width:100%;min-width:0;max-width:100%;height:100%;border:0}
    .video>button:not(.night-toggle){background:#29344a}
    .night-toggle{position:absolute;z-index:7;top:7px;right:39px;display:grid!important;place-items:center;width:28px;height:28px;padding:0!important;border:1px solid #d0d5dd!important;border-radius:8px!important;background:#fffffff0!important;color:#344054!important;font-size:17px;line-height:1;box-shadow:0 2px 8px #10182824!important}
    .night-toggle.on{border-color:#8098f9!important;background:#444ce7ed!important;color:#fff!important}
    :host-context(.dark-theme) .watch,:host-context(.dark-theme) .watch.collapsed{border-color:#3a3a3a;background:#101010;box-shadow:inset 0 1px #ffffff0a,0 20px 60px #000a}
    :host-context(.dark-theme) .collapsed-bar{background:#101010!important;color:#ededeb!important}
    :host-context(.dark-theme) .collapsed-bar:hover{background:#181818!important}
    :host-context(.dark-theme) .collapsed-bar .camera-icon{border:1px solid #666;background:linear-gradient(145deg,#303030,#171717);box-shadow:inset 0 1px #ffffff1c,0 6px 16px #0008;color:#efefeb}
    :host-context(.dark-theme) .collapsed-bar strong{color:#ededeb}
    :host-context(.dark-theme) .expand-arrow{color:#a9a9a5}
    :host-context(.dark-theme) .grid{background:#333}
    :host-context(.dark-theme) .grid article{background:#111}
    @media(max-width:760px){.watch{right:8px;bottom:78px;width:min(520px,calc(100vw - 16px));max-width:calc(100vw - 16px)}.watch.single:not(.collapsed){width:min(390px,calc(100vw - 16px))}}
  `]
})
export class CameraOverlayComponent{
  private http=inject(HttpClient);private sanitizer=inject(DomSanitizer);
  private readonly scope=inject(LocationScopeService);
  cameras=signal<Camera[]>([]);selectedIds=signal<string[]>([]);players=signal<Record<string,Player>>({});collapsed=signal(true);
  nightModes=signal<Record<string,NightMode>>({});controlErrors=signal<Record<string,string>>({});activeCameraId=signal<string|null>(null);
  private activePtz=new Set<string>();

  constructor(){
    this.reload();
    effect(()=>{
      this.scope.locationId();
      untracked(()=>{this.stopAllPtz();this.readSelection();});
    });
  }

  @HostListener("window:questcontrol-camera-selection") selectionChanged(){this.reload()}
  reload(){
    if(!sessionStorage.getItem("access_token"))return;
    this.http.get<Camera[]>("/api/cameras").subscribe({next:c=>{
      this.cameras.set(c);
      this.readSelection();
    }});
  }

  readSelection(){
    try{
      const ids=JSON.parse(localStorage.getItem("questcontrol.selectedCameras")||"[]");
      this.selectedIds.set(Array.isArray(ids)?ids:[]);
      const selected=this.selected();
      if(!selected.some(camera=>camera.id===this.activeCameraId()))this.activeCameraId.set(selected.find(camera=>camera.provider==="TUYA")?.id||selected[0]?.id||null);
      for(const camera of selected){
        if(!this.collapsed()&&!this.players()[camera.id])this.open(camera);
      }
    }catch{this.selectedIds.set([])}
  }

  selected(){const ids=new Set(this.selectedIds()),locationId=this.scope.locationId();return this.cameras().filter(c=>ids.has(c.id)&&(!locationId||c.location_id===locationId))}
  expand(){this.collapsed.set(false);for(const camera of this.selected())if(!this.players()[camera.id])this.open(camera)}
  collapse(){this.stopAllPtz();this.collapsed.set(true)}
  open(camera:Camera,transport:"webrtc"|"hls"="webrtc"){
    const query=transport==="hls"?"?transport=hls":"";
    this.http.get<{endpoint?:string;mode:"hls"|"player"|"webrtc"}>(`/api/cameras/${camera.id}/stream${query}`).subscribe({
      next:p=>this.players.update(v=>({...v,[camera.id]:{...p,safeEndpoint:p.mode==="player"?this.sanitizer.bypassSecurityTrustResourceUrl(p.endpoint!):undefined}}))
    });
  }
  fallback(camera:Camera){this.players.update(v=>{const next={...v};delete next[camera.id];return next});this.open(camera,"hls")}
  selectCamera(camera:Camera){if(this.activeCameraId()===camera.id)return;this.stopAllPtz();this.activeCameraId.set(camera.id)}

  ptzEnabled(camera:Camera){return camera.provider==="TUYA"||camera.config?.source==="TUYA_LAN_BRIDGE"}
  @HostListener("document:keydown",["$event"]) keyDown(event:KeyboardEvent){const direction=({ArrowUp:"UP",ArrowRight:"RIGHT",ArrowDown:"DOWN",ArrowLeft:"LEFT"} as const)[event.key as "ArrowUp"|"ArrowRight"|"ArrowDown"|"ArrowLeft"];if(!direction||event.repeat||this.isEditing(event.target))return;const camera=this.selected().find(item=>item.id===this.activeCameraId()&&this.ptzEnabled(item));if(!camera)return;event.preventDefault();this.activePtz.add(camera.id);this.control(camera,{action:"ptz",direction})}
  @HostListener("document:keyup",["$event"]) keyUp(event:KeyboardEvent){if(!event.key.startsWith("Arrow")||this.isEditing(event.target))return;const camera=this.selected().find(item=>item.id===this.activeCameraId());if(camera){event.preventDefault();this.stopPtz(camera)}}
  @HostListener("window:blur") stopAllPtz(){for(const id of [...this.activePtz]){const camera=this.cameras().find(item=>item.id===id);if(camera)this.stopPtz(camera)}}
  private isEditing(target:EventTarget|null){return target instanceof HTMLInputElement||target instanceof HTMLTextAreaElement||target instanceof HTMLSelectElement||(target instanceof HTMLElement&&target.isContentEditable)}
  stopPtz(camera:Camera){if(!this.activePtz.delete(camera.id))return;this.control(camera,{action:"ptz",direction:"STOP"})}
  toggleNightVision(event:Event,camera:Camera){event.stopPropagation();const mode:NightMode=this.nightModes()[camera.id]==="on"?"off":"on";this.control(camera,{action:"nightVision",mode},()=>this.nightModes.update(v=>({...v,[camera.id]:mode})))}

  private control(camera:Camera,body:unknown,onSuccess=()=>{}){this.controlErrors.update(v=>{const next={...v};delete next[camera.id];return next});this.http.post(`/api/cameras/${camera.id}/control`,body).subscribe({next:onSuccess,error:({error})=>this.controlErrors.update(v=>({...v,[camera.id]:error?.message||"Команда не поддерживается этой камерой"}))})}
  remove(id:string){this.selectedIds.update(ids=>ids.filter(value=>value!==id));this.persist();this.players.update(v=>{const next={...v};delete next[id];return next})}
  clear(){this.selectedIds.set([]);this.players.set({});this.persist()}
  persist(){localStorage.setItem("questcontrol.selectedCameras",JSON.stringify(this.selectedIds()));window.dispatchEvent(new Event("questcontrol-camera-selection"))}
}
