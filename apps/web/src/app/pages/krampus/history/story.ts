import { clock, GuestResult } from "./models";

// Only local artwork and the authorized team's photo are drawn on this canvas.
async function image(src:string){
  const img=new Image();
  img.src=src;
  await img.decode();
  return img;
}

export async function story(game:GuestResult,de:boolean){
  const [orbit,logo,photo]=await Promise.all([
    image("/crew/orbit.webp"),image("/crew/escapers.svg"),game.photo?image(game.photo):null,
    document.fonts.load('800 90px "Escapers Display"'),
    document.fonts.load('500 30px "Escapers Mono"')
  ]);
  const canvas=document.createElement("canvas");
  canvas.width=1080;canvas.height=1920;
  const c=canvas.getContext("2d")!;
  const yellow="#ffc524", white="#f4f4f2", gray="#c4c9ce";
  const display=(size:number)=>'800 '+size+'px "Escapers Display", sans-serif';
  const label=(size:number)=>'500 '+size+'px "Escapers Mono", monospace';
  function text(value:string,y:number,font:string,color=white,x=540,width=940,align:CanvasTextAlign="center"){
    c.fillStyle=color;c.textAlign=align;c.font=font;c.fillText(value,x,y,width);
  }
  function tape(y:number){
    c.fillStyle="#101113";c.fillRect(0,y,1080,34);
    c.fillStyle=yellow;
    for(let x=-32;x<1080;x+=72){
      c.beginPath();c.moveTo(x,y+34);c.lineTo(x+24,y);
      c.lineTo(x+60,y);c.lineTo(x+36,y+34);c.fill();
    }
  }

  c.fillStyle="#1a1c20";c.fillRect(0,0,1080,1920);
  const height=photo?666:926;
  const w=height*orbit.naturalWidth/orbit.naturalHeight;
  c.drawImage(orbit,840-w*.754,0,w,height);
  const shade=c.createLinearGradient(0,0,780,0);
  shade.addColorStop(0,"#08090be6");shade.addColorStop(1,"#08090b00");
  c.fillStyle=shade;c.fillRect(0,0,780,height);
  c.drawImage(logo,68,146,360,56);
  text("KRAMPUS HOUSE",height-304,label(33),white,68,510,"left");
  text("MISSION",height-185,display(144),white,63,505,"left");
  text("REPORT",height-62,display(144),yellow,63,505,"left");
  tape(height);
  if(photo){
    const scale=Math.min(976/photo.naturalWidth,402/photo.naturalHeight);
    const pw=photo.naturalWidth*scale,ph=photo.naturalHeight*scale;
    c.drawImage(photo,540-pw/2,939-ph/2,pw,ph);
  }
  const y=photo?1212:1100;
  const outcome=game.escaped?(de?"IHR SEID ENTKOMMEN!":"YOU ESCAPED!"):(de?"IHR HABT EUCH KRAMPUS GESTELLT":"YOU FACED KRAMPUS");
  text(outcome,y,label(35),yellow);
  text(game.team.toUpperCase(),y+121,display(125));
  text(game.day.split("-").reverse().join(".")+"   /   ST. PÖLTEN",y+182,label(30),gray);
  c.fillStyle="#55585d";c.fillRect(68,y+229,944,2);
  const values=[String(game.players),clock(game.duration),String(game.hints)];
  const labels=de?["SPIELER","SPIELZEIT","HINWEISE"]:["PLAYERS","TIME","HINTS"];
  for(let i=0;i<3;i++){
    text(values[i],y+334,display(100),white,220+320*i,286);
    text(labels[i],y+394,label(29),yellow,220+320*i);
  }
  text("ESCAPERS.AT",1744,label(32),gray);
  tape(1886);
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error()),"image/jpeg",.94));
  return new File([blob],"Krampus-Story.jpg",{type:"image/jpeg"});
}
