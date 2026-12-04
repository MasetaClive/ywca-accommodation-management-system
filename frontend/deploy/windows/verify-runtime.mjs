import {assertQualifiedRuntime} from '../../backend/src/runtime-policy.js';
try {assertQualifiedRuntime();}catch {process.exitCode=1;}
