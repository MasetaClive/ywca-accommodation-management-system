import { createHash, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

const digest = token => createHash('sha256').update(token).digest('hex');
export const staffAuditReady = db => !!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staff_sessions'").get();
export function initializeStaffAudit(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS staff_sessions (
    token_digest TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS staff_email_case_unique ON users(lower(email));
    CREATE INDEX IF NOT EXISTS staff_sessions_expiry ON staff_sessions(expires_at);
    CREATE TRIGGER IF NOT EXISTS staff_audit_no_update BEFORE UPDATE ON audit_logs
      BEGIN SELECT RAISE(ABORT,'Audit records are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS staff_audit_no_delete BEFORE DELETE ON audit_logs
      BEGIN SELECT RAISE(ABORT,'Audit records are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS staff_login_no_update BEFORE UPDATE ON login_events
      BEGIN SELECT RAISE(ABORT,'Login records are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS staff_login_no_delete BEFORE DELETE ON login_events
      BEGIN SELECT RAISE(ABORT,'Login records are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS staff_last_manager_update BEFORE UPDATE OF role,is_disabled ON users
      WHEN OLD.role='manager' AND OLD.is_disabled=0 AND (NEW.role!='manager' OR NEW.is_disabled!=0)
        AND NOT EXISTS (SELECT 1 FROM users WHERE id!=OLD.id AND role='manager' AND is_disabled=0)
      BEGIN SELECT RAISE(ABORT,'Keep at least one active manager'); END;
    CREATE TRIGGER IF NOT EXISTS staff_last_manager_delete BEFORE DELETE ON users
      WHEN OLD.role='manager' AND OLD.is_disabled=0
        AND NOT EXISTS (SELECT 1 FROM users WHERE id!=OLD.id AND role='manager' AND is_disabled=0)
      BEGIN SELECT RAISE(ABORT,'Keep at least one active manager'); END;
  `);
}
export function createToken(user, secret) {
  return jwt.sign({ sub:user.id, role:user.role, email:user.email, name:user.name }, secret,
    { expiresIn:'10h', jwtid:randomUUID(), algorithm:'HS256' });
}
export function saveSession(db,userId,token) {
  if (staffAuditReady(db)) db.prepare('INSERT INTO staff_sessions VALUES (?,?,?)')
    .run(digest(token),userId,new Date(jwt.decode(token).exp*1000).toISOString());
}
export function revokeSessions(db,userId) {
  if (staffAuditReady(db)) db.prepare('DELETE FROM staff_sessions WHERE user_id=?').run(userId);
}
export function endSession(db,req) {
  if (staffAuditReady(db)) return db.prepare('DELETE FROM staff_sessions WHERE token_digest=? AND user_id=?')
    .run(req.sessionDigest,req.user.sub).changes === 1;
  return false;
}
// Run at startup, periodically and on authenticated access. The stored expiry is
// the event time, even if the process was offline when the session expired.
export function expireSessions(db,transaction) {
  if (!staffAuditReady(db)) return;
  const now=new Date().toISOString();
  if (!db.prepare('SELECT 1 FROM staff_sessions WHERE expires_at<=? LIMIT 1').get(now)) return;
  transaction(()=>{
    db.prepare(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details,created_at)
      SELECT user_id,'session-expired','user',user_id,'{}',expires_at FROM staff_sessions WHERE expires_at<=?`).run(now);
    db.prepare('DELETE FROM staff_sessions WHERE expires_at<=?').run(now);
  });
}
export function requireAuth(secret, db, transaction) {
  return (req,res,next)=>{
    const match=/^Bearer (\S+)$/i.exec(req.headers.authorization || '');
    if (!match) return res.status(401).json({message:'Missing authentication token.'});
    if (transaction) expireSessions(db,transaction);
    let token;
    try {token=jwt.verify(match[1],secret,{algorithms:['HS256']});}
    catch {return res.status(401).json({message:'Invalid or expired token.'});}
    if (!Number.isSafeInteger(token.sub)) return res.status(401).json({message:'Invalid account.'});
    if (db) {
      const user=db.prepare('SELECT id,name,email,role,is_disabled FROM users WHERE id=?').get(token.sub);
      if (!user) return res.status(401).json({message:'Account no longer exists.'});
      if (user.is_disabled || user.role!==token.role) return res.status(403).json({message:'Account is disabled or its role has changed.',code:'ACCOUNT_INVALIDATED'});
      req.sessionDigest=digest(match[1]);
      if (staffAuditReady(db) && !db.prepare('SELECT 1 FROM staff_sessions WHERE token_digest=? AND user_id=? AND expires_at>?')
        .get(req.sessionDigest,user.id,new Date().toISOString())) return res.status(401).json({message:'Session ended. Sign in again.'});
      req.user={sub:user.id,role:user.role,name:user.name,email:user.email};
    } else req.user=token;
    next();
  };
}
export function requireRole(allowedRoles) {
  return (req,res,next)=>allowedRoles.includes(req.user?.role) ? next() : res.status(403).json({message:'Insufficient permissions.'});
}
