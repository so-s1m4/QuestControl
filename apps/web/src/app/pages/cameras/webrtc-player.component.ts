import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnDestroy, Output, inject, signal, ViewChild } from "@angular/core";
import { io, Socket } from "socket.io-client";
import { firstValueFrom } from "rxjs";
import { AuthService } from "../../core/auth.service";

type StartResponse = { success:boolean; sessionId?:string; iceServers?:RTCIceServer[]; error?:string };
type SignalMessage = { sessionId:string; type:"answer"|"candidate"|"disconnect"; payload:string };

@Component({
  selector:"app-webrtc-player",
  standalone:true,
  template:`
    <video #video [controls]="controls" autoplay muted playsinline></video>
    @if(!minimal && status()){<p class="status">{{status()}}</p>}
  `,
  styles:[`
    :host{position:relative;display:block;width:100%;height:100%;min-width:0;overflow:hidden;background:#101622}
    video{display:block;width:100%;height:100%;object-fit:contain;background:#101622}
    .status{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;padding:8px 11px;border-radius:7px;background:#101828c9;color:#fff;font-size:12px;white-space:nowrap;z-index:5}
  `],
})
export class WebRtcPlayerComponent implements AfterViewInit,OnDestroy{
  private readonly auth=inject(AuthService);
  @Input({required:true}) cameraId!:string;
  @Input() minimal=false;
  @Input() controls=true;
  /** HLS is only a deliberate compatibility choice, never a silent WebRTC fallback. */
  @Input() allowHlsFallback=false;
  @Output() fallbackRequested=new EventEmitter<void>();
  @ViewChild("video",{static:true}) video!:ElementRef<HTMLVideoElement>;
  status=signal("Подключение WebRTC…");

  private socket?:Socket;
  private peer?:RTCPeerConnection;
  private sessionId="";
  private fallbackSent=false;
  private timeout?:ReturnType<typeof setTimeout>;
  private disconnectTimeout?:ReturnType<typeof setTimeout>;
  private stream=new MediaStream();
  private remoteAnswerAccepted=false;
  private remoteCandidates=new Set<string>();
  private pendingRemoteCandidates:string[]=[];
  private pendingLocalCandidates:string[]=[];
  private offerSignaled=false;
  private silentContext?:AudioContext;
  private silentOscillator?:OscillatorNode;
  private silentTrack?:MediaStreamTrack;
  private reconnectTimer?:ReturnType<typeof setTimeout>;
  private reconnectAttempt=0;
  private refreshAttempted=false;
  private destroyed=false;
  private readonly visibilityHandler=()=>this.handleVisibilityChange();

  ngAfterViewInit(){
    document.addEventListener("visibilitychange",this.visibilityHandler);
    this.connect();
  }

  private connect(){
    if(this.destroyed||document.visibilityState!=="visible")return;
    this.fallbackSent=false;
    this.status.set("Подключение WebRTC…");
    // Access tokens are intentionally session-scoped. Reading a legacy localStorage
    // key left the signaling namespace unauthenticated and made every player fall
    // back to HLS even when the Tuya device supported WebRTC.
    const token=sessionStorage.getItem("access_token")||"";
    this.socket=io("/webrtc",{path:"/socket.io",auth:{token},transports:["websocket"],timeout:10_000,reconnection:false});
    this.socket.on("signal",(message:SignalMessage)=>void this.onSignal(message));
    this.socket.on("connect_error",error=>{
      // HTTP requests refresh an expired access token through the interceptor,
      // while Socket.IO does not. Refresh and reconnect once so a camera does
      // not falsely report "WebRTC unavailable: unauthorized" after a normal
      // 15-minute access-token rotation.
      if(error.message === "unauthorized" && !this.refreshAttempted){
        void this.refreshSocketToken();
        return;
      }
      this.fallback("socket-connect-error",error.message);
    });
    this.socket.on("connect",()=>{
      this.socket?.emit("start",{cameraId:this.cameraId},(response:StartResponse)=>{
        if(!response?.success||!response.sessionId)return this.fallback("session-start-failed",response?.error||"");
        this.sessionId=response.sessionId;
        this.diagnostic("session-started");
        void this.startPeer(response.iceServers||[]);
      });
    });
    this.timeout=setTimeout(()=>this.fallback("media-timeout"),15_000);
  }

  private handleVisibilityChange(){
    if(this.destroyed)return;
    if(document.visibilityState==="hidden"){
      // Mobile/desktop browsers suspend WebSockets and WebRTC while hidden.
      // Explicitly release Tuya's P2P slot; reconnecting the old peer after a
      // long pause is unreliable and caused the permanent "websocket error".
      this.cleanup();
      return;
    }
    this.reconnectAttempt=0;
    this.scheduleReconnect(150);
  }

  private scheduleReconnect(delay?:number){
    if(this.destroyed||this.allowHlsFallback||document.visibilityState!=="visible"||this.reconnectTimer)return;
    const retryDelay=delay ?? Math.min(12_000,1_000*(2**Math.min(this.reconnectAttempt,4)));
    this.reconnectTimer=setTimeout(()=>{
      this.reconnectTimer=undefined;
      if(this.destroyed||document.visibilityState!=="visible")return;
      this.cleanup();
      this.stream=new MediaStream();
      this.reconnectAttempt+=1;
      this.connect();
    },retryDelay);
  }

  private async refreshSocketToken(){
    this.refreshAttempted=true;
    this.cleanup();
    this.status.set("Обновление доступа к камере…");
    try{
      await firstValueFrom(this.auth.refreshAccessToken());
      if(this.destroyed)return;
      this.stream=new MediaStream();
      this.fallbackSent=false;
      this.connect();
    }catch{
      this.fallback("socket-auth-refresh-failed","unauthorized");
    }
  }

  private async startPeer(iceServers:RTCIceServer[]){
    try{
      this.peer=new RTCPeerConnection({iceServers});
      const AudioContextClass=window.AudioContext||(window as typeof window&{webkitAudioContext:typeof AudioContext}).webkitAudioContext;
      this.silentContext=new AudioContextClass();
      const destination=this.silentContext.createMediaStreamDestination();
      const gain=this.silentContext.createGain();
      gain.gain.value=0;
      this.silentOscillator=this.silentContext.createOscillator();
      this.silentOscillator.connect(gain);gain.connect(destination);this.silentOscillator.start();
      this.silentTrack=destination.stream.getAudioTracks()[0];
      this.peer.addTrack(this.silentTrack,destination.stream);
      this.peer.addTransceiver("video",{direction:"recvonly"});
      this.peer.ontrack=event=>{
        if(!this.stream.getTracks().some(track=>track.id===event.track.id))this.stream.addTrack(event.track);
        this.video.nativeElement.srcObject=this.stream;
        this.status.set("");
        this.diagnostic("media-track",event.track.kind);
        if(this.timeout)clearTimeout(this.timeout);
        this.video.nativeElement.play().catch(()=>{});
      };
      // Browser WebRTC exposes a raw candidate (`candidate:…`). The backend
      // converts it to Tuya MQTT's required SDP-line form (`a=candidate:…`).
      // Do not send an empty end-of-candidates marker.
      this.peer.onicecandidate=event=>{
        const candidate=event.candidate?.candidate;
        if(!candidate)return;
        // Tuya requires the offer before any trickled candidates. Candidate
        // gathering can start inside setLocalDescription(), so buffer until
        // the offer has been placed on the signaling channel.
        if(!this.offerSignaled)this.pendingLocalCandidates.push(candidate);
        else this.send("candidate",candidate);
      };
      this.peer.onconnectionstatechange=()=>{
        const state=this.peer?.connectionState;
        if(state)this.diagnostic("connection-state",state);
        if(state==="connected"){
          this.status.set("");
          if(this.timeout)clearTimeout(this.timeout);
          if(this.disconnectTimeout)clearTimeout(this.disconnectTimeout);
        }else if(state==="failed"||state==="closed")this.fallback("connection-state",state);
        else if(state==="disconnected"){
          this.disconnectTimeout=setTimeout(()=>this.fallback("connection-disconnected"),5_000);
        }
      };
      const offer=await this.peer.createOffer();
      await this.peer.setLocalDescription(offer);
      // The remote answer must be generated from the exact SDP the browser has
      // installed locally. Rewriting it after setLocalDescription can make Chrome
      // reject an otherwise valid Tuya answer.
      const offerAccepted=await this.send("offer",this.peer.localDescription?.sdp||offer.sdp||"");
      if(!offerAccepted)return;
      this.offerSignaled=true;
      for(const candidate of this.pendingLocalCandidates.splice(0))void this.send("candidate",candidate);
    }catch(error){this.fallback("peer-error",error instanceof Error?error.message:String(error))}
  }

  private async onSignal(message:SignalMessage){
    if(message.sessionId!==this.sessionId||!this.peer)return;
    try{
      if(message.type==="answer"){
        if(this.remoteAnswerAccepted||this.peer.signalingState!=="have-local-offer"){this.diagnostic("duplicate-answer",this.peer.signalingState);return}
        this.remoteAnswerAccepted=true;
        this.diagnostic("camera-answer");
        await this.peer.setRemoteDescription({type:"answer",sdp:message.payload});
        const pending=this.pendingRemoteCandidates.splice(0);
        for(const candidate of pending)await this.addRemoteCandidate(candidate);
      }
      else if(message.type==="candidate"&&message.payload){
        // Tuya may trickle an ICE candidate before the answer. Browser WebRTC
        // rejects addIceCandidate until setRemoteDescription has completed, so
        // retain the candidate and apply it immediately afterwards.
        if(!this.peer.remoteDescription){
          if(!this.pendingRemoteCandidates.includes(message.payload))this.pendingRemoteCandidates.push(message.payload);
          this.diagnostic("candidate-buffered");
          return;
        }
        await this.addRemoteCandidate(message.payload);
      }
      else if(message.type==="disconnect")this.fallback("camera-disconnect");
    }catch(error){this.fallback("signal-error",error instanceof Error?error.message:String(error))}
  }

  private async addRemoteCandidate(candidate:string){
    if(!this.peer||this.remoteCandidates.has(candidate))return;
    this.remoteCandidates.add(candidate);
    try{
      await this.peer.addIceCandidate({candidate,sdpMid:"0",sdpMLineIndex:0});
    }catch(error){
      // One malformed/obsolete trickle candidate must not terminate a session;
      // the remaining candidates and connection timeout still decide the result.
      this.diagnostic("candidate-rejected",error instanceof Error?error.message:String(error));
    }
  }

  private send(type:"offer"|"candidate"|"disconnect",payload:string):Promise<boolean>{
    if(!this.socket?.connected||!this.sessionId)return Promise.resolve(false);
    return new Promise(resolve=>this.socket?.emit("signal",{sessionId:this.sessionId,type,payload},(result:{success?:boolean;error?:string}|undefined)=>{
      if(result?.success===false){this.fallback("signal-rejected",result.error||type);resolve(false);}
      else resolve(true);
    }));
  }

  private diagnostic(stage:string,detail=""){this.socket?.emit("diagnostic",{cameraId:this.cameraId,stage,detail:detail.slice(0,160)})}

  private fallback(stage:string,detail=""){
    if(this.fallbackSent)return;
    this.diagnostic(stage,detail);
    this.fallbackSent=true;this.cleanup();
    this.status.set(`WebRTC недоступен${detail?`: ${detail}`:""}`);
    // Falling back to HLS masked signaling failures and contradicted the selected
    // transport. It remains possible only where a caller asks for it explicitly.
    if(this.allowHlsFallback)this.fallbackRequested.emit();
    else this.scheduleReconnect();
  }

  private cleanup(){
    if(this.timeout)clearTimeout(this.timeout);
    if(this.disconnectTimeout)clearTimeout(this.disconnectTimeout);
    this.timeout=undefined;this.disconnectTimeout=undefined;
    if(this.sessionId)this.send("disconnect","");
    this.peer?.close();this.socket?.disconnect();
    this.peer=undefined;this.socket=undefined;
    this.remoteAnswerAccepted=false;
    this.remoteCandidates.clear();
    this.pendingRemoteCandidates=[];
    this.silentTrack?.stop();this.silentOscillator?.stop();void this.silentContext?.close();
    this.silentTrack=undefined;this.silentOscillator=undefined;this.silentContext=undefined;
    for(const track of this.stream.getTracks())track.stop();
  }

  ngOnDestroy(){
    this.destroyed=true;
    document.removeEventListener("visibilitychange",this.visibilityHandler);
    if(this.reconnectTimer)clearTimeout(this.reconnectTimer);
    this.cleanup();
  }
}
