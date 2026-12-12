declare module "@novnc/novnc" {
  export default class RFB extends EventTarget {
    constructor(container:HTMLElement,url:string,options:{wsProtocols:string[];shared:boolean});
    scaleViewport:boolean;
    resizeSession:boolean;
    viewOnly:boolean;
    focus():void;
    disconnect():void;
    sendCredentials(credentials:{username?:string;password:string}):void;
  }
}
