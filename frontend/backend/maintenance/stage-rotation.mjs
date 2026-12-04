import fs from 'node:fs';
import {stageCredentialRotation} from './credential-rotation.js';
try {
  // No credentials on argv or environment variables. Feed one JSON object over
  // protected stdin from an approved password-manager integration/secure prompt.
  const input=JSON.parse(fs.readFileSync(0,'utf8'));
  const result=await stageCredentialRotation(input);
  console.log(JSON.stringify(result));
} catch {
  // Never expose input, a bcrypt hash, JWT value, or credential-bearing exception.
  console.error(JSON.stringify({status:'failed',message:'Staging failed. Keep the backend offline; do not install partial artifacts. Review paths, permissions, account IDs and secret requirements.'}));
  process.exitCode=1;
}
