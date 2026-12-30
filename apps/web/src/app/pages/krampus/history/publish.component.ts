import { Component, OnInit, inject, input, signal } from "@angular/core";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { firstValueFrom } from "rxjs";
import QRCode from "qrcode";
import { ClipPickerComponent } from "./clip-picker.component";
import type { Footage } from "./moment-player.component";
import { Clip, Replay, Share, clock } from "./models";

@Component({
  selector:"app-krampus-publish", standalone:true,imports:[FormsModule,DatePipe,ClipPickerComponent],
  templateUrl:"./publish.component.html",styleUrl:"./publish.component.css"
})
export class PublishComponent implements OnInit {
  readonly sessionId=input.required<string>();
  readonly game=input.required<Replay>();
  visible=input.required<boolean>();
  footage=input.required<Footage>();
  videoError=input(false);
  clips=signal<Clip[]>([]);
  videoConsent=false;
  editing=signal(false);
  changeClips(list:Clip[]){
    this.clips.set(list);this.videoConsent=false;this.notice.set("");this.error.set("");
  }
  edit(value:boolean){
    this.changeClips(this.share()?.clips??[]);
    this.editing.set(value);
  }
  async saveVideos(){
    const share=this.share();
    if(!share||this.busy()||(this.clips().length&&!this.videoConsent))return;
    this.busy.set(true);this.error.set("");this.notice.set("");
    try{
      const updated=await firstValueFrom(this.http.patch<Pick<Share,"clips"|"version">>(this.endpoint()+"/videos",{
        token:share.token,version:share.version,clips:this.clips(),videoConsent:this.videoConsent
      }));
      this.share.set({...share,...updated});
      this.edit(false);
      this.notice.set("Подборка обновлена. QR-код остался прежним.");
    }catch(error){this.publicationError(error);}
    finally{this.busy.set(false);}
  }
  private publicationError(e:unknown){
    if(e instanceof HttpErrorResponse && e.error?.error==="VIDEO_UNAVAILABLE"){
      this.error.set("Один из фрагментов недоступен. Уберите его из подборки или обновите страницу.");
    }else if(e instanceof HttpErrorResponse && e.status===409){
      this.error.set("Игра или публикация изменилась. Обновите страницу.");
    }else this.error.set("Не удалось сохранить страницу. Проверьте поля и подключение.");
  }
  private http=inject(HttpClient);
  team="";
  players:number|null=null;
  hints:number|null=null;
  escaped:boolean|null=null;
  photo=signal<string|undefined>(undefined);
  photoConsent=false;
  consent=false;
  busy=signal(false);
  error=signal("");
  notice=signal("");
  share=signal<Share|null>(null);
  url=signal("");
  qr=signal("");
  clock=clock;
  ngOnInit(){
    const game=this.game();
    this.players=game.players || null;
    this.hints=game.hints;
    if(game.share)void this.show(game.share);
  }
  private endpoint(){return "/api/krampus/sessions/"+this.sessionId()+"/souvenir";}
  private async show(share:Share){
    this.share.set(share);
    const url=location.origin+"/krampus-team#"+share.token;
    this.url.set(url);
    try{this.qr.set(await QRCode.toDataURL(url,{width:640,margin:4,errorCorrectionLevel:"M"}));}
    catch{this.error.set("Не удалось создать QR-код. Скопируйте ссылку.");}
  }
  async choose(el:HTMLInputElement){
    const file=el.files?.[0];
    if(!file)return;
    el.value="";
    this.error.set("");this.busy.set(true);this.photoConsent=false;
    try{
      if(file.size>25*1024*1024 || !/^image\/(jpeg|png|webp)$/.test(file.type))throw Error();
      const image=await createImageBitmap(file);
      try{
        const scale=Math.min(1,1920/Math.max(image.width,image.height));
        const canvas=document.createElement("canvas");
        canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
        canvas.getContext("2d")!.drawImage(image,0,0,canvas.width,canvas.height);
        const data=canvas.toDataURL("image/jpeg",.85);
        if(data.length>4000000)throw Error();
        this.photo.set(data);
      }finally{image.close();}
    }catch{this.error.set("Не удалось прочитать фото. Выберите JPEG, PNG или WebP до 25 МБ.");}
    finally{this.busy.set(false);}
  }
  async publish(){
    if(this.busy()||this.share()||!this.consent||this.clips().length&&!this.videoConsent||!this.team.trim()||this.escaped===null||this.photo()&&!this.photoConsent)return;
    this.busy.set(true);this.error.set("");this.notice.set("");
    try{
      await this.show(await firstValueFrom(this.http.post<Share>(this.endpoint(),{
        team:this.team.trim(),players:this.players,escaped:this.escaped,hints:this.hints,
        photo:this.photo(),photoConsent:this.photoConsent,consent:this.consent,
        clips:this.clips(),videoConsent:this.videoConsent
      })));
    }catch(e){this.publicationError(e);}
    finally{this.busy.set(false);}
  }
  async copy(){
    try{await navigator.clipboard.writeText(this.url());this.notice.set("Ссылка скопирована.");}
    catch{this.error.set("Скопируйте адрес вручную из поля ссылки.");}
  }
  async revoke(){
    if(!confirm("Ссылка перестанет работать, страница и фото будут удалены, доступ гостей к видео закроется. Продолжить?"))return;
    this.busy.set(true);this.error.set("");
    try{
      await firstValueFrom(this.http.delete(this.endpoint(),{body:{token:this.share()!.token}}));
      this.qr.set("");this.url.set("");this.share.set(null);this.edit(false);this.photo.set(undefined);
      this.photoConsent=false;this.consent=false;this.notice.set("Ссылка отозвана.");
    }catch{this.error.set("Отзыв не подтверждён. Обновите страницу и проверьте ссылку.");}
    finally{this.busy.set(false);}
  }
}
