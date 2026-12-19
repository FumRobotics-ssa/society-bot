import {digest,now,sessionCookie} from './auth.js';
const random=()=>crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
const valid=token=>typeof token==='string' && /^[a-f0-9]{64}$/.test(token);
export async function createWebRegistrationCode(db,userId,eventId){
  const token=random();
  await db.prepare('INSERT INTO web_registration_codes(token_hash,user_id,event_id,expires_at) VALUES(?,?,?,?)').bind(await digest(token),userId,eventId,now()+300).run();
  return token;
}
export async function exchangeWebRegistrationCode(db,token,eventId){
  if(!valid(token))return null;
  const row=await db.prepare('DELETE FROM web_registration_codes WHERE token_hash=? AND event_id=? AND expires_at>? RETURNING user_id').bind(await digest(token),eventId,now()).first();
  if(!row)return null;
  const session=random();
  await db.prepare('INSERT INTO web_registration_sessions(token_hash,user_id,event_id,expires_at) VALUES(?,?,?,?)').bind(await digest(session),row.user_id,eventId,now()+1800).run();
  return session;
}
export function webCookie(request,token){
  return sessionCookie(request,token,1800).replace(/^robotics_society_session=/,'siahe_web_registration=').replace('Path=/;','Path=/api/web-registration/;');
}
export async function webUser(request,db,eventId){
  const token=request.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith('siahe_web_registration='))?.split('=')[1];
  if(!valid(token))return null;
  return db.prepare(`SELECT s.user_id FROM web_registration_sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.event_id=? AND s.expires_at>? AND u.is_deleted=0 AND u.phone<>''`).bind(await digest(token),eventId,now()).first();
}
