// Physical installation in St. Pölten. Other locations cannot address this relay.
export const krampusRoomId = "e0b682df-0692-43d7-b8ab-c0495c92b1bb";
const room = krampusRoomId;
const idleMs = 2 * 60 * 60 * 1000;
const pollMs = 60_000;

export function registerKrampusPower({app,db,auth,permit,allowedRoom,roomAgentRequest,audit}) {
  const path = "/rooms/:id/krampus-power";
  async function scope(req,res,next) {
    if (req.params.id !== room || !await allowedRoom(req,room)) {
      return res.status(403).json({error:"Нет доступа к питанию этой комнаты"});
    }
    next();
  }
  async function device(action) {
    const reply = await roomAgentRequest(room,"krampus-power",{roomId:room,action},50000);
    if (!reply.success) return {plug:null,usb:null,error:reply.error};
    return reply.result;
  }
  async function activity(client) {
    const {rows:[row]} = await client.query(`
      SELECT count(*) FILTER (WHERE status NOT IN ('FINISHED','CANCELLED'))::int AS active,
             max(greatest(started_at,ended_at)) AS latest FROM sessions WHERE room_id=$1`,[room]);
    return row;
  }
  // Serialize sleep with session creation. The room row lock conflicts with the FK
  // check on a new session, without blocking session writes for other rooms.
  async function transition(action, automatic=false) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM rooms WHERE id=$1 FOR UPDATE",[room]);
      if (automatic) {
        const {rows:[current]}=await client.query("SELECT auto_sleep,idle_since FROM krampus_power_settings WHERE room_id=$1 FOR UPDATE",[room]);
        if (!current?.auto_sleep || !current.idle_since || Date.now()-current.idle_since.getTime()<idleMs)
          throw new Error("Отсчёт автоматического сна изменился");
      }
      const {active,latest} = await activity(client);
      if (action === "sleep" && (active || (automatic && latest && Date.now()-latest.getTime()<idleMs)))
        throw new Error("Сессия комнаты препятствует выключению");
      const state = await device(action);
      await client.query("COMMIT");
      return state;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  async function config() {
    const {rows} = await db.query("SELECT * FROM krampus_power_settings WHERE room_id=$1",[room]);
    return rows[0] || {auto_sleep:false,idle_since:null};
  }
  app.get(path,auth,permit("rooms:read"),scope,async(req,res)=>{
    const [state,settings,game] = await Promise.all([device("status"),config(),activity(db)]);
    res.json({...state,automatic:settings.auto_sleep,idleSince:settings.idle_since,active:Boolean(game.active)});
  });
  app.post(path+"/automatic",auth,permit("devices:command"),scope,async(req,res)=>{
    if (typeof req.body?.enabled !== "boolean") return res.sendStatus(400);
    await db.query(`INSERT INTO krampus_power_settings(room_id,auto_sleep) VALUES($1,$2)
      ON CONFLICT(room_id) DO UPDATE SET auto_sleep=EXCLUDED.auto_sleep,idle_since=NULL,last_check=NULL`,[room,req.body.enabled]);
    await audit(req,"krampus.power.automatic","room",room,null,{enabled:req.body.enabled});
    res.json({ok:true});
  });
  async function change(action){
    const state = await transition(action);
    await db.query("UPDATE krampus_power_settings SET idle_since=NULL WHERE room_id=$1",[room]);
    return state;
  }
  app.post(path+"/:action",auth,permit("devices:command"),scope,async(req,res)=>{
    const action = req.params.action;
    if (!["sleep","wake"].includes(action)) return res.sendStatus(404);
    try {
      const state = await change(action);
      await audit(req,"krampus.power."+action,"room",room,null,state);
      res.status(state.error?502:200).json(state);
    } catch(error) {res.status(409).json({error:error.message});}
  });
  let polling=false;
  async function tick() {
    if (polling) return;
    polling=true;
    try {
      const settings = await config();
      if (!settings.auto_sleep) return;
      const game = await activity(db);
      const state = !game.active && await device("status");
      const sensors = state && state.usb && await roomAgentRequest(room,"krampus",{operation:"sensors"});
      const idle = state && typeof state.plug === "boolean" && (state.plug || state.usb) && !state.error &&
        (state.usb === false || (sensors?.success && sensors.result?.stale===false && sensors.result?.values?.game===0));
      const now=Date.now();
      const uninterrupted=settings.last_check && now-settings.last_check.getTime()<2*pollMs;
      const since=idle ? Math.max(uninterrupted && settings.idle_since ? settings.idle_since.getTime() : now,game.latest?.getTime()||0) : null;
      const updated=await db.query("UPDATE krampus_power_settings SET idle_since=$2,last_check=now() WHERE room_id=$1 AND auto_sleep AND last_check IS NOT DISTINCT FROM $3",[room,since===null?null:new Date(since),settings.last_check]);
      if (updated.rowCount && since!==null && now-since>=idleMs) {
        const result=await transition("sleep",true);
        console.info("Krampus auto sleep",result);
        await db.query("UPDATE krampus_power_settings SET idle_since=NULL WHERE room_id=$1",[room]);
      }
    } catch(error) {console.warn("Krampus power monitor:",error.message);}
    finally {polling=false;}
  }
  setInterval(tick,pollMs).unref();
  return {change,status:()=>device("status")};
}
