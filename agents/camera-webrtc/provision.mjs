// Feed to "docker exec -i quest-preview-api-1 node --input-type=module".
// stdout contains only the digest consumed by the private media relay.
import pg from "pg";
import {createHash,randomBytes,createCipheriv,createDecipheriv} from "node:crypto";

const db=new pg.Client({connectionString:process.env.DATABASE_URL});
const key=createHash("sha256").update(process.env.JWT_ACCESS_SECRET).digest();
const locationId=process.env.QC_LOCATION_ID;
try{
  await db.connect();
  if(!(await db.query("SELECT 1 FROM locations WHERE id=$1",[locationId])).rowCount)throw Error("Unknown location");
  const iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",key,iv);
  const data=Buffer.concat([cipher.update(JSON.stringify({secret:randomBytes(32).toString("base64url"),locationId})),cipher.final()]);
  await db.query("INSERT INTO app_settings(key,encrypted_value) VALUES('ha_camera_streams',$1) ON CONFLICT DO NOTHING",
    [Buffer.concat([iv,cipher.getAuthTag(),data])]);
  const encrypted=(await db.query("SELECT encrypted_value FROM app_settings WHERE key='ha_camera_streams'")).rows[0].encrypted_value;
  const decipher=createDecipheriv("aes-256-gcm",key,encrypted.subarray(0,12));
  decipher.setAuthTag(encrypted.subarray(12,28));
  const saved=JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(28)),decipher.final()]));
  if(saved.locationId!==locationId)throw Error("Check previous configuration");
  console.log(createHash("sha256").update("Bearer "+saved.secret).digest("hex"));
}finally{await db.end();}
