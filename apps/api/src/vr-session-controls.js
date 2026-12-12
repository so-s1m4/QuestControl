// VRP session lifecycle calls go to the site. Stage actions are addressed
// to the single server station, never to an address supplied by the UI.
export const sessionProfiles=Object.fromEntries(["join","leave","terminate","adjust","pause","resume"]
  .map(action=>[action,{native:true,fields:{}}]));

function stageRequests(commands){
  const paths=new Set();
  for(const item of commands||[]){
    if(item.active!==true)continue;
    if(item.target===1 && item.request)paths.add(item.request);
    if(Array.isArray(item.childs))for(const path of stageRequests(item.childs))paths.add(path);
  }
  return paths;
}

export function sessionControls(session,game,stations){
  if(!session.id||!game||session.meta_session_id||!session.members?.length)return null;
  const members=session.members;
  const leaders=members.filter(m=>m.is_server===true);
  const leader=leaders[0];
  const bySid=m=>stations.find(s=>s.id===String(m.sid));
  if(leaders.length!==1||members.some(m=>!bySid(m))||new Set(members.map(bySid)).size!==members.length)return null;
  const host=bySid(leader);
  const stage=session.stages?.find(s=>s.game_sid===leader.game_sid);
  const paths=host.online&&host.ip?stageRequests(stage?.commands):new Set();
  const deltas=[-15,-5,-1,1,5,15].filter(n=>paths.has("/addtime?value="+n));
  const removable=game.allow_remove_players&&members.length>Math.max(1,game.min_players||1)?
    members.filter(m=>m.is_server===false).map(m=>bySid(m).name):[];
  const joinable=game.allow_add_players&&!game.is_singleplayer&&members.length<game.max_players?
    stations.filter(s=>s.ip&&s.online&&s.battery!==0&&!s.session&&!s.error&&!members.some(m=>bySid(m)===s)&&
      game.launch?.stations.includes(s.name)).map(s=>s.name):[];
  return {leader:host.name,deltas,removable,joinable,canRemove:!!game.allow_remove_players,
    pause:paths.has("/pause"),resume:paths.has("/resume")};
}

export function sessionPlan(cmd,board){
  const {action,session,game,members,stations,delta}=cmd;
  const matches=board.active.filter(s=>s.id===session);
  const current=matches[0],controls=current?.controls;
  if(matches.length!==1||!controls||current.gameId!==game||
      JSON.stringify([...current.members].sort())!==JSON.stringify([...members].sort()))throw Error("CHANGED");
  const memberOp=action==="join"||action==="leave";
  if(stations.length!==(memberOp?1:0)||(action==="adjust")!==(delta!==undefined))throw Error("INVALID");
  if(memberOp||action==="terminate"){
    const params=new URLSearchParams({sid:session});
    if(memberOp){
      const name=stations[0];
      const station=board.stations.find(s=>s.name===name);
      if(!station||!(action==="join"?controls.joinable:controls.removable).includes(name)||
        board.active.filter(s=>s.members.includes(name)).length!==(action==="join"?0:1))throw Error("CHANGED");
      params.set("m",station.id);
      if(action==="leave")params.set("ft","0");
    }
    return {native:true,path:"/session/"+(action==="join"?"joinsession":action)+"?"+params};
  }
  const host=board.stations.find(s=>s.name===controls.leader);
  if(!host?.ip||!host.online||board.active.filter(s=>s.members.includes(host.name)).length!==1)throw Error("CHANGED");
  if(action==="adjust"?!controls.deltas.includes(delta):!["pause","resume"].includes(action)||!controls[action])throw Error("CHANGED");
  const suffix=action==="adjust"?"addtime?value="+delta:action;
  return {method:"GET",host:host.ip,path:"/webadmin/v1/gamecommand/"+suffix,stage:true};
}
